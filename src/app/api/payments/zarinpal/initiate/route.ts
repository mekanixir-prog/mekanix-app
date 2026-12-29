import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-helpers";
import { getDbForLib } from "@/lib/db-access";
import { readIdempotencyKey } from "@/lib/idempotency";
import { getClientId, rateLimitAsync, RATE_LIMITS } from "@/lib/rate-limit";
import { getZarinpalSandboxProvider } from "@/lib/payment-provider";
import { isZarinpalSandboxEnabled } from "@/lib/zarinpal-sandbox-guard";
import { inspectLegacyPrepayEvidence } from "@/lib/prepay-reconciliation";
import { toSafeIntegerIrr } from "@/lib/money/provenance";
import { reserveZarinpalInvoicePaymentAttempt, InvoicePaymentReservationError, type ReservedInvoicePayment } from "@/lib/finance/payment-attempt-reservation";


function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * POST /api/payments/zarinpal/initiate
 * Sandbox only. The client submits invoiceId + Idempotency-Key; amount,
 * currency, payer, BillingCase and purpose are resolved from persisted records.
 */
export async function POST(req: Request) {
  if (!isZarinpalSandboxEnabled()) return new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });

  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  const rateLimit = await rateLimitAsync(
    `zarinpal-initiate:${session.userId}:${getClientId(req)}`,
    RATE_LIMITS.PAYMENT.max,
    RATE_LIMITS.PAYMENT.windowMs,
  );
  if (rateLimit.unavailable) return json({ error: "سرویس محدودسازی درخواست موقتاً در دسترس نیست" }, 503);
  if (!rateLimit.success) return json({ error: "درخواست‌های پرداخت بیش از حد مجاز است" }, 429);

  const idempotencyKey = readIdempotencyKey(req);
  if (!idempotencyKey) return json({ error: "هدر Idempotency-Key معتبر الزامی است" }, 400);

  let body: unknown;
  try { body = await req.json(); } catch { return json({ error: "بدنه درخواست معتبر نیست" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "بدنه درخواست معتبر نیست" }, 400);
  const invoiceId = (body as Record<string, unknown>).invoiceId;
  if (typeof invoiceId !== "string" || !invoiceId.trim()) return json({ error: "شناسه فاکتور الزامی است" }, 400);

  const db = await getDbForLib();
  const invoice = await db.invoice.findUnique({
    where: { id: invoiceId.trim() },
    include: { job: { include: { request: { include: { customer: true } } } } },
  });
  if (!invoice) return json({ error: "فاکتور یافت نشد" }, 404);
  if (!invoice.job?.request?.customer || invoice.job.request.customer.userId !== session.userId) {
    return json({ error: "شما مالک این فاکتور نیستید" }, 403);
  }
  if (invoice.financialUnitStatus !== "VERIFIED_IRR" || invoice.currency !== "IRR") {
    return json({ error: "منشأ و واحد ریال فاکتور تأیید نشده است", code: "INVOICE_IRR_PROVENANCE_REQUIRED" }, 409);
  }
  if (!["SENT", "APPROVED", "OVERDUE"].includes(invoice.status)) {
    return json({ error: "وضعیت فعلی فاکتور برای پرداخت مجاز نیست", code: "INVOICE_NOT_PAYABLE" }, 409);
  }
  if (invoice.status === "PAID" || invoice.status === "REFUNDED") {
    return json({ error: "فاکتور قبلاً تسویه یا مسترد شده است", code: "INVOICE_CLOSED" }, 409);
  }

  const billingCase = await db.billingCase.findUnique({ where: { invoiceId: invoice.id } });
  if (!billingCase || billingCase.customerId !== invoice.job.request.customer.id) {
    return json({ error: "پرونده مالی فاکتور با مالک آن تطبیق ندارد", code: "BILLING_CASE_MISMATCH" }, 409);
  }

  // A payment attempt may be reserved only after the immutable invoice gross
  // receivable has a committed journal. This prevents a verified receipt from
  // preceding its invoice recognition entry.
  let invoiceIssuanceJournal = null;
  try {
    invoiceIssuanceJournal = await db.ledgerJournal.findUnique({
      where: { sourceEventKey: "mekanix:invoice-issued:" + invoice.id + ":v1" },
      select: { id: true, status: true, eventType: true, sourceId: true, debitTotalIrr: true, creditTotalIrr: true, currency: true },
    });
  } catch {
    // Missing migration/table or transient database failure is fail-closed.
    return json({
      error: "دفتر کل برای تأیید سند صدور فاکتور در دسترس نیست؛ پرداخت مسدود است",
      code: "INVOICE_LEDGER_POSTING_PENDING",
    }, 503);
  }
  if (
    !invoiceIssuanceJournal ||
    invoiceIssuanceJournal.status !== "POSTED" ||
    invoiceIssuanceJournal.eventType !== "INVOICE_ISSUED_GROSS" ||
    invoiceIssuanceJournal.sourceId !== invoice.id ||
    invoiceIssuanceJournal.currency !== "IRR" ||
    toSafeIntegerIrr(invoiceIssuanceJournal.debitTotalIrr) !== toSafeIntegerIrr(invoice.total) ||
    toSafeIntegerIrr(invoiceIssuanceJournal.creditTotalIrr) !== toSafeIntegerIrr(invoice.total)
  ) {
    return json({
      error: "سند ناخالص فاکتور هنوز در دفتر کل ثبت نشده است؛ پرداخت تا تکمیل ثبت مالی مسدود است",
      code: "INVOICE_LEDGER_POSTING_PENDING",
    }, 503);
  }

  const legacyPrepayEvidence = await inspectLegacyPrepayEvidence(
    db,
    invoice.jobId,
    invoice.job.prepayPaid === true,
  );
  if (legacyPrepayEvidence.required) {
    return json({
      error: "سابقه پیش‌پرداخت قدیمی باید پیش از دریافت وجه فاکتور تطبیق داده شود",
      code: "PREPAY_RECONCILIATION_REQUIRED",
      reason: legacyPrepayEvidence.reason,
    }, 409);
  }

  const legacyPayment = await db.payment.findUnique({
    where: { invoiceId: invoice.id },
    select: { id: true, status: true },
  });
  if (legacyPayment) {
    return json({
      error: "برای این فاکتور سابقه پرداخت قدیمی وجود دارد؛ تطبیق مالی پیش از دریافت مجدد الزامی است",
      code: "LEGACY_PAYMENT_RECONCILIATION_REQUIRED",
      paymentStatus: legacyPayment.status,
    }, 409);
  }

  let reservation: ReservedInvoicePayment;
  try {
    reservation = await reserveZarinpalInvoicePaymentAttempt(db, {
      invoiceId: invoice.id,
      payerUserId: session.userId,
      customerId: invoice.job.request.customer.id,
      idempotencyKey,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    });
  } catch (error) {
    const code = error instanceof InvoicePaymentReservationError
      ? error.code
      : "PAYMENT_RESERVATION_FAILED";
    const messages: Record<string, string> = {
      INVOICE_BALANCE_ALREADY_COVERED: "مانده فاکتور با رسیدها و پیش‌پرداخت‌های اعمال‌شده پوشش داده شده است؛ ثبت تسویه نهایی هنوز انجام نشده است",
      CUSTOMER_ADVANCE_APPLICATION_REQUIRED: "پیش‌پرداخت تأییدشده باید پیش از دریافت مبلغ باقی‌مانده، در همین پرونده مالی اعمال شود",
      LEGACY_PREPAY_RECONCILIATION_REQUIRED: "سابقه پیش‌پرداخت قدیمی هنوز با رسید و دفتر مالی تطبیق داده نشده است",
      ACTIVE_PAYMENT_ATTEMPT_EXISTS: "برای این فاکتور یک تلاش پرداخت فعال یا نیازمند بررسی وجود دارد",
      IDEMPOTENCY_CONFLICT: "کلید یکتایی قبلاً برای درخواست دیگری استفاده شده است",
      BILLING_CASE_MISMATCH: "پرونده مالی فاکتور با مالک آن تطبیق ندارد",
      INVOICE_BALANCE_CHANGED: "مانده فاکتور هنگام رزرو پرداخت تغییر کرده است؛ وضعیت را تازه‌سازی و دوباره تلاش کنید",
      PAYMENT_RESERVATION_RETRY_REQUIRED: "رزرو مالی هم‌زمان شد؛ وضعیت فاکتور را بررسی و دوباره تلاش کنید",
    };
    const status = code === "PAYMENT_RESERVATION_RETRY_REQUIRED" ? 503 : 409;
    return json({
      error: messages[code] ?? "رزرو تلاش پرداخت انجام نشد",
      code,
    }, status);
  }

  const attempt = reservation.attempt;
  const amount = reservation.amountIrr;
  const orderId = attempt.orderId;

  if (reservation.status === "REUSED") {
    if (attempt.status === "REDIRECT_READY" && attempt.providerAuthority) {
      return json({
        ok: true,
        orderId,
        paymentUrl: `https://sandbox.zarinpal.com/pg/StartPay/${encodeURIComponent(attempt.providerAuthority)}`,
        amount,
        currency: "IRR",
        reused: true,
      });
    }
    return json({
      error: "تلاش پرداخت با این کلید قبلاً ایجاد شده و نیازمند پیگیری وضعیت است",
      code: "ATTEMPT_ALREADY_EXISTS",
      status: attempt.status,
    }, 409);
  }

  const publicBase = process.env.MEKANIX_PUBLIC_BASE_URL?.trim();
  if (!publicBase) {
    await db.paymentAttempt.update({ where: { id: attempt.id }, data: { status: "INITIATION_FAILED", activeInvoiceId: null, failureCode: "CALLBACK_BASE_URL_MISSING" } });
    return json({ error: "آدرس عمومی Callback در محیط Sandbox تنظیم نشده است", code: "SANDBOX_CALLBACK_URL_MISSING" }, 503);
  }

  let callbackUrl: URL;
  try {
    callbackUrl = new URL("/api/payments/zarinpal/callback", publicBase);
    if (callbackUrl.protocol !== "https:" && callbackUrl.hostname !== "localhost" && callbackUrl.hostname !== "127.0.0.1") {
      throw new Error("Callback URL must use HTTPS");
    }
    callbackUrl.searchParams.set("orderId", orderId);
  } catch {
    await db.paymentAttempt.update({ where: { id: attempt.id }, data: { status: "INITIATION_FAILED", activeInvoiceId: null, failureCode: "CALLBACK_BASE_URL_INVALID" } });
    return json({ error: "آدرس Callback معتبر نیست", code: "SANDBOX_CALLBACK_URL_INVALID" }, 503);
  }

  let providerResult;
  try {
    const provider = getZarinpalSandboxProvider();
    providerResult = await provider.create({
      amount,
      description: `MEKANIX invoice ${invoice.code}`,
      callbackUrl: callbackUrl.toString(),
      orderId,
    });
  } catch {
    await db.paymentAttempt.update({ where: { id: attempt.id }, data: { status: "INITIATION_FAILED", activeInvoiceId: null, failureCode: "PROVIDER_NOT_CONFIGURED" } });
    return json({ error: "اتصال Sandbox زرین‌پال پیکربندی نشده است", code: "ZARINPAL_SANDBOX_NOT_CONFIGURED" }, 503);
  }

  if (!providerResult.success || !providerResult.authority || !providerResult.paymentUrl) {
    await db.paymentAttempt.update({
      where: { id: attempt.id },
      data: { status: "INITIATION_FAILED", activeInvoiceId: null, failureCode: "PROVIDER_REQUEST_FAILED" },
    });
    return json({ error: "درخواست ایجاد پرداخت در Sandbox زرین‌پال ناموفق بود", code: "ZARINPAL_REQUEST_FAILED" }, 502);
  }

  try {
    await db.paymentAttempt.update({
      where: { id: attempt.id },
      data: { status: "REDIRECT_READY", providerAuthority: providerResult.authority },
    });
  } catch {
    await db.paymentAttempt.update({
      where: { id: attempt.id },
      data: { status: "REVIEW_REQUIRED", failureCode: "AUTHORITY_PERSIST_FAILED" },
    }).catch(() => undefined);
    return json({ error: "شناسه درگاه ذخیره نشد؛ از ایجاد تلاش پرداخت جدید خودداری کنید و وضعیت را بررسی کنید", code: "AUTHORITY_PERSIST_FAILED", orderId }, 503);
  }

  return json({
    ok: true,
    orderId,
    paymentUrl: providerResult.paymentUrl,
    amount,
    currency: "IRR",
    provider: "ZARINPAL_SANDBOX",
    expiresAt: attempt.expiresAt.toISOString(),
    reused: false,
  });
}

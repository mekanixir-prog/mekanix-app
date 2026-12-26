import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-helpers";
import { getDbForLib } from "@/lib/db-access";
import { readIdempotencyKey, requestFingerprint } from "@/lib/idempotency";
import { toSafeIntegerIrr } from "@/lib/money/provenance";
import { getClientId, rateLimitAsync, RATE_LIMITS } from "@/lib/rate-limit";
import { getZarinpalSandboxProvider } from "@/lib/payment-provider";
import { isZarinpalSandboxEnabled } from "@/lib/zarinpal-sandbox-guard";
import { inspectLegacyPrepayEvidence } from "@/lib/prepay-reconciliation";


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
  const amount = toSafeIntegerIrr(invoice.total);
  if (amount === null || amount <= 0) return json({ error: "مبلغ فاکتور باید عدد صحیح مثبت و امن به ریال باشد", code: "INVOICE_AMOUNT_INVALID" }, 409);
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

  // This route currently charges the immutable gross invoice total. Until the
  // transactional amount-due service is implemented, any historical payment,
  // customer advance, or invoice application makes the remaining balance
  // ambiguous. Fail closed rather than charging the gross amount again.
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

  const [legacyPayment, invoicePaymentApplication, advanceApplication, customerAdvance] = await Promise.all([
    db.payment.findUnique({
      where: { invoiceId: invoice.id },
      select: { id: true, status: true },
    }),
    db.invoicePaymentApplication.findFirst({
      where: { invoiceId: invoice.id },
      select: { id: true },
    }),
    db.advanceApplication.findFirst({
      where: { invoiceId: invoice.id },
      select: { id: true },
    }),
    db.customerAdvance.findFirst({
      where: { billingCaseId: billingCase.id },
      select: { id: true },
    }),
  ]);

  if (legacyPayment) {
    return json({
      error: "برای این فاکتور سابقه پرداخت قدیمی وجود دارد؛ تطبیق مالی پیش از دریافت مجدد الزامی است",
      code: "LEGACY_PAYMENT_RECONCILIATION_REQUIRED",
      paymentStatus: legacyPayment.status,
    }, 409);
  }

  if (invoicePaymentApplication || advanceApplication || customerAdvance) {
    return json({
      error: "برای این پرونده سابقه اعتبار یا اعمال پرداخت وجود دارد؛ محاسبه مانده قابل پرداخت هنوز فعال نیست",
      code: "INVOICE_BALANCE_RECONCILIATION_REQUIRED",
    }, 409);
  }

  const fingerprint = await requestFingerprint({
    invoiceId: invoice.id,
    payerUserId: session.userId,
    billingCaseId: billingCase.id,
    purpose: "INVOICE_PAYMENT",
    amountIrr: amount,
    currency: "IRR",
  });

  const existingByKey = await db.paymentAttempt.findUnique({ where: { idempotencyKey } });
  if (existingByKey) {
    if (
      existingByKey.payerUserId !== session.userId ||
      existingByKey.invoiceId !== invoice.id ||
      existingByKey.requestFingerprint !== fingerprint
    ) {
      return json({ error: "کلید یکتایی قبلاً برای درخواست دیگری استفاده شده است", code: "IDEMPOTENCY_CONFLICT" }, 409);
    }
    if (existingByKey.status === "REDIRECT_READY" && existingByKey.providerAuthority) {
      return json({
        ok: true,
        orderId: existingByKey.orderId,
        paymentUrl: `https://sandbox.zarinpal.com/pg/StartPay/${encodeURIComponent(existingByKey.providerAuthority)}`,
        amount: Number(existingByKey.amountIrr),
        currency: "IRR",
        reused: true,
      });
    }
    return json({ error: "تلاش پرداخت با این کلید قبلاً ایجاد شده و نیازمند پیگیری وضعیت است", code: "ATTEMPT_ALREADY_EXISTS", status: existingByKey.status }, 409);
  }

  const existingReceipt = await db.paymentReceipt.findFirst({
    where: { invoiceId: invoice.id, purpose: "INVOICE_PAYMENT" },
    select: { id: true },
  });
  if (existingReceipt) return json({ error: "برای این فاکتور رسید پرداخت ثبت شده است و باید پیش از تلاش مجدد تطبیق شود", code: "INVOICE_RECEIPT_EXISTS" }, 409);

  const activeAttempt = await db.paymentAttempt.findUnique({
    where: { activeInvoiceId: invoice.id },
    select: { orderId: true, status: true },
  });
  if (activeAttempt) {
    return json({ error: "برای این فاکتور یک تلاش پرداخت فعال یا نیازمند بررسی وجود دارد", code: "ACTIVE_PAYMENT_ATTEMPT_EXISTS", orderId: activeAttempt.orderId, status: activeAttempt.status }, 409);
  }

  const orderId = crypto.randomUUID();
  const now = new Date();
  let attempt: { id: string; orderId: string; expiresAt: Date };
  try {
    attempt = await db.paymentAttempt.create({
      data: {
        id: crypto.randomUUID(),
        orderId,
        idempotencyKey,
        requestFingerprint: fingerprint,
        payerUserId: session.userId,
        billingCaseId: billingCase.id,
        invoiceId: invoice.id,
        activeInvoiceId: invoice.id,
        purpose: "INVOICE_PAYMENT",
        provider: "ZARINPAL",
        status: "INITIATION_PENDING",
        amountIrr: BigInt(amount),
        currency: "IRR",
        financialUnitStatus: "VERIFIED_IRR",
        expiresAt: new Date(now.getTime() + 30 * 60 * 1000),
      },
    });
  } catch (error) {
    const isUniqueConflict = Boolean(
      error && typeof error === "object" &&
      ("code" in error && (error as { code?: string }).code === "P2002" ||
       "message" in error && /unique constraint/i.test(String((error as { message?: string }).message ?? ""))),
    );
    if (!isUniqueConflict) throw error;

    const winner = await db.paymentAttempt.findUnique({ where: { idempotencyKey } });
    if (winner) {
      if (
        winner.payerUserId !== session.userId ||
        winner.invoiceId !== invoice.id ||
        winner.requestFingerprint !== fingerprint
      ) {
        return json({ error: "کلید یکتایی هم‌زمان برای درخواست دیگری ثبت شده است", code: "IDEMPOTENCY_CONFLICT" }, 409);
      }
      if (winner.status === "REDIRECT_READY" && winner.providerAuthority) {
        return json({
          ok: true,
          orderId: winner.orderId,
          paymentUrl: `https://sandbox.zarinpal.com/pg/StartPay/${encodeURIComponent(winner.providerAuthority)}`,
          amount: Number(winner.amountIrr),
          currency: "IRR",
          reused: true,
        });
      }
      return json({ error: "تلاش پرداخت هم‌زمان ایجاد شده و هنوز آماده هدایت نیست", code: "ATTEMPT_ALREADY_EXISTS", status: winner.status }, 409);
    }

    const slotOwner = await db.paymentAttempt.findUnique({
      where: { activeInvoiceId: invoice.id },
      select: { orderId: true, status: true },
    });
    if (slotOwner) {
      return json({ error: "برای این فاکتور یک تلاش پرداخت فعال یا نیازمند بررسی وجود دارد", code: "ACTIVE_PAYMENT_ATTEMPT_EXISTS", orderId: slotOwner.orderId, status: slotOwner.status }, 409);
    }
    throw error;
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

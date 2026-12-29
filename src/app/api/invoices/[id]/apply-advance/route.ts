import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { withNoStore } from "@/lib/no-store";
import { inspectLegacyPrepayEvidence } from "@/lib/prepay-reconciliation";
import { rateLimitAsync, getClientId, RATE_LIMITS } from "@/lib/rate-limit";
import {
  applyAvailableCustomerAdvancesToInvoice,
  AdvanceApplicationPersistenceError,
} from "@/lib/finance/advance-application-service";
import { InvoiceAmountDueError } from "@/lib/finance/invoice-amount-due";
import {
  postCustomerAdvanceApplicationToLedger,
  postInvoiceGrossSettlementToLedger,
  postVerifiedZarinpalReceiptToLedger,
} from "@/lib/finance/financial-source-posting";

async function POSTHandler(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;
  if (session.role !== "CUSTOMER") {
    return NextResponse.json({ error: "فقط مشتری مالک فاکتور می‌تواند پیش‌پرداخت را اعمال کند" }, { status: 403 });
  }

  const clientId = getClientId(req);
  const rl = await rateLimitAsync(
    `invoice-advance:${clientId}`,
    RATE_LIMITS.PAYMENT.max,
    RATE_LIMITS.PAYMENT.windowMs,
  );
  if (rl.unavailable) {
    return NextResponse.json(
      { error: "سرویس محدودسازی درخواست موقتاً در دسترس نیست" },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }
  if (!rl.success) {
    return NextResponse.json(
      { error: "درخواست‌های مالی بیش از حد، بعداً دوباره تلاش کنید" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(rl.resetMs / 1000)) } },
    );
  }

  const { id } = await params;
  const db = await getDbForLib();
  const invoice = await db.invoice.findUnique({
    where: { id },
    select: {
      id: true,
      jobId: true,
      status: true,
      currency: true,
      financialUnitStatus: true,
      job: {
        select: {
          prepayPaid: true,
          request: { select: { customer: { select: { id: true, userId: true } } } },
        },
      },
    },
  });
  if (!invoice) return NextResponse.json({ error: "فاکتور یافت نشد" }, { status: 404 });
  if (invoice.job?.request?.customer?.userId !== session.userId) {
    return NextResponse.json({ error: "شما مالک این فاکتور نیستید" }, { status: 403 });
  }
  if (!["SENT", "APPROVED", "OVERDUE"].includes(invoice.status)) {
    return NextResponse.json({ error: "این فاکتور در وضعیت قابل اعمال پیش‌پرداخت نیست" }, { status: 409 });
  }

  const prepayEvidence = await inspectLegacyPrepayEvidence(
    db,
    invoice.jobId,
    invoice.job?.prepayPaid === true,
  );
  if (prepayEvidence.required) {
    return NextResponse.json({
      error: "سابقه پیش‌پرداخت قدیمی باید پیش از اعمال اعتبار با رسید و دفتر مالی تطبیق داده شود",
      code: "PREPAY_RECONCILIATION_REQUIRED",
      reason: prepayEvidence.reason,
    }, { status: 409 });
  }
  const legacyPayment = await db.payment.findUnique({
    where: { invoiceId: invoice.id },
    select: { id: true },
  });
  if (legacyPayment) {
    return NextResponse.json({
      error: "سابقه پرداخت قدیمی این فاکتور هنوز نیازمند تطبیق مالی است",
      code: "LEGACY_PAYMENT_RECONCILIATION_REQUIRED",
    }, { status: 409 });
  }

  try {
    const result = await applyAvailableCustomerAdvancesToInvoice(db, invoice.id);

    // Reconcile every immutable application for this invoice, not only rows
    // created in this request. A retry after a transient posting failure must
    // be able to finish the journal without applying the advance a second time.
    const applications = await db.advanceApplication.findMany({
      where: { invoiceId: invoice.id },
      select: { id: true, advance: { select: { billingCaseId: true, receiptId: true } } },
      orderBy: { createdAt: "asc" },
    });
    let ledgerPostingPending = false;
    let ledgerApplicationsChecked = 0;
    for (const application of applications) {
      if (application.advance.billingCaseId !== result.snapshot.billingCaseId) continue;
      ledgerApplicationsChecked += 1;
      try {
        // Ensure the original advance receipt liability is in the ledger before
        // releasing any part of that liability against the invoice receivable.
        const receiptPosting = await postVerifiedZarinpalReceiptToLedger(db, application.advance.receiptId);
        if (!receiptPosting.ok) {
          ledgerPostingPending = true;
          continue;
        }
        const posting = await postCustomerAdvanceApplicationToLedger(db, application.id);
        if (!posting.ok) ledgerPostingPending = true;
      } catch {
        ledgerPostingPending = true;
      }
    }
    let grossSettlementStatus: "NOT_READY" | "POSTED" | "REPLAYED" = "NOT_READY";
    if (!ledgerPostingPending) {
      try {
        const grossSettlement = await postInvoiceGrossSettlementToLedger(db, invoice.id);
        if (!grossSettlement.ok) {
          ledgerPostingPending = true;
        } else {
          grossSettlementStatus = grossSettlement.status;
        }
      } catch {
        ledgerPostingPending = true;
      }
    }

    if (ledgerPostingPending) {
      return NextResponse.json({
        ok: false,
        error: "اعمال پیش‌پرداخت ثبت شده است، اما ثبت دفتر کل هنوز تکمیل نشده؛ درخواست را برای تطبیق دوباره اجرا کنید",
        code: "LEDGER_POSTING_PENDING",
        status: result.status,
        applicationsCreated: result.applicationsCreated,
        amountAppliedIrr: result.appliedAmountIrr,
        invoiceId: result.snapshot.invoiceId,
        grossAmountIrr: result.snapshot.grossAmountIrr,
        verifiedInvoicePaymentsAppliedIrr: result.snapshot.verifiedInvoicePaymentsAppliedIrr,
        advanceApplicationsAppliedIrr: result.snapshot.advanceApplicationsAppliedIrr,
        amountDueIrr: result.snapshot.amountDueIrr,
        unappliedAdvanceIrr: result.snapshot.unappliedAdvanceIrr,
        currency: "IRR",
        ledgerApplicationsChecked,
        settlementStatus: "NOT_SETTLED",
        grossSettlementStatus: "PENDING",
      }, { status: 503, headers: { "Retry-After": "30" } });
    }

    const activePaymentAttempt = await db.paymentAttempt.findFirst({
      where: {
        billingCaseId: result.snapshot.billingCaseId,
        OR: [
          { status: { in: ["INITIATION_PENDING", "REDIRECT_READY", "CALLBACK_RECEIVED", "VERIFYING", "REVIEW_REQUIRED"] } },
          { activeInvoiceId: invoice.id },
        ],
      },
      orderBy: { createdAt: "desc" },
      select: { status: true, expiresAt: true, providerAuthority: true },
    });
    const activePaymentUrl =
      activePaymentAttempt?.status === "REDIRECT_READY" &&
      activePaymentAttempt.providerAuthority &&
      activePaymentAttempt.expiresAt.getTime() > Date.now()
        ? `https://sandbox.zarinpal.com/pg/StartPay/${encodeURIComponent(activePaymentAttempt.providerAuthority)}`
        : null;
    return NextResponse.json({
      ok: true,
      status: result.status,
      applicationsCreated: result.applicationsCreated,
      amountAppliedIrr: result.appliedAmountIrr,
      invoiceId: result.snapshot.invoiceId,
      grossAmountIrr: result.snapshot.grossAmountIrr,
      verifiedInvoicePaymentsAppliedIrr: result.snapshot.verifiedInvoicePaymentsAppliedIrr,
      advanceApplicationsAppliedIrr: result.snapshot.advanceApplicationsAppliedIrr,
      amountDueIrr: result.snapshot.amountDueIrr,
      unappliedAdvanceIrr: result.snapshot.unappliedAdvanceIrr,
      currency: "IRR",
      invoiceStatus: invoice.status,
      settlementStatus: grossSettlementStatus === "POSTED" || grossSettlementStatus === "REPLAYED" ? "GROSS_CLEARED" : "NOT_SETTLED",
      grossSettlementStatus,
      ledgerPostingStatus: ledgerApplicationsChecked > 0 || grossSettlementStatus === "POSTED" || grossSettlementStatus === "REPLAYED" ? "POSTED" : "NOT_REQUIRED",
      activePaymentAttemptStatus: activePaymentAttempt?.status ?? null,
      activePaymentAttemptExpiresAt: activePaymentAttempt?.expiresAt ? activePaymentAttempt.expiresAt.toISOString() : null,
      activePaymentUrl,
    });
  } catch (error) {
    if (error instanceof AdvanceApplicationPersistenceError) {
      const status = error.code === "ADVANCE_APPLICATION_RETRY_REQUIRED" ? 503 : 409;
      return NextResponse.json({
        error: "اعمال پیش‌پرداخت انجام نشد؛ وضعیت مالی فاکتور را دوباره بررسی کنید",
        code: error.code,
      }, { status });
    }
    if (error instanceof InvoiceAmountDueError) {
      return NextResponse.json({
        error: "شواهد مالی فاکتور برای اعمال پیش‌پرداخت قابل تأیید نیست",
        code: error.code,
      }, { status: 409 });
    }
    throw error;
  }
}

export const POST = withNoStore(POSTHandler);

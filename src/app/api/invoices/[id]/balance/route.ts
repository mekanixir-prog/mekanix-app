import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { withNoStore } from "@/lib/no-store";
import { inspectLegacyPrepayEvidence } from "@/lib/prepay-reconciliation";
import { getInvoiceAmountDueSnapshot, InvoiceAmountDueError } from "@/lib/finance/invoice-amount-due";

async function GETHandler(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;
  if (session.role !== "CUSTOMER") {
    return NextResponse.json({ error: "فقط مشتری مالک فاکتور می‌تواند مانده مالی را مشاهده کند" }, { status: 403 });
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

  const prepayEvidence = await inspectLegacyPrepayEvidence(
    db,
    invoice.jobId,
    invoice.job?.prepayPaid === true,
  );
  if (prepayEvidence.required) {
    return NextResponse.json({
      error: "سابقه پیش‌پرداخت قدیمی باید پیش از نمایش مانده مالی با رسید و اعتبار مشتری تطبیق داده شود",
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
    const snapshot = await getInvoiceAmountDueSnapshot(db, invoice.id);
    const activePaymentAttempt = await db.paymentAttempt.findFirst({
      where: {
        billingCaseId: snapshot.billingCaseId,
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
      invoiceId: snapshot.invoiceId,
      grossAmountIrr: snapshot.grossAmountIrr,
      verifiedInvoicePaymentsAppliedIrr: snapshot.verifiedInvoicePaymentsAppliedIrr,
      advanceApplicationsAppliedIrr: snapshot.advanceApplicationsAppliedIrr,
      amountDueIrr: snapshot.amountDueIrr,
      unappliedAdvanceIrr: snapshot.unappliedAdvanceIrr,
      currency: "IRR",
      invoiceStatus: invoice.status,
      financialUnitStatus: invoice.financialUnitStatus,
      activePaymentAttemptStatus: activePaymentAttempt?.status ?? null,
      activePaymentAttemptExpiresAt: activePaymentAttempt?.expiresAt ? activePaymentAttempt.expiresAt.toISOString() : null,
      activePaymentUrl,
    });
  } catch (error) {
    if (error instanceof InvoiceAmountDueError) {
      return NextResponse.json({
        error: "شواهد مالی فاکتور برای محاسبه مانده قابل تأیید نیست",
        code: error.code,
      }, { status: 409 });
    }
    throw error;
  }
}

export const GET = withNoStore(GETHandler);

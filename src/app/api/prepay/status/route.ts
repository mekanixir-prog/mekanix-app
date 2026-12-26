import { NextResponse } from "next/server";
import { getDbForLib } from "@/lib/db-access";
import { requireAuth } from "@/lib/api-helpers";
import { withNoStore } from "@/lib/no-store";
import { requireJobParticipant } from "@/lib/auth";
import { validatePrepayRecordSet } from "@/lib/prepay-reconciliation";

// Read-only legacy-record inspection. These rows document the old simulator
// writer only; they are not proof of a provider-verified receipt or settlement.
async function GETHandler(req: Request) {
  const session = await requireAuth(req);
  if (session instanceof NextResponse) return session;

  if (!["CUSTOMER", "TECHNICIAN", "ADMIN"].includes(session.role)) {
    return NextResponse.json({ error: "دسترسی به وضعیت پرداخت مجاز نیست" }, { status: 403 });
  }

  const jobId = new URL(req.url).searchParams.get("jobId")?.trim() ?? "";
  if (!jobId || jobId.length > 128) {
    return NextResponse.json({ error: "شناسه کار نامعتبر است" }, { status: 400 });
  }

  const access = await requireJobParticipant(session, jobId);
  if (access) return access;

  const db = await getDbForLib();
  const job = await db.job.findUnique({
    where: { id: jobId },
    select: {
      id: true,
      code: true,
      prepayPaid: true,
      prepayPaidAt: true,
      inspectionFee: true,
      travelFee: true,
      platformCommission: true,
      netEarnings: true,
      financialUnitStatus: true,
    },
  });
  if (!job) return NextResponse.json({ error: "کار یافت نشد" }, { status: 404 });

  const [prepayTxn, commissionTxn, holdLedger, commissionLedger] = await Promise.all([
    db.walletTransaction.findUnique({
      where: { idempotencyKey: `prepay:${job.id}:PREPAY` },
      select: { id: true, walletId: true, jobId: true, kind: true, status: true, grossAmount: true, commissionAmount: true, netAmount: true, idempotencyKey: true, financialUnitStatus: true },
    }),
    db.walletTransaction.findUnique({
      where: { idempotencyKey: `prepay:${job.id}:COMMISSION` },
      select: { id: true, walletId: true, jobId: true, kind: true, status: true, grossAmount: true, commissionAmount: true, netAmount: true, idempotencyKey: true, financialUnitStatus: true },
    }),
    db.walletLedger.findUnique({
      where: { idempotencyKey: `prepay:${job.id}:LEDGER_HOLD` },
      select: { id: true, walletId: true, type: true, amount: true, balanceBefore: true, balanceAfter: true, referenceType: true, referenceId: true, idempotencyKey: true, financialUnitStatus: true },
    }),
    db.walletLedger.findUnique({
      where: { idempotencyKey: `prepay:${job.id}:LEDGER_COMMISSION` },
      select: { id: true, walletId: true, type: true, amount: true, balanceBefore: true, balanceAfter: true, referenceType: true, referenceId: true, idempotencyKey: true, financialUnitStatus: true },
    }),
  ]);

  const recordCount = [prepayTxn, commissionTxn, holdLedger, commissionLedger].filter(Boolean).length;
  if (job.prepayPaid && recordCount === 4) {
    const reconciliation = validatePrepayRecordSet({
      job,
      prepayTransaction: prepayTxn,
      commissionTransaction: commissionTxn,
      holdLedger,
      commissionLedger,
    });
    if (!reconciliation.ok) {
      return NextResponse.json({
        state: "RECONCILIATION_REQUIRED",
        jobId: job.id,
        recordedFinancialRows: recordCount,
        expectedFinancialRows: 4,
        reason: reconciliation.reason,
      }, { status: 409 });
    }
    // The legacy four-row set proves only that the old simulator writer committed.
    // It does not prove a provider-verified receipt or a customer advance liability.
    // Never expose this legacy wallet allocation as a settled/paid prepayment.
    return NextResponse.json({
      state: "RECONCILIATION_REQUIRED",
      jobId: job.id,
      recordedFinancialRows: recordCount,
      expectedFinancialRows: 4,
      reason: "PROVIDER_RECEIPT_AND_CUSTOMER_ADVANCE_NOT_VERIFIED",
    }, { status: 409 });
  }

  if (!job.prepayPaid && recordCount === 0) {
    return NextResponse.json({
      state: "NOT_COMMITTED",
      jobId: job.id,
      // The legacy simulator is disabled until the receipt/advance/settlement
      // lifecycle is implemented. A client retry cannot make it safe.
      retryAllowed: false,
    });
  }

  return NextResponse.json({
    state: "RECONCILIATION_REQUIRED",
    jobId: job.id,
    recordedFinancialRows: recordCount,
    expectedFinancialRows: 4,
    reason: job.prepayPaid ? "FINANCIAL_RECORD_MISSING" : "ORPHAN_FINANCIAL_RECORDS",
  }, { status: 409 });
}


export const GET = withNoStore(GETHandler);

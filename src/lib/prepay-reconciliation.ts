import { isSafeStoredIrrAmount } from "@/lib/money/financial-read-mask";
import type { PrismaClient } from "@prisma/client";

type MoneyValue = unknown;

type PrepayJobSnapshot = {
  id: string;
  prepayPaid: boolean;
  prepayPaidAt: unknown;
  inspectionFee: MoneyValue;
  travelFee: MoneyValue;
  platformCommission: MoneyValue;
  netEarnings: MoneyValue;
  financialUnitStatus: unknown;
};

type WalletTransactionSnapshot = {
  walletId: unknown;
  jobId: unknown;
  kind: unknown;
  status: unknown;
  grossAmount: MoneyValue;
  commissionAmount: MoneyValue;
  netAmount: MoneyValue;
  idempotencyKey: unknown;
  financialUnitStatus: unknown;
};

type WalletLedgerSnapshot = {
  walletId: unknown;
  type: unknown;
  amount: MoneyValue;
  balanceBefore: MoneyValue;
  balanceAfter: MoneyValue;
  referenceType: unknown;
  referenceId: unknown;
  idempotencyKey: unknown;
  financialUnitStatus: unknown;
};

export type PrepayRecordSet = {
  job: PrepayJobSnapshot;
  prepayTransaction: WalletTransactionSnapshot | null;
  commissionTransaction: WalletTransactionSnapshot | null;
  holdLedger: WalletLedgerSnapshot | null;
  commissionLedger: WalletLedgerSnapshot | null;
};

export type PrepayReconciliationResult =
  | { ok: true }
  | { ok: false; reason: string };

function toSafeBigInt(value: unknown): bigint | null {
  if (value === null || value === undefined || !isSafeStoredIrrAmount(value)) return null;
  try {
    const raw = typeof value === "object" && value !== null
      ? value.toString()
      : String(value);
    return BigInt(raw);
  } catch {
    return null;
  }
}

/**
 * Confirms that the paid marker, job amounts, two wallet transactions and two
 * ledger rows describe the same verified-IRR prepay. Existence-only checks are
 * insufficient for a financial COMMITTED response.
 */
export function validatePrepayRecordSet(input: PrepayRecordSet): PrepayReconciliationResult {
  const { job, prepayTransaction, commissionTransaction, holdLedger, commissionLedger } = input;
  if (!job.prepayPaid || !job.prepayPaidAt) return { ok: false, reason: "JOB_PAID_MARKER_MISSING" };
  if (job.financialUnitStatus !== "VERIFIED_IRR") return { ok: false, reason: "JOB_FINANCIAL_PROVENANCE_UNVERIFIED" };
  if (!prepayTransaction || !commissionTransaction || !holdLedger || !commissionLedger) {
    return { ok: false, reason: "FINANCIAL_RECORD_MISSING" };
  }

  const inspection = toSafeBigInt(job.inspectionFee);
  const travel = toSafeBigInt(job.travelFee);
  const commission = toSafeBigInt(job.platformCommission);
  const net = toSafeBigInt(job.netEarnings);
  if (inspection === null || travel === null || commission === null || net === null) {
    return { ok: false, reason: "JOB_AMOUNT_UNSAFE_OR_MISSING" };
  }
  const zero = BigInt(0);
  if (inspection < zero || travel < zero || commission < zero || net < zero) {
    return { ok: false, reason: "JOB_AMOUNT_NEGATIVE" };
  }
  const gross = inspection + travel;
  if (gross <= zero || gross !== commission + net) {
    return { ok: false, reason: "JOB_AMOUNT_TOTAL_MISMATCH" };
  }

  const walletId = prepayTransaction.walletId;
  if (typeof walletId !== "string" || !walletId ||
      commissionTransaction.walletId !== walletId ||
      holdLedger.walletId !== walletId ||
      commissionLedger.walletId !== walletId) {
    return { ok: false, reason: "WALLET_REFERENCE_MISMATCH" };
  }

  const verifiedRows = [
    prepayTransaction.financialUnitStatus,
    commissionTransaction.financialUnitStatus,
    holdLedger.financialUnitStatus,
    commissionLedger.financialUnitStatus,
  ];
  if (verifiedRows.some((status) => status !== "VERIFIED_IRR")) {
    return { ok: false, reason: "LEDGER_FINANCIAL_PROVENANCE_UNVERIFIED" };
  }

  if (
    prepayTransaction.jobId !== job.id ||
    prepayTransaction.kind !== "PREPAY" ||
    prepayTransaction.status !== "PENDING" ||
    prepayTransaction.idempotencyKey !== `prepay:${job.id}:PREPAY` ||
    toSafeBigInt(prepayTransaction.grossAmount) !== gross ||
    toSafeBigInt(prepayTransaction.commissionAmount) !== commission ||
    toSafeBigInt(prepayTransaction.netAmount) !== net
  ) {
    return { ok: false, reason: "PREPAY_TRANSACTION_MISMATCH" };
  }

  if (
    commissionTransaction.jobId !== job.id ||
    commissionTransaction.kind !== "COMMISSION" ||
    commissionTransaction.status !== "COMPLETED" ||
    commissionTransaction.idempotencyKey !== `prepay:${job.id}:COMMISSION` ||
    toSafeBigInt(commissionTransaction.grossAmount) !== zero ||
    toSafeBigInt(commissionTransaction.commissionAmount) !== commission ||
    toSafeBigInt(commissionTransaction.netAmount) !== BigInt(0) - commission
  ) {
    return { ok: false, reason: "COMMISSION_TRANSACTION_MISMATCH" };
  }

  const holdAmount = toSafeBigInt(holdLedger.amount);
  const holdBefore = toSafeBigInt(holdLedger.balanceBefore);
  const holdAfter = toSafeBigInt(holdLedger.balanceAfter);
  if (
    holdLedger.type !== "HOLD" ||
    holdLedger.referenceType !== "Job" ||
    holdLedger.referenceId !== job.id ||
    holdLedger.idempotencyKey !== `prepay:${job.id}:LEDGER_HOLD` ||
    holdAmount !== net ||
    holdBefore === null ||
    holdAfter === null ||
    holdBefore < zero ||
    holdAfter < zero ||
    holdBefore + net !== holdAfter
  ) {
    return { ok: false, reason: "HOLD_LEDGER_MISMATCH" };
  }

  const commissionAmount = toSafeBigInt(commissionLedger.amount);
  const commissionBefore = toSafeBigInt(commissionLedger.balanceBefore);
  const commissionAfter = toSafeBigInt(commissionLedger.balanceAfter);
  if (
    commissionLedger.type !== "COMMISSION" ||
    commissionLedger.referenceType !== "Job" ||
    commissionLedger.referenceId !== job.id ||
    commissionLedger.idempotencyKey !== `prepay:${job.id}:LEDGER_COMMISSION` ||
    commissionAmount !== -commission ||
    commissionBefore !== holdAfter ||
    commissionAfter !== holdAfter
  ) {
    return { ok: false, reason: "COMMISSION_LEDGER_MISMATCH" };
  }

  return { ok: true };
}


/**
 * Batch detector for nested job read models. It queries only the four exact
 * legacy idempotency keys per job (not broad LIKE scans), avoiding N+1 reads
 * while quarantining orphan rows even when Job.prepayPaid is false.
 */
export async function findLegacyPrepayEvidenceJobIds(
  db: Pick<PrismaClient, "walletTransaction" | "walletLedger">,
  jobs: readonly { id: string; prepayPaid?: boolean | null }[],
): Promise<Set<string>> {
  const jobIds = [...new Set(jobs.map((job) => job.id).filter((id) => typeof id === "string" && id.length > 0))];
  const evidenceJobIds = new Set(jobs.filter((job) => job.prepayPaid === true).map((job) => job.id));
  if (jobIds.length === 0) return evidenceJobIds;

  const keyToJobId = new Map<string, string>();
  for (const jobId of jobIds) {
    keyToJobId.set(`prepay:${jobId}:PREPAY`, jobId);
    keyToJobId.set(`prepay:${jobId}:COMMISSION`, jobId);
    keyToJobId.set(`prepay:${jobId}:LEDGER_HOLD`, jobId);
    keyToJobId.set(`prepay:${jobId}:LEDGER_COMMISSION`, jobId);
  }
  // D1's bound-parameter budget is lower than a typical PostgreSQL limit.
  // Keep each batch below 100 exact idempotency keys (20 jobs × 4 keys).
  const batches: string[][] = [];
  for (let index = 0; index < jobIds.length; index += 20) {
    const batchJobIds = jobIds.slice(index, index + 20);
    batches.push(batchJobIds.flatMap((jobId) => [
      `prepay:${jobId}:PREPAY`,
      `prepay:${jobId}:COMMISSION`,
      `prepay:${jobId}:LEDGER_HOLD`,
      `prepay:${jobId}:LEDGER_COMMISSION`,
    ]));
  }
  const results = await Promise.all(batches.map(async (keys) => {
    const [transactions, ledgers] = await Promise.all([
      db.walletTransaction.findMany({
        where: { idempotencyKey: { in: keys } },
        select: { idempotencyKey: true },
      }),
      db.walletLedger.findMany({
        where: { idempotencyKey: { in: keys } },
        select: { idempotencyKey: true },
      }),
    ]);
    return [...transactions, ...ledgers];
  }));

  for (const row of results.flat()) {
    if (typeof row.idempotencyKey === "string") {
      const jobId = keyToJobId.get(row.idempotencyKey);
      if (jobId) evidenceJobIds.add(jobId);
    }
  }
  return evidenceJobIds;
}


export type LegacyPrepayEvidenceResult =
  | { required: false }
  | { required: true; reason: "JOB_PREPAY_MARKER_PRESENT" | "ORPHAN_LEGACY_PREPAY_RECORDS" };

/**
 * Detects old simulator evidence before issuing or collecting an invoice.
 * A Job flag or any of the legacy wallet/ledger rows is enough to require
 * reconciliation; none of those records proves a provider-verified receipt.
 */
export async function inspectLegacyPrepayEvidence(
  db: Pick<PrismaClient, "walletTransaction" | "walletLedger">,
  jobId: string,
  prepayPaid: boolean,
): Promise<LegacyPrepayEvidenceResult> {
  if (prepayPaid) return { required: true, reason: "JOB_PREPAY_MARKER_PRESENT" };

  const [prepayTransaction, commissionTransaction, holdLedger, commissionLedger] = await Promise.all([
    db.walletTransaction.findUnique({
      where: { idempotencyKey: `prepay:${jobId}:PREPAY` },
      select: { id: true },
    }),
    db.walletTransaction.findUnique({
      where: { idempotencyKey: `prepay:${jobId}:COMMISSION` },
      select: { id: true },
    }),
    db.walletLedger.findUnique({
      where: { idempotencyKey: `prepay:${jobId}:LEDGER_HOLD` },
      select: { id: true },
    }),
    db.walletLedger.findUnique({
      where: { idempotencyKey: `prepay:${jobId}:LEDGER_COMMISSION` },
      select: { id: true },
    }),
  ]);

  return [prepayTransaction, commissionTransaction, holdLedger, commissionLedger].some(Boolean)
    ? { required: true, reason: "ORPHAN_LEGACY_PREPAY_RECORDS" }
    : { required: false };
}

import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";
import { calculateAdvanceApplicationV2 } from "@/lib/finance/advance-application";
import { getInvoiceAmountDueSnapshot, type InvoiceAmountDueSnapshot } from "@/lib/finance/invoice-amount-due";
import { getD1Binding } from "@/lib/idempotency";
import { toSafeIntegerIrr } from "@/lib/money/provenance";

const ACTIVE_PAYMENT_ATTEMPT_STATUSES = [
  "INITIATION_PENDING", "REDIRECT_READY", "CALLBACK_RECEIVED", "VERIFYING", "REVIEW_REQUIRED",
] as const;

export class AdvanceApplicationPersistenceError extends Error {
  constructor(
    public readonly code:
      | "INVOICE_BALANCE_UNAVAILABLE"
      | "ADVANCE_EVIDENCE_MISMATCH"
      | "ADVANCE_APPLICATION_CONFLICT"
      | "ADVANCE_APPLICATION_RETRY_REQUIRED",
  ) {
    super(code);
    this.name = "AdvanceApplicationPersistenceError";
  }
}

export type ApplyAvailableAdvancesResult = {
  status: "APPLIED" | "NO_AMOUNT_DUE" | "NO_AVAILABLE_ADVANCE";
  snapshot: InvoiceAmountDueSnapshot;
  applicationsCreated: number;
  appliedAmountIrr: number;
};

function safeAmount(value: unknown): number {
  const parsed = toSafeIntegerIrr(value);
  if (parsed === null || parsed < 0) {
    throw new AdvanceApplicationPersistenceError("ADVANCE_EVIDENCE_MISMATCH");
  }
  return parsed;
}

function sumAmounts(values: readonly unknown[]): number {
  let total = BigInt(0);
  for (const value of values) {
    const parsed = safeAmount(value);
    total += BigInt(parsed);
    if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new AdvanceApplicationPersistenceError("ADVANCE_EVIDENCE_MISMATCH");
    }
  }
  return Number(total);
}

function verifiedAdvanceReceiptAmount(advance: any, snapshot: InvoiceAmountDueSnapshot): number {
  const receipt = advance.receipt;
  const amount = safeAmount(receipt?.amountIrr);
  if (
    amount <= 0 ||
    advance.billingCaseId !== snapshot.billingCaseId ||
    advance.customerId !== snapshot.customerId ||
    receipt?.purpose !== "CUSTOMER_ADVANCE" ||
    receipt?.invoiceId !== null ||
    receipt?.billingCaseId !== snapshot.billingCaseId ||
    receipt?.customerId !== snapshot.customerId ||
    receipt?.currency !== "IRR" ||
    typeof receipt?.provider !== "string" ||
    !receipt.provider.trim() ||
    typeof receipt?.providerReceiptId !== "string" ||
    !receipt.providerReceiptId.trim() ||
    typeof receipt?.verificationEvidenceHash !== "string" ||
    !receipt.verificationEvidenceHash.trim() ||
    !(receipt?.verifiedAt instanceof Date) ||
    Number.isNaN(receipt.verifiedAt.getTime())
  ) {
    throw new AdvanceApplicationPersistenceError("ADVANCE_EVIDENCE_MISMATCH");
  }
  return amount;
}

function calculateForAdvance(
  advance: any,
  snapshot: InvoiceAmountDueSnapshot,
  invoiceAdvanceAppliedIrr: number,
) {
  const receiptAmount = verifiedAdvanceReceiptAmount(advance, snapshot);
  const applications = advance.applications ?? [];
  if (applications.some((row: any) => row.invoiceId !== snapshot.invoiceId)) {
    throw new AdvanceApplicationPersistenceError("ADVANCE_EVIDENCE_MISMATCH");
  }
  const priorApplications = sumAmounts(applications.map((row: any) => row.amountIrr));
  const confirmedRefunds = sumAmounts((advance.refunds ?? []).map((row: any) => row.amountIrr));
  if (priorApplications + confirmedRefunds > receiptAmount) {
    throw new AdvanceApplicationPersistenceError("ADVANCE_EVIDENCE_MISMATCH");
  }

  return calculateAdvanceApplicationV2({
    advanceBillingCaseId: advance.billingCaseId,
    invoiceBillingCaseId: snapshot.billingCaseId,
    invoiceGrossAmountIrr: String(snapshot.grossAmountIrr),
    invoiceVerifiedPaymentsAppliedIrr: snapshot.verifiedInvoicePaymentsAppliedIrr > 0
      ? [String(snapshot.verifiedInvoicePaymentsAppliedIrr)]
      : [],
    invoiceAdvanceApplicationsAppliedIrr: invoiceAdvanceAppliedIrr > 0
      ? [String(invoiceAdvanceAppliedIrr)]
      : [],
    advanceReceiptAmountIrr: String(receiptAmount),
    advancePriorApplicationsIrr: priorApplications > 0 ? [String(priorApplications)] : [],
    advanceConfirmedRefundsIrr: confirmedRefunds > 0 ? [String(confirmedRefunds)] : [],
  });
}

function applicationKey(advanceId: string, invoiceId: string, sequence: number): string {
  return `advance-application:v1:${advanceId}:${invoiceId}:${sequence}`;
}

async function applyWithPrisma(
  db: PrismaClient,
  invoiceId: string,
): Promise<ApplyAvailableAdvancesResult> {
  for (let attemptNumber = 0; attemptNumber < 3; attemptNumber += 1) {
    try {
      return await db.$transaction(async (tx) => {
        const preflight = await getInvoiceAmountDueSnapshot(tx, invoiceId);
        if (preflight.amountDueIrr === 0) {
          return { status: "NO_AMOUNT_DUE", snapshot: preflight, applicationsCreated: 0, appliedAmountIrr: 0 };
        }
        if (preflight.unappliedAdvanceIrr === 0) {
          return { status: "NO_AVAILABLE_ADVANCE", snapshot: preflight, applicationsCreated: 0, appliedAmountIrr: 0 };
        }
        const lock = await tx.billingCase.updateMany({
          where: { id: preflight.billingCaseId },
          data: { updatedAt: new Date() },
        });
        if (lock.count !== 1) {
          throw new AdvanceApplicationPersistenceError("INVOICE_BALANCE_UNAVAILABLE");
        }
        // Re-read all evidence only after taking the shared BillingCase write
        // fence used by payment-attempt reservation.
        let snapshot = await getInvoiceAmountDueSnapshot(tx, invoiceId);
        const invoiceState = await tx.invoice.findUnique({
          where: { id: invoiceId },
          select: { status: true },
        });
        if (!invoiceState || !["SENT", "APPROVED", "OVERDUE"].includes(invoiceState.status)) {
          throw new AdvanceApplicationPersistenceError("ADVANCE_APPLICATION_CONFLICT");
        }
        const activeAttempt = await tx.paymentAttempt.findFirst({
          where: {
            billingCaseId: snapshot.billingCaseId,
            OR: [
              { status: { in: [...ACTIVE_PAYMENT_ATTEMPT_STATUSES] } },
              { activeInvoiceId: invoiceId },
            ],
          },
          select: { orderId: true, status: true },
        });
        if (activeAttempt) {
          throw new AdvanceApplicationPersistenceError("ADVANCE_APPLICATION_CONFLICT");
        }
        if (snapshot.amountDueIrr === 0) {
          return { status: "NO_AMOUNT_DUE", snapshot, applicationsCreated: 0, appliedAmountIrr: 0 };
        }
        if (snapshot.unappliedAdvanceIrr === 0) {
          return { status: "NO_AVAILABLE_ADVANCE", snapshot, applicationsCreated: 0, appliedAmountIrr: 0 };
        }

        const advances = await tx.customerAdvance.findMany({
          where: { billingCaseId: snapshot.billingCaseId },
          include: { receipt: true, applications: true, refunds: true },
          orderBy: { createdAt: "asc" },
        });

        let due = snapshot.amountDueIrr;
        let invoiceAdvanceApplied = snapshot.advanceApplicationsAppliedIrr;
        let applicationsCreated = 0;
        let appliedAmountIrr = 0;

        for (const advance of advances) {
          if (due <= 0) break;
          const calculation = calculateForAdvance(advance, snapshot, invoiceAdvanceApplied);
          const amountToApply = Number(calculation.amountToApplyIrr);
          if (!Number.isSafeInteger(amountToApply) || amountToApply < 0) {
            throw new AdvanceApplicationPersistenceError("ADVANCE_EVIDENCE_MISMATCH");
          }
          if (amountToApply === 0) continue;

          const sequence = (advance.applications?.length ?? 0) + 1;
          const idempotencyKey = applicationKey(advance.id, invoiceId, sequence);
          const application = await tx.advanceApplication.create({
            data: {
              advanceId: advance.id,
              invoiceId,
              amountIrr: BigInt(amountToApply),
              idempotencyKey,
            },
            select: { id: true },
          });
          const sourceEventKey = "mekanix:advance-application:" + application.id + ":v1";
          const now = new Date();
          await tx.financialPostingTask.upsert({
            where: { sourceEventKey },
            create: {
              sourceEventKey,
              sourceType: "AdvanceApplication",
              sourceId: application.id,
              eventType: "CUSTOMER_ADVANCE_APPLIED",
              billingCaseId: snapshot.billingCaseId,
              invoiceId,
              amountIrr: BigInt(amountToApply),
              state: "PENDING",
              nextAttemptAt: now,
            },
            update: { updatedAt: now },
          });

          applicationsCreated += 1;
          appliedAmountIrr += amountToApply;
          due -= amountToApply;
          invoiceAdvanceApplied += amountToApply;
        }

        snapshot = await getInvoiceAmountDueSnapshot(tx, invoiceId);
        return {
          status: applicationsCreated > 0 ? "APPLIED" : "NO_AVAILABLE_ADVANCE",
          snapshot,
          applicationsCreated,
          appliedAmountIrr,
        };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
      const retryableConflict = code === "P2034" || code === "P2002" ||
        /serialization failure|database is locked|SQLITE_BUSY/i.test(String(error));
      if (retryableConflict && attemptNumber < 2) continue;
      if (code === "P2002") {
        throw new AdvanceApplicationPersistenceError("ADVANCE_APPLICATION_CONFLICT");
      }
      if (retryableConflict) {
        throw new AdvanceApplicationPersistenceError("ADVANCE_APPLICATION_RETRY_REQUIRED");
      }
      throw error;
    }
  }
  throw new AdvanceApplicationPersistenceError("ADVANCE_APPLICATION_RETRY_REQUIRED");
}

async function applyWithD1(
  db: PrismaClient,
  invoiceId: string,
  d1: NonNullable<Awaited<ReturnType<typeof getD1Binding>>>,
): Promise<ApplyAvailableAdvancesResult> {
  const snapshot = await getInvoiceAmountDueSnapshot(db, invoiceId);
  const activeAttempt = await db.paymentAttempt.findFirst({
    where: {
      billingCaseId: snapshot.billingCaseId,
      OR: [
              { status: { in: [...ACTIVE_PAYMENT_ATTEMPT_STATUSES] } },
              { activeInvoiceId: invoiceId },
            ],
    },
    select: { orderId: true, status: true },
  });
  if (activeAttempt) {
    throw new AdvanceApplicationPersistenceError("ADVANCE_APPLICATION_CONFLICT");
  }
  if (snapshot.amountDueIrr === 0) {
    return { status: "NO_AMOUNT_DUE", snapshot, applicationsCreated: 0, appliedAmountIrr: 0 };
  }
  if (snapshot.unappliedAdvanceIrr === 0) {
    return { status: "NO_AVAILABLE_ADVANCE", snapshot, applicationsCreated: 0, appliedAmountIrr: 0 };
  }

  const advances = await db.customerAdvance.findMany({
    where: { billingCaseId: snapshot.billingCaseId },
    include: { receipt: true, applications: true, refunds: true },
    orderBy: { createdAt: "asc" },
  });

  let due = snapshot.amountDueIrr;
  let invoiceAdvanceApplied = snapshot.advanceApplicationsAppliedIrr;
  let applicationsCreated = 0;
  let appliedAmountIrr = 0;
  const statements: Array<ReturnType<typeof d1.prepare>> = [];
  const applicationKeys: string[] = [];
  const now = new Date().toISOString();

  for (const advance of advances) {
    if (due <= 0) break;
    const calculation = calculateForAdvance(advance, snapshot, invoiceAdvanceApplied);
    const amountToApply = Number(calculation.amountToApplyIrr);
    if (!Number.isSafeInteger(amountToApply) || amountToApply < 0) {
      throw new AdvanceApplicationPersistenceError("ADVANCE_EVIDENCE_MISMATCH");
    }
    if (amountToApply === 0) continue;

    const sequence = (advance.applications?.length ?? 0) + 1;
    const idempotencyKey = applicationKey(advance.id, invoiceId, sequence);
    const applicationId = crypto.randomUUID();
    const sourceEventKey = "mekanix:advance-application:" + applicationId + ":v1";
    const insert = d1.prepare(
      'INSERT INTO "AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt") ' +
      'SELECT ?, ca."id", i."id", ?, ?, ? ' +
      'FROM "CustomerAdvance" ca ' +
      'JOIN "PaymentReceipt" r ON r."id" = ca."receiptId" ' +
      'JOIN "BillingCase" bc ON bc."id" = ca."billingCaseId" ' +
      'JOIN "Invoice" i ON i."id" = ? ' +
      'WHERE ca."id" = ? AND ca."billingCaseId" = ? AND ca."customerId" = ? ' +
      'AND bc."invoiceId" = i."id" AND bc."customerId" = ca."customerId" ' +
      'AND i."status" IN (\'SENT\',\'APPROVED\',\'OVERDUE\') ' +
      'AND i."currency" = \'IRR\' AND i."financialUnitStatus" = \'VERIFIED_IRR\' ' +
      'AND CAST(i."total" AS NUMERIC) = ? ' +
      'AND r."purpose" = \'CUSTOMER_ADVANCE\' AND r."invoiceId" IS NULL ' +
      'AND r."billingCaseId" = ca."billingCaseId" AND r."customerId" = ca."customerId" ' +
      'AND r."currency" = \'IRR\' AND r."verifiedAt" IS NOT NULL ' +
      'AND length(trim(r."providerReceiptId")) > 0 AND length(trim(r."verificationEvidenceHash")) > 0 ' +
      'AND ? <= (r."amountIrr" - COALESCE((SELECT SUM(aa."amountIrr") FROM "AdvanceApplication" aa WHERE aa."advanceId" = ca."id"), 0) ' +
      '- COALESCE((SELECT SUM(ar."amountIrr") FROM "AdvanceRefund" ar WHERE ar."advanceId" = ca."id"), 0)) ' +
      'AND ? <= (CAST(i."total" AS NUMERIC) ' +
      '- COALESCE((SELECT SUM(ipa."amountIrr") FROM "InvoicePaymentApplication" ipa WHERE ipa."invoiceId" = i."id"), 0) ' +
      '- COALESCE((SELECT SUM(aa."amountIrr") FROM "AdvanceApplication" aa WHERE aa."invoiceId" = i."id"), 0)) ' +
      'AND NOT EXISTS (SELECT 1 FROM "PaymentAttempt" pa WHERE pa."billingCaseId" = bc."id" ' +
      'AND (pa."status" IN (\'INITIATION_PENDING\',\'REDIRECT_READY\',\'CALLBACK_RECEIVED\',\'VERIFYING\',\'REVIEW_REQUIRED\') OR pa."activeInvoiceId" = i."id")) ' +
      'AND NOT EXISTS (SELECT 1 FROM "AdvanceApplication" prior WHERE prior."idempotencyKey" = ?) ' +
      'ON CONFLICT("idempotencyKey") DO NOTHING'
    ).bind(
      applicationId, amountToApply, idempotencyKey, now,
      invoiceId, advance.id, snapshot.billingCaseId, snapshot.customerId,
      snapshot.grossAmountIrr, amountToApply, amountToApply, idempotencyKey,
    );
    const assertInserted = d1.prepare(
      'SELECT CASE WHEN EXISTS (' +
      'SELECT 1 FROM "AdvanceApplication" aa ' +
      'JOIN "CustomerAdvance" ca ON ca."id" = aa."advanceId" ' +
      'WHERE aa."idempotencyKey" = ? AND aa."advanceId" = ? AND aa."invoiceId" = ? ' +
      'AND aa."amountIrr" = ? AND ca."billingCaseId" = ? AND ca."customerId" = ?' +
      ') THEN 1 ELSE json_extract(\'not-json\', \'$\') END'
    ).bind(
      idempotencyKey, advance.id, invoiceId, amountToApply,
      snapshot.billingCaseId, snapshot.customerId,
    );
    const insertPostingTask = d1.prepare(
      'INSERT INTO "FinancialPostingTask" ("id", "sourceEventKey", "sourceType", "sourceId", "eventType", "billingCaseId", "invoiceId", "amountIrr", "state", "attemptCount", "nextAttemptAt", "createdAt", "updatedAt") ' +
      'SELECT ?, \'mekanix:advance-application:\' || aa."id" || \':v1\', \'AdvanceApplication\', aa."id", \'CUSTOMER_ADVANCE_APPLIED\', ca."billingCaseId", aa."invoiceId", aa."amountIrr", \'PENDING\', 0, ?, ?, ? ' +
      'FROM "AdvanceApplication" aa JOIN "CustomerAdvance" ca ON ca."id" = aa."advanceId" ' +
      'WHERE aa."idempotencyKey" = ? AND aa."invoiceId" = ? AND ca."billingCaseId" = ? ' +
      'ON CONFLICT("sourceEventKey") DO UPDATE SET "updatedAt" = excluded."updatedAt"'
    ).bind(crypto.randomUUID(), now, now, now, idempotencyKey, invoiceId, snapshot.billingCaseId);
    const assertPostingTask = d1.prepare(
      'SELECT CASE WHEN EXISTS (' +
      'SELECT 1 FROM "FinancialPostingTask" t JOIN "AdvanceApplication" aa ON t."sourceId" = aa."id" ' +
      'WHERE aa."idempotencyKey" = ? AND t."sourceEventKey" = \'mekanix:advance-application:\' || aa."id" || \':v1\' ' +
      'AND t."sourceType" = \'AdvanceApplication\' AND t."eventType" = \'CUSTOMER_ADVANCE_APPLIED\' ' +
      'AND t."billingCaseId" = ? AND t."invoiceId" = ? AND t."amountIrr" = aa."amountIrr") ' +
      'THEN 1 ELSE json_extract(\'not-json\', \'$\') END'
    ).bind(idempotencyKey, snapshot.billingCaseId, invoiceId);
    statements.push(insert, assertInserted, insertPostingTask, assertPostingTask);
    applicationKeys.push(idempotencyKey);

    due -= amountToApply;
    invoiceAdvanceApplied += amountToApply;
  }

  let batchResults: Awaited<ReturnType<typeof d1.batch>> = [];
  if (statements.length > 0) {
    const lockBillingCase = d1.prepare(
      'UPDATE "BillingCase" SET "updatedAt" = ? WHERE "id" = ?'
    ).bind(now, snapshot.billingCaseId);
    const assertBillingCaseLock = d1.prepare(
      'SELECT CASE WHEN changes() = 1 THEN 1 ELSE json_extract(\'not-json\', \'$\') END'
    );
    statements.unshift(lockBillingCase, assertBillingCaseLock);
    try {
      batchResults = await d1.batch(statements);
    } catch (error) {
      if (/malformed JSON|ADVANCE_APPLICATION_CASE_MISMATCH/i.test(String(error))) {
        throw new AdvanceApplicationPersistenceError("ADVANCE_APPLICATION_RETRY_REQUIRED");
      }
      throw error;
    }
  }

  for (let index = 0; index < applicationKeys.length; index += 1) {
    if (batchResults[2 + index * 4]?.meta?.changes === 1) applicationsCreated += 1;
  }
  if (applicationKeys.length > 0) {
    const persisted = await db.advanceApplication.findMany({
      where: { idempotencyKey: { in: applicationKeys } },
      select: { amountIrr: true },
    });
    appliedAmountIrr = sumAmounts(persisted.map((row) => row.amountIrr));
  }

  const fresh = await getInvoiceAmountDueSnapshot(db, invoiceId);
  return {
    status: appliedAmountIrr > 0 ? "APPLIED" : "NO_AVAILABLE_ADVANCE",
    snapshot: fresh,
    applicationsCreated,
    appliedAmountIrr,
  };
}

/**
 * Apply as much verified customer advance as possible to the final invoice,
 * only inside its owning BillingCase. Applications are append-only and
 * idempotent. Any excess remains a customer liability; this function never
 * creates revenue, wallet credit, settlement allocation or a refund.
 */
export async function applyAvailableCustomerAdvancesToInvoice(
  db: PrismaClient,
  invoiceId: string,
): Promise<ApplyAvailableAdvancesResult> {
  if (typeof invoiceId !== "string" || !invoiceId.trim()) {
    throw new AdvanceApplicationPersistenceError("INVOICE_BALANCE_UNAVAILABLE");
  }
  const d1 = await getD1Binding();
  if (d1) return applyWithD1(db, invoiceId, d1);
  return applyWithPrisma(db, invoiceId);
}

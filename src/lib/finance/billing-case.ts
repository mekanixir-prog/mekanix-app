import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";

export class BillingCaseConflictError extends Error {
  constructor(message = "BillingCase ownership or invoice linkage conflicts with the Job") {
    super(message);
    this.name = "BillingCaseConflictError";
  }
}

/**
 * Resolve the one durable billing identity for a Job.
 *
 * The unique Job constraint is the concurrency gate: if two requests race to
 * create the case, the loser reloads the committed row and verifies ownership.
 */
export async function ensureBillingCaseForJob(db: PrismaClient, jobId: string) {
  const job = await db.job.findUnique({
    where: { id: jobId },
    select: { id: true, request: { select: { customerId: true } } },
  });
  if (!job) throw new BillingCaseConflictError("Job does not exist");

  const existing = await db.billingCase.findUnique({ where: { jobId } });
  if (existing) {
    if (existing.customerId !== job.request.customerId) {
      throw new BillingCaseConflictError("BillingCase customer does not own this Job");
    }
    return existing;
  }

  try {
    return await db.billingCase.create({
      data: {
        jobId,
        customerId: job.request.customerId,
        status: "OPEN",
      },
    });
  } catch (error) {
    // A concurrent request may have won the unique(jobId) insert. Only accept
    // that row after independently checking the customer ownership invariant.
    const raced = await db.billingCase.findUnique({ where: { jobId } });
    if (raced && raced.customerId === job.request.customerId) return raced;
    throw error;
  }
}

/**
 * Link the final invoice to its pre-existing BillingCase. The invoice must
 * belong to this Job, and a case already linked elsewhere is never reassigned.
 */
export async function linkBillingCaseToInvoice(
  db: PrismaClient,
  jobId: string,
  invoiceId: string,
) {
  const invoice = await db.invoice.findUnique({
    where: { id: invoiceId },
    select: { id: true, jobId: true },
  });
  if (!invoice || invoice.jobId !== jobId) {
    throw new BillingCaseConflictError("Invoice does not belong to this Job");
  }

  const billingCase = await ensureBillingCaseForJob(db, jobId);
  if (billingCase.invoiceId && billingCase.invoiceId !== invoiceId) {
    throw new BillingCaseConflictError("BillingCase is already linked to another Invoice");
  }

  return db.billingCase.update({
    where: { jobId },
    data: { invoiceId, status: "INVOICED" },
  });
}


/**
 * Create the final invoice and link it to its BillingCase as one atomic unit.
 * The D1 path uses a single D1 batch with assertions after every required
 * write; the Prisma path uses an interactive transaction. A failed link must
 * never leave an orphan invoice or a partially linked BillingCase.
 */
export async function createInvoiceAndLinkBillingCaseAtomically(
  db: PrismaClient,
  invoice: import("@/lib/job-status-atomic").AtomicInvoiceInput,
  expectedJob: {
    technicianId: string;
    updatedAt: Date;
    requestUpdatedAt: Date;
    vehicleType: string;
    trackingOriginId: string | null;
  },
): Promise<void> {
  const invoiceTotal = new Prisma.Decimal(invoice.total);
  if (
    !invoiceTotal.isInteger() ||
    !invoiceTotal.isPositive() ||
    invoiceTotal.greaterThan(Number.MAX_SAFE_INTEGER)
  ) {
    throw new BillingCaseConflictError("Invoice total must be a positive safe integer in IRR");
  }
  const invoiceAmountIrr = BigInt(invoiceTotal.toFixed(0));
  const issuedTaskKey = "mekanix:invoice-issued:" + invoice.id + ":v1";
  const grossSettlementTaskKey = "mekanix:invoice-gross-settled:" + invoice.id + ":v1";
  const d1 = await (await import("@/lib/idempotency")).getD1Binding();
  if (d1) {
    const now = new Date().toISOString();
    const assertOneChange = () =>
      d1.prepare("SELECT CASE WHEN changes() = 1 THEN 1 ELSE json_extract('not-json', '$') END").bind();

    const statements = [
      d1.prepare(
        'INSERT INTO "BillingCase" ("id", "jobId", "customerId", "status", "createdAt", "updatedAt")' +
        ' SELECT ?, j."id", sr."customerId", \'OPEN\', ?, ? FROM "Job" j' +
        ' JOIN "ServiceRequest" sr ON sr."id" = j."requestId"' +
        ' JOIN "Vehicle" v ON v."id" = sr."vehicleId"' +
        ' WHERE j."id" = ? AND j."status" IN (\'WAITING_APPROVAL\', \'COMPLETED\')' +
        ' AND j."technicianId" = ? AND j."updatedAt" = ?' +
        ' AND sr."updatedAt" = ? AND v."type" = ?' +
        ' AND COALESCE((SELECT te."id" FROM "TrackingEvent" te WHERE te."jobId" = j."id" ORDER BY te."ts" ASC LIMIT 1), \'\') = COALESCE(?, \'\')' +
        ' ON CONFLICT("jobId") DO UPDATE SET "updatedAt" = excluded."updatedAt"' +
        ' WHERE "BillingCase"."customerId" = excluded."customerId"' +
        ' AND ("BillingCase"."invoiceId" IS NULL OR "BillingCase"."invoiceId" = ?)'
      ).bind(
        crypto.randomUUID(), now, now, invoice.jobId, expectedJob.technicianId,
        expectedJob.updatedAt.toISOString(), expectedJob.requestUpdatedAt.toISOString(),
        expectedJob.vehicleType, expectedJob.trackingOriginId, invoice.id,
      ),
      assertOneChange(),
      d1.prepare(
        'INSERT INTO "Invoice"' +
        ' ("id", "code", "jobId", "laborHours", "laborRate", "laborTotal", "partsTotal",' +
        ' "travelFee", "inspectionFee", "emergencyFee", "subtotal", "taxRate", "taxTotal", "discount", "total", "currency",' +
        ' "pricingVersion", "commercialPolicyVersion", "commercialPolicySnapshot", "financialUnitStatus", "status", "notes", "createdAt", "updatedAt")' +
        ' SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?' +
        ' WHERE EXISTS (SELECT 1 FROM "Job" j' +
        ' JOIN "ServiceRequest" sr ON sr."id" = j."requestId"' +
        ' JOIN "Vehicle" v ON v."id" = sr."vehicleId"' +
        ' WHERE j."id" = ? AND j."status" IN (\'WAITING_APPROVAL\', \'COMPLETED\')' +
        ' AND j."technicianId" = ? AND j."updatedAt" = ?' +
        ' AND sr."updatedAt" = ? AND v."type" = ?' +
        ' AND COALESCE((SELECT te."id" FROM "TrackingEvent" te WHERE te."jobId" = j."id" ORDER BY te."ts" ASC LIMIT 1), \'\') = COALESCE(?, \'\'))' +
        ' AND NOT EXISTS (SELECT 1 FROM "Invoice" i WHERE i."jobId" = ?)'
      ).bind(
        invoice.id, invoice.code, invoice.jobId, invoice.laborHours, invoice.laborRate,
        invoice.laborTotal, invoice.partsTotal, invoice.travelFee, invoice.inspectionFee,
        invoice.emergencyFee, invoice.subtotal, invoice.taxRate, invoice.taxTotal,
        invoice.discount, invoice.total, invoice.currency, invoice.pricingVersion,
        invoice.commercialPolicyVersion ?? null, invoice.commercialPolicySnapshot ?? null,
        invoice.financialUnitStatus, invoice.status, invoice.notes, now, now,
        invoice.jobId, expectedJob.technicianId, expectedJob.updatedAt.toISOString(),
        expectedJob.requestUpdatedAt.toISOString(), expectedJob.vehicleType,
        expectedJob.trackingOriginId, invoice.jobId,
      ),
      assertOneChange(),
      d1.prepare(
        'UPDATE "BillingCase" SET "invoiceId" = ?, "status" = \'INVOICED\', "updatedAt" = ?' +
        ' WHERE "jobId" = ? AND ("invoiceId" IS NULL OR "invoiceId" = ?)' +
        ' AND EXISTS (SELECT 1 FROM "Invoice" i WHERE i."id" = ? AND i."jobId" = ?)'
      ).bind(invoice.id, now, invoice.jobId, invoice.id, invoice.id, invoice.jobId),
      assertOneChange(),
      d1.prepare(
        'INSERT INTO "FinancialPostingTask" ("id", "sourceEventKey", "sourceType", "sourceId", "eventType", "billingCaseId", "invoiceId", "amountIrr", "state", "attemptCount", "nextAttemptAt", "createdAt", "updatedAt")' +
        ' SELECT ?, ?, \'Invoice\', i."id", \'INVOICE_ISSUED_GROSS\', bc."id", i."id", ?, \'PENDING\', 0, ?, ?, ?' +
        ' FROM "Invoice" i JOIN "BillingCase" bc ON bc."invoiceId" = i."id"' +
        ' WHERE i."id" = ? AND bc."jobId" = ?' +
        ' ON CONFLICT("sourceEventKey") DO UPDATE SET "updatedAt" = excluded."updatedAt"'
      ).bind(crypto.randomUUID(), issuedTaskKey, invoiceAmountIrr.toString(), now, now, now, invoice.id, invoice.jobId),
      assertOneChange(),
      d1.prepare(
        'INSERT INTO "FinancialPostingTask" ("id", "sourceEventKey", "sourceType", "sourceId", "eventType", "billingCaseId", "invoiceId", "amountIrr", "state", "attemptCount", "nextAttemptAt", "createdAt", "updatedAt")' +
        ' SELECT ?, ?, \'Invoice\', i."id", \'INVOICE_GROSS_SETTLED\', bc."id", i."id", ?, \'PENDING\', 0, ?, ?, ?' +
        ' FROM "Invoice" i JOIN "BillingCase" bc ON bc."invoiceId" = i."id"' +
        ' WHERE i."id" = ? AND bc."jobId" = ?' +
        ' ON CONFLICT("sourceEventKey") DO UPDATE SET "updatedAt" = excluded."updatedAt"'
      ).bind(crypto.randomUUID(), grossSettlementTaskKey, invoiceAmountIrr.toString(), now, now, now, invoice.id, invoice.jobId),
      assertOneChange(),
    ];

    try {
      await d1.batch(statements);
      return;
    } catch (error) {
      if (error instanceof Error && /malformed JSON/i.test(error.message)) {
        throw new BillingCaseConflictError("Invoice and BillingCase could not be committed atomically");
      }
      throw error;
    }
  }

  await db.$transaction(async (tx) => {
    const job = await tx.job.findUnique({
      where: { id: invoice.jobId },
      select: {
        id: true,
        status: true,
        technicianId: true,
        updatedAt: true,
        request: {
          select: {
            customerId: true,
            updatedAt: true,
            vehicle: { select: { type: true } },
          },
        },
        tracking: { orderBy: { ts: "asc" }, take: 1, select: { id: true } },
      },
    });
    if (!job) throw new BillingCaseConflictError("Job does not exist");
    if (
      !["WAITING_APPROVAL", "COMPLETED"].includes(job.status) ||
      job.technicianId !== expectedJob.technicianId ||
      job.updatedAt.getTime() !== expectedJob.updatedAt.getTime() ||
      job.request.updatedAt.getTime() !== expectedJob.requestUpdatedAt.getTime() ||
      job.request.vehicle.type !== expectedJob.vehicleType ||
      (job.tracking[0]?.id ?? null) !== expectedJob.trackingOriginId
    ) {
      throw new BillingCaseConflictError("Job changed after invoice pricing was calculated");
    }

    const existing = await tx.billingCase.findUnique({ where: { jobId: invoice.jobId } });
    if (existing && (
      existing.customerId !== job.request.customerId ||
      (existing.invoiceId && existing.invoiceId !== invoice.id)
    )) {
      throw new BillingCaseConflictError("BillingCase ownership or invoice linkage conflicts with the Job");
    }

    await tx.invoice.create({ data: invoice });
    const billingCase = await tx.billingCase.upsert({
      where: { jobId: invoice.jobId },
      create: {
        jobId: invoice.jobId,
        customerId: job.request.customerId,
        invoiceId: invoice.id,
        status: "INVOICED",
      },
      update: { invoiceId: invoice.id, status: "INVOICED" },
    });
    const now = new Date();
    await tx.financialPostingTask.upsert({
      where: { sourceEventKey: issuedTaskKey },
      create: {
        sourceEventKey: issuedTaskKey,
        sourceType: "Invoice",
        sourceId: invoice.id,
        eventType: "INVOICE_ISSUED_GROSS",
        billingCaseId: billingCase.id,
        invoiceId: invoice.id,
        amountIrr: invoiceAmountIrr,
        state: "PENDING",
        nextAttemptAt: now,
      },
      update: { updatedAt: now },
    });
    await tx.financialPostingTask.upsert({
      where: { sourceEventKey: grossSettlementTaskKey },
      create: {
        sourceEventKey: grossSettlementTaskKey,
        sourceType: "Invoice",
        sourceId: invoice.id,
        eventType: "INVOICE_GROSS_SETTLED",
        billingCaseId: billingCase.id,
        invoiceId: invoice.id,
        amountIrr: invoiceAmountIrr,
        state: "PENDING",
        nextAttemptAt: now,
      },
      update: { updatedAt: now },
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

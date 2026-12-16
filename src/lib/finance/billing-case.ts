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

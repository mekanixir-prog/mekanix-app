import { describe, expect, it, vi } from "vitest";
import {
  BillingCaseConflictError,
  ensureBillingCaseForJob,
  linkBillingCaseToInvoice,
} from "@/lib/finance/billing-case";

function makeDb() {
  const billingCase = {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  };
  const job = {
    findUnique: vi.fn().mockResolvedValue({
      id: "job-1",
      request: { customerId: "customer-1" },
    }),
  };
  const invoice = {
    findUnique: vi.fn().mockResolvedValue({ id: "invoice-1", jobId: "job-1" }),
  };
  return { billingCase, job, invoice } as any;
}

describe("BillingCase identity", () => {
  it("creates one open BillingCase for the Job owner before invoice issuance", async () => {
    const db = makeDb();
    db.billingCase.findUnique.mockResolvedValue(null);
    db.billingCase.create.mockResolvedValue({
      id: "billing-case-1",
      jobId: "job-1",
      customerId: "customer-1",
      invoiceId: null,
      status: "OPEN",
    });

    await expect(ensureBillingCaseForJob(db, "job-1")).resolves.toMatchObject({
      jobId: "job-1",
      customerId: "customer-1",
      invoiceId: null,
      status: "OPEN",
    });
    expect(db.billingCase.create).toHaveBeenCalledWith({
      data: { jobId: "job-1", customerId: "customer-1", status: "OPEN" },
    });
  });

  it("reuses a concurrently-created case only when ownership matches", async () => {
    const db = makeDb();
    db.billingCase.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: "billing-case-raced",
        jobId: "job-1",
        customerId: "customer-1",
        invoiceId: null,
      });
    db.billingCase.create.mockRejectedValue(new Error("unique(jobId)"));

    await expect(ensureBillingCaseForJob(db, "job-1")).resolves.toMatchObject({
      id: "billing-case-raced",
      customerId: "customer-1",
    });
  });

  it("rejects a BillingCase owned by a different customer", async () => {
    const db = makeDb();
    db.billingCase.findUnique.mockResolvedValue({
      id: "billing-case-1",
      jobId: "job-1",
      customerId: "other-customer",
      invoiceId: null,
    });

    await expect(ensureBillingCaseForJob(db, "job-1"))
      .rejects.toBeInstanceOf(BillingCaseConflictError);
  });

  it("links only an invoice belonging to the same Job", async () => {
    const db = makeDb();
    db.invoice.findUnique.mockResolvedValue({ id: "invoice-1", jobId: "another-job" });

    await expect(linkBillingCaseToInvoice(db, "job-1", "invoice-1"))
      .rejects.toBeInstanceOf(BillingCaseConflictError);
    expect(db.billingCase.update).not.toHaveBeenCalled();
  });

  it("links the final invoice without changing the BillingCase identity", async () => {
    const db = makeDb();
    db.invoice.findUnique.mockResolvedValue({ id: "invoice-1", jobId: "job-1" });
    db.billingCase.findUnique.mockResolvedValue({
      id: "billing-case-1",
      jobId: "job-1",
      customerId: "customer-1",
      invoiceId: null,
    });
    db.billingCase.update.mockResolvedValue({
      id: "billing-case-1",
      jobId: "job-1",
      customerId: "customer-1",
      invoiceId: "invoice-1",
      status: "INVOICED",
    });

    await expect(linkBillingCaseToInvoice(db, "job-1", "invoice-1")).resolves.toMatchObject({
      id: "billing-case-1",
      invoiceId: "invoice-1",
      status: "INVOICED",
    });
    expect(db.billingCase.update).toHaveBeenCalledWith({
      where: { jobId: "job-1" },
      data: { invoiceId: "invoice-1", status: "INVOICED" },
    });
  });
});

// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getD1Binding: vi.fn() }));
vi.mock("@/lib/idempotency", () => ({ getD1Binding: mocks.getD1Binding }));

import {
  BillingCaseConflictError,
  createInvoiceAndLinkBillingCaseAtomically,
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

  it("creates invoice issuance and gross-settlement posting tasks in the same Prisma transaction", async () => {
    mocks.getD1Binding.mockResolvedValue(null);
    const updatedAt = new Date("2026-12-28T08:00:00.000Z");
    const requestUpdatedAt = new Date("2026-12-28T07:00:00.000Z");
    const tx = {
      job: {
        findUnique: vi.fn().mockResolvedValue({
          id: "job-1",
          status: "COMPLETED",
          technicianId: "tech-1",
          updatedAt,
          request: {
            customerId: "customer-1",
            updatedAt: requestUpdatedAt,
            vehicle: { type: "PASSENGER" },
          },
          tracking: [],
        }),
      },
      billingCase: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockResolvedValue({ id: "billing-case-1" }),
      },
      invoice: { create: vi.fn().mockResolvedValue({ id: "invoice-1" }) },
      financialPostingTask: { upsert: vi.fn().mockResolvedValue({}) },
    };
    const db = {
      $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<void>) => callback(tx)),
    };
    const invoice = { id: "invoice-1", jobId: "job-1", total: 210_000 };
    const expectedJob = {
      technicianId: "tech-1",
      updatedAt,
      requestUpdatedAt,
      vehicleType: "PASSENGER",
      trackingOriginId: null,
    };

    await createInvoiceAndLinkBillingCaseAtomically(db as never, invoice as never, expectedJob);

    expect(tx.financialPostingTask.upsert).toHaveBeenNthCalledWith(1, {
      where: { sourceEventKey: "mekanix:invoice-issued:invoice-1:v1" },
      create: expect.objectContaining({
        sourceType: "Invoice",
        sourceId: "invoice-1",
        eventType: "INVOICE_ISSUED_GROSS",
        billingCaseId: "billing-case-1",
        invoiceId: "invoice-1",
        amountIrr: BigInt(210_000),
        state: "PENDING",
      }),
      update: { updatedAt: expect.any(Date) },
    });
    expect(tx.financialPostingTask.upsert).toHaveBeenNthCalledWith(2, {
      where: { sourceEventKey: "mekanix:invoice-gross-settled:invoice-1:v1" },
      create: expect.objectContaining({
        sourceType: "Invoice",
        sourceId: "invoice-1",
        eventType: "INVOICE_GROSS_SETTLED",
        billingCaseId: "billing-case-1",
        invoiceId: "invoice-1",
        amountIrr: BigInt(210_000),
        state: "PENDING",
      }),
      update: { updatedAt: expect.any(Date) },
    });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it("writes both invoice posting tasks inside the D1 atomic batch", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const d1 = {
      prepare: (sql: string) => ({
        bind: (...values: unknown[]) => {
          statements.push({ sql, values });
          return { sql, values };
        },
      }),
      batch: vi.fn(async (items: Array<{ sql: string }>) => {
        expect(items).toHaveLength(10);
        return [];
      }),
    };
    mocks.getD1Binding.mockResolvedValue(d1);
    const updatedAt = new Date("2026-12-28T08:00:00.000Z");
    const requestUpdatedAt = new Date("2026-12-28T07:00:00.000Z");
    const invoice = { id: "invoice-1", jobId: "job-1", total: 210_000 };
    const expectedJob = {
      technicianId: "tech-1",
      updatedAt,
      requestUpdatedAt,
      vehicleType: "PASSENGER",
      trackingOriginId: null,
    };

    await createInvoiceAndLinkBillingCaseAtomically({} as never, invoice as never, expectedJob);

    const sql = statements.map((statement) => statement.sql).join("\\n");
    expect(sql).toContain('INSERT INTO "FinancialPostingTask"');
    expect(sql).toContain("INVOICE_ISSUED_GROSS");
    expect(sql).toContain("INVOICE_GROSS_SETTLED");
    expect(d1.batch).toHaveBeenCalledTimes(1);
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

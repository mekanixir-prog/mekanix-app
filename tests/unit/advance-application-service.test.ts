// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyAvailableCustomerAdvancesToInvoice } from "@/lib/finance/advance-application-service";

const mocks = vi.hoisted(() => ({
  getD1Binding: vi.fn(),
  getInvoiceAmountDueSnapshot: vi.fn(),
}));

vi.mock("@/lib/idempotency", () => ({
  getD1Binding: mocks.getD1Binding,
}));

vi.mock("@/lib/finance/invoice-amount-due", () => ({
  getInvoiceAmountDueSnapshot: mocks.getInvoiceAmountDueSnapshot,
}));

const initialSnapshot = {
  invoiceId: "invoice-1",
  billingCaseId: "billing-case-1",
  customerId: "customer-1",
  grossAmountIrr: 100_000,
  verifiedInvoicePaymentsAppliedIrr: 25_000,
  advanceApplicationsAppliedIrr: 0,
  amountDueIrr: 75_000,
  unappliedAdvanceIrr: 30_000,
};

const finalSnapshot = {
  ...initialSnapshot,
  advanceApplicationsAppliedIrr: 30_000,
  amountDueIrr: 45_000,
  unappliedAdvanceIrr: 0,
};

function advance(overrides: Record<string, unknown> = {}) {
  return {
    id: "advance-1",
    billingCaseId: "billing-case-1",
    customerId: "customer-1",
    createdAt: new Date("2026-12-27T08:00:00.000Z"),
    receipt: {
      id: "receipt-advance-1",
      purpose: "CUSTOMER_ADVANCE",
      invoiceId: null,
      billingCaseId: "billing-case-1",
      customerId: "customer-1",
      provider: "ZARINPAL",
      providerReceiptId: "provider-ref-advance-1",
      amountIrr: BigInt(30_000),
      currency: "IRR",
      verificationEvidenceHash: "sha256:" + "a".repeat(64),
      verifiedAt: new Date("2026-12-27T07:00:00.000Z"),
    },
    applications: [],
    refunds: [],
    ...overrides,
  };
}

function prismaDb(advances = [advance()]) {
  const tx = {
    invoice: {
      findUnique: vi.fn().mockResolvedValue({ status: "SENT" }),
    },
    billingCase: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    paymentAttempt: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    customerAdvance: {
      findMany: vi.fn().mockResolvedValue(advances),
    },
    advanceApplication: {
      create: vi.fn().mockResolvedValue({ id: "advance-application-1" }),
    },
    financialPostingTask: {
      upsert: vi.fn().mockResolvedValue({ id: "posting-task-1" }),
    },
  };
  const db = {
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  };
  return { db, tx };
}

describe("applyAvailableCustomerAdvancesToInvoice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getD1Binding.mockResolvedValue(null);
    mocks.getInvoiceAmountDueSnapshot
      .mockResolvedValueOnce(initialSnapshot)
      .mockResolvedValueOnce(initialSnapshot)
      .mockResolvedValue(finalSnapshot);
  });

  it("applies the maximum available advance in the same BillingCase in one serializable transaction", async () => {
    const { db, tx } = prismaDb();

    const result = await applyAvailableCustomerAdvancesToInvoice(db as never, "invoice-1");

    expect(result).toMatchObject({
      status: "APPLIED",
      applicationsCreated: 1,
      appliedAmountIrr: 30_000,
      snapshot: finalSnapshot,
    });
    expect(tx.advanceApplication.create).toHaveBeenCalledWith({
      data: {
        advanceId: "advance-1",
        invoiceId: "invoice-1",
        amountIrr: BigInt(30_000),
        idempotencyKey: "advance-application:v1:advance-1:invoice-1:1",
      },
      select: { id: true },
    });
    expect(tx.financialPostingTask.upsert).toHaveBeenCalledWith({
      where: { sourceEventKey: "mekanix:advance-application:advance-application-1:v1" },
      create: expect.objectContaining({
        sourceType: "AdvanceApplication",
        sourceId: "advance-application-1",
        eventType: "CUSTOMER_ADVANCE_APPLIED",
        billingCaseId: "billing-case-1",
        invoiceId: "invoice-1",
        amountIrr: BigInt(30_000),
        state: "PENDING",
      }),
      update: { updatedAt: expect.any(Date) },
    });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.billingCase.updateMany).toHaveBeenCalledWith({
      where: { id: "billing-case-1" },
      data: { updatedAt: expect.any(Date) },
    });
    expect(mocks.getInvoiceAmountDueSnapshot).toHaveBeenCalledTimes(3);
  });

  it("does not create an application when the invoice has no remaining due", async () => {
    mocks.getInvoiceAmountDueSnapshot.mockReset();
    mocks.getInvoiceAmountDueSnapshot.mockResolvedValue({
      ...initialSnapshot,
      amountDueIrr: 0,
      unappliedAdvanceIrr: 30_000,
    });
    const { db, tx } = prismaDb();

    const result = await applyAvailableCustomerAdvancesToInvoice(db as never, "invoice-1");

    expect(result.status).toBe("NO_AMOUNT_DUE");
    expect(tx.advanceApplication.create).not.toHaveBeenCalled();
    expect(mocks.getInvoiceAmountDueSnapshot).toHaveBeenCalledTimes(1);
  });

  it("blocks advance application when the invoice is no longer payable", async () => {
    const { db, tx } = prismaDb();
    tx.invoice.findUnique.mockResolvedValue({ status: "PAID" });

    await expect(applyAvailableCustomerAdvancesToInvoice(db as never, "invoice-1"))
      .rejects.toMatchObject({ code: "ADVANCE_APPLICATION_CONFLICT" });
    expect(tx.advanceApplication.create).not.toHaveBeenCalled();
  });

  it("does not create an application when there is no available verified advance", async () => {
    mocks.getInvoiceAmountDueSnapshot.mockReset();
    mocks.getInvoiceAmountDueSnapshot.mockResolvedValue({
      ...initialSnapshot,
      unappliedAdvanceIrr: 0,
    });
    const { db, tx } = prismaDb([]);

    const result = await applyAvailableCustomerAdvancesToInvoice(db as never, "invoice-1");

    expect(result.status).toBe("NO_AVAILABLE_ADVANCE");
    expect(tx.advanceApplication.create).not.toHaveBeenCalled();
  });

  it("refuses to apply an advance while a payment attempt owns the invoice slot", async () => {
    const { db, tx } = prismaDb();
    tx.paymentAttempt.findFirst.mockResolvedValue({
      orderId: "active-order",
      status: "VERIFYING",
      purpose: "CUSTOMER_ADVANCE",
      invoiceId: null,
      activeInvoiceId: null,
      billingCaseId: "billing-case-1",
    });

    await expect(applyAvailableCustomerAdvancesToInvoice(db as never, "invoice-1"))
      .rejects.toMatchObject({ code: "ADVANCE_APPLICATION_CONFLICT" });
    expect(tx.advanceApplication.create).not.toHaveBeenCalled();
  });

  it("rejects an advance owned by a different BillingCase", async () => {
    const { db, tx } = prismaDb([advance({ billingCaseId: "billing-case-other" })]);

    await expect(applyAvailableCustomerAdvancesToInvoice(db as never, "invoice-1"))
      .rejects.toMatchObject({ code: "ADVANCE_EVIDENCE_MISMATCH" });
    expect(tx.advanceApplication.create).not.toHaveBeenCalled();
  });

  it("rejects an advance whose verified receipt has the wrong customer", async () => {
    const wrongOwner = advance({
      receipt: {
        ...advance().receipt,
        customerId: "customer-other",
      },
    });
    const { db, tx } = prismaDb([wrongOwner]);

    await expect(applyAvailableCustomerAdvancesToInvoice(db as never, "invoice-1"))
      .rejects.toMatchObject({ code: "ADVANCE_EVIDENCE_MISMATCH" });
    expect(tx.advanceApplication.create).not.toHaveBeenCalled();
  });

  it("rejects a prior application linked to another invoice", async () => {
    const wrongInvoice = advance({
      applications: [{
        id: "old-application",
        invoiceId: "invoice-other",
        amountIrr: BigInt(5_000),
      }],
    });
    const { db, tx } = prismaDb([wrongInvoice]);

    await expect(applyAvailableCustomerAdvancesToInvoice(db as never, "invoice-1"))
      .rejects.toMatchObject({ code: "ADVANCE_EVIDENCE_MISMATCH" });
    expect(tx.advanceApplication.create).not.toHaveBeenCalled();
  });

  it("uses one atomic D1 batch with balance and same-case predicates", async () => {
    const statements: Array<{ sql: string }> = [];
    const d1 = {
      prepare: (sql: string) => {
        statements.push({ sql });
        return { bind: (..._values: unknown[]) => ({ sql }) };
      },
      batch: vi.fn(async (items: Array<{ sql: string }>) => {
        expect(items).toHaveLength(6);
        return [
          { meta: { changes: 1 } },
          { meta: { changes: 0 } },
          { meta: { changes: 1 } },
          { meta: { changes: 0 } },
          { meta: { changes: 1 } },
          { meta: { changes: 0 } },
        ];
      }),
    };
    mocks.getD1Binding.mockResolvedValue(d1);
    mocks.getInvoiceAmountDueSnapshot.mockReset();
    mocks.getInvoiceAmountDueSnapshot
      .mockResolvedValueOnce(initialSnapshot)
      .mockResolvedValue(finalSnapshot);
    const db = {
      paymentAttempt: { findFirst: vi.fn().mockResolvedValue(null) },
      customerAdvance: { findMany: vi.fn().mockResolvedValue([advance()]) },
      advanceApplication: {
        findMany: vi.fn().mockResolvedValue([{ amountIrr: BigInt(30_000) }]),
      },
    };

    const result = await applyAvailableCustomerAdvancesToInvoice(db as never, "invoice-1");

    expect(result.status).toBe("APPLIED");
    expect(d1.batch).toHaveBeenCalledTimes(1);
    const sql = statements.map((statement) => statement.sql).join("\\n");
    expect(sql).toContain('UPDATE "BillingCase" SET "updatedAt" = ?');
    expect(sql).toContain('JOIN "BillingCase" bc');
    expect(sql).toContain('JOIN "PaymentReceipt" r');
    expect(sql).toContain('SUM(aa."amountIrr")');
    expect(sql).toContain('SUM(ar."amountIrr")');
    expect(sql).toContain('SUM(ipa."amountIrr")');
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM "PaymentAttempt" pa');
    expect(sql).toContain('pa."billingCaseId" = bc."id"');
    expect(sql).toContain('pa."status" IN (\'INITIATION_PENDING\'');
    expect(sql).toContain('ON CONFLICT("idempotencyKey") DO NOTHING');
    expect(sql).toContain('INSERT INTO "FinancialPostingTask"');
    expect(sql).toContain('CUSTOMER_ADVANCE_APPLIED');
    expect(sql).toContain('bc."invoiceId" = i."id"');
  });
});

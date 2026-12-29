// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordZarinpalVerifiedReceiptAtomically } from "@/lib/zarinpal-payment-attempt";

const mockGetD1Binding = vi.hoisted(() => vi.fn());

vi.mock("@/lib/idempotency", () => ({
  getD1Binding: mockGetD1Binding,
}));

const verifiedInput = {
  orderId: "order-1",
  authority: "authority-1",
  amountIrr: 125_000,
  providerReferenceId: "provider-ref-1",
  verificationEvidenceHash: "sha256:" + "a".repeat(64),
  verifiedAt: new Date("2026-12-27T08:00:00.000Z"),
};

function makePrismaDb(purpose: "CUSTOMER_ADVANCE" | "INVOICE_PAYMENT", invoiceId: string | null) {
  const receipt = {
    id: "receipt-1",
    paymentAttemptId: "attempt-1",
    purpose,
    provider: "ZARINPAL",
    providerReceiptId: verifiedInput.providerReferenceId,
    sourceEventKey: "zarinpal:" + verifiedInput.providerReferenceId,
    verificationEvidenceHash: verifiedInput.verificationEvidenceHash,
    amountIrr: BigInt(verifiedInput.amountIrr),
    currency: "IRR",
    customerId: "customer-1",
    billingCaseId: "billing-case-1",
    invoiceId,
    verifiedAt: verifiedInput.verifiedAt,
  };
  const attempt = {
    id: "attempt-1",
    orderId: verifiedInput.orderId,
    provider: "ZARINPAL",
    providerAuthority: verifiedInput.authority,
    payerUserId: "user-1",
    providerReferenceId: null,
    amountIrr: BigInt(verifiedInput.amountIrr),
    currency: "IRR",
    financialUnitStatus: "VERIFIED_IRR",
    status: "VERIFYING",
    verifiedAt: null,
    purpose,
    invoiceId,
    billingCaseId: "billing-case-1",
    billingCase: { customerId: "customer-1", invoiceId, customer: { userId: "user-1" } },
    receipt: null,
    callbackReceivedAt: verifiedInput.verifiedAt,
  };
  const tx = {
    billingCase: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    paymentAttempt: {
      findUnique: vi.fn().mockResolvedValue(attempt),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    paymentReceipt: {
      create: vi.fn().mockResolvedValue(receipt),
    },
    customerAdvance: {
      upsert: vi.fn().mockImplementation(async ({ create }) => ({ id: "advance-1", ...create })),
    },
    invoicePaymentApplication: {
      upsert: vi.fn().mockImplementation(async ({ create }) => ({ id: "application-1", ...create })),
    },
    financialPostingTask: {
      upsert: vi.fn().mockResolvedValue({ id: "posting-task-1" }),
    },
  };
  const db = {
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  };
  return { db, tx, receipt, attempt };
}

describe("verified Zarinpal receipt classification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetD1Binding.mockResolvedValue(null);
  });

  it("creates a customer-advance liability in the same transaction as a pre-invoice receipt", async () => {
    const { db, tx } = makePrismaDb("CUSTOMER_ADVANCE", null);

    const result = await recordZarinpalVerifiedReceiptAtomically(db as never, verifiedInput);

    expect(result).toEqual({ receiptId: "receipt-1", alreadyRecorded: false });
    expect(tx.billingCase.updateMany).toHaveBeenCalledWith({
      where: { id: "billing-case-1", customerId: "customer-1" },
      data: { updatedAt: verifiedInput.verifiedAt },
    });
    expect(tx.billingCase.updateMany.mock.invocationCallOrder[0])
      .toBeLessThan(tx.paymentAttempt.updateMany.mock.invocationCallOrder[0]);
    expect(tx.billingCase.updateMany).toHaveBeenCalledWith({
      where: { id: "billing-case-1", customerId: "customer-1" },
      data: { updatedAt: verifiedInput.verifiedAt },
    });
    expect(tx.customerAdvance.upsert).toHaveBeenCalledWith({
      where: { receiptId: "receipt-1" },
      create: {
        receiptId: "receipt-1",
        customerId: "customer-1",
        billingCaseId: "billing-case-1",
        createdAt: verifiedInput.verifiedAt,
      },
      update: {},
    });
    expect(tx.invoicePaymentApplication.upsert).not.toHaveBeenCalled();
    expect(tx.financialPostingTask.upsert).toHaveBeenCalledWith({
      where: { sourceEventKey: "mekanix:verified-receipt:receipt-1:v1" },
      create: expect.objectContaining({
        sourceType: "PaymentReceipt",
        sourceId: "receipt-1",
        eventType: "ZARINPAL_CUSTOMER_ADVANCE_RECEIPT",
        billingCaseId: "billing-case-1",
        invoiceId: null,
        amountIrr: BigInt(125_000),
        state: "PENDING",
      }),
      update: { updatedAt: verifiedInput.verifiedAt },
    });
  });

  it("applies an invoice-payment receipt to its exact invoice in the same transaction", async () => {
    const { db, tx } = makePrismaDb("INVOICE_PAYMENT", "invoice-1");

    const result = await recordZarinpalVerifiedReceiptAtomically(db as never, verifiedInput);

    expect(result).toEqual({ receiptId: "receipt-1", alreadyRecorded: false });
    expect(tx.invoicePaymentApplication.upsert).toHaveBeenCalledWith({
      where: { idempotencyKey: "zarinpal:provider-ref-1:invoice-payment:v1" },
      create: {
        receiptId: "receipt-1",
        invoiceId: "invoice-1",
        amountIrr: BigInt(125_000),
        idempotencyKey: "zarinpal:provider-ref-1:invoice-payment:v1",
        createdAt: verifiedInput.verifiedAt,
      },
      update: {},
    });
    expect(tx.customerAdvance.upsert).not.toHaveBeenCalled();
    expect(tx.financialPostingTask.upsert).toHaveBeenCalledWith({
      where: { sourceEventKey: "mekanix:verified-receipt:receipt-1:v1" },
      create: expect.objectContaining({
        sourceType: "PaymentReceipt",
        sourceId: "receipt-1",
        eventType: "ZARINPAL_INVOICE_RECEIPT",
        billingCaseId: "billing-case-1",
        invoiceId: "invoice-1",
        amountIrr: BigInt(125_000),
        state: "PENDING",
      }),
      update: { updatedAt: verifiedInput.verifiedAt },
    });
  });

  it("rejects a customer-advance attempt that was incorrectly linked to an invoice", async () => {
    const { db, tx } = makePrismaDb("CUSTOMER_ADVANCE", "invoice-1");

    await expect(recordZarinpalVerifiedReceiptAtomically(db as never, verifiedInput))
      .rejects.toThrow("A customer advance receipt must remain pre-invoice");
    expect(tx.customerAdvance.upsert).not.toHaveBeenCalled();
    expect(tx.invoicePaymentApplication.upsert).not.toHaveBeenCalled();
  });

  it("rejects a callback attempt whose payer is not the BillingCase customer", async () => {
    const { db, tx, attempt } = makePrismaDb("CUSTOMER_ADVANCE", null);
    attempt.payerUserId = "other-user";

    await expect(recordZarinpalVerifiedReceiptAtomically(db as never, verifiedInput))
      .rejects.toThrow("Persisted payment attempt does not match verified Zarinpal response");
    expect(tx.paymentReceipt.create).not.toHaveBeenCalled();
    expect(tx.financialPostingTask.upsert).not.toHaveBeenCalled();
  });

  it("rejects an invoice-payment attempt whose BillingCase points to a different invoice", async () => {
    const { db, tx, attempt } = makePrismaDb("INVOICE_PAYMENT", "invoice-1");
    attempt.billingCase.invoiceId = "invoice-2";

    await expect(recordZarinpalVerifiedReceiptAtomically(db as never, verifiedInput))
      .rejects.toThrow("An invoice-payment receipt must reference the invoice in its BillingCase");
    expect(tx.invoicePaymentApplication.upsert).not.toHaveBeenCalled();
    expect(tx.financialPostingTask.upsert).not.toHaveBeenCalled();
  });

  it("rejects an invoice-payment attempt without its invoice identity", async () => {
    const { db, tx } = makePrismaDb("INVOICE_PAYMENT", null);

    await expect(recordZarinpalVerifiedReceiptAtomically(db as never, verifiedInput))
      .rejects.toThrow("An invoice-payment receipt must reference the invoice");
    expect(tx.invoicePaymentApplication.upsert).not.toHaveBeenCalled();
    expect(tx.customerAdvance.upsert).not.toHaveBeenCalled();
  });

  it("fails closed when the BillingCase fence cannot be acquired", async () => {
    const { db, tx } = makePrismaDb("INVOICE_PAYMENT", "invoice-1");
    tx.billingCase.updateMany.mockResolvedValue({ count: 0 });

    await expect(recordZarinpalVerifiedReceiptAtomically(db as never, verifiedInput))
      .rejects.toThrow("Unable to acquire the BillingCase financial fence");
    expect(tx.paymentAttempt.updateMany).not.toHaveBeenCalled();
    expect(tx.paymentReceipt.create).not.toHaveBeenCalled();
    expect(tx.financialPostingTask.upsert).not.toHaveBeenCalled();
  });

  it("replays an existing verified receipt under the same BillingCase fence", async () => {
    const { db, tx, receipt, attempt } = makePrismaDb("INVOICE_PAYMENT", "invoice-1");
    tx.paymentAttempt.findUnique.mockResolvedValue({
      ...attempt,
      status: "VERIFIED",
      providerReferenceId: verifiedInput.providerReferenceId,
      verificationEvidenceHash: verifiedInput.verificationEvidenceHash,
      verifiedAt: verifiedInput.verifiedAt,
      receipt,
    });

    const result = await recordZarinpalVerifiedReceiptAtomically(db as never, verifiedInput);

    expect(result).toEqual({ receiptId: "receipt-1", alreadyRecorded: true });
    expect(tx.billingCase.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.paymentAttempt.updateMany).not.toHaveBeenCalled();
    expect(tx.paymentReceipt.create).not.toHaveBeenCalled();
    expect(tx.financialPostingTask.upsert).toHaveBeenCalledWith({
      where: { sourceEventKey: "mekanix:verified-receipt:receipt-1:v1" },
      create: expect.objectContaining({
        sourceType: "PaymentReceipt",
        sourceId: "receipt-1",
        eventType: "ZARINPAL_INVOICE_RECEIPT",
        billingCaseId: "billing-case-1",
        invoiceId: "invoice-1",
        amountIrr: BigInt(125_000),
        state: "PENDING",
      }),
      update: { updatedAt: verifiedInput.verifiedAt },
    });
  });

  it("uses the D1 atomic batch for both classification paths and their assertion", async () => {
    const statements: Array<{ sql: string }> = [];
    const d1 = {
      prepare: (sql: string) => {
        statements.push({ sql });
        return {
          bind: (..._values: unknown[]) => ({
            first: async <T>() => ({ id: "receipt-1" }) as T,
          }),
        };
      },
      batch: vi.fn(async (items: Array<{ sql: string }>) => {
        expect(items).toHaveLength(10);
        return [
          { meta: { changes: 1 } },
          { meta: { changes: 0 } },
          { meta: { changes: 1 } },
          { meta: { changes: 1 } },
          { meta: { changes: 0 } },
          { meta: { changes: 1 } },
          { meta: { changes: 0 } },
          { meta: { changes: 0 } },
          { meta: { changes: 1 } },
          { meta: { changes: 0 } },
        ];
      }),
    };
    mockGetD1Binding.mockResolvedValue(d1);

    const result = await recordZarinpalVerifiedReceiptAtomically({} as never, verifiedInput);

    expect(result).toEqual({ receiptId: "receipt-1", alreadyRecorded: false });
    const sql = statements.map((statement) => statement.sql).join("\\n");
    expect(sql).toContain('UPDATE "BillingCase" SET "updatedAt"');
    expect(sql).toContain('SELECT CASE WHEN changes() = 1');
    expect(sql).toContain('UPDATE "BillingCase" SET "updatedAt"');
    expect(sql).toContain('SELECT CASE WHEN changes() = 1');
    expect(sql).toContain('INSERT INTO "CustomerAdvance"');
    expect(sql).toContain('INSERT INTO "InvoicePaymentApplication"');
    expect(sql).toContain('FROM "CustomerAdvance" ca');
    expect(sql).toContain('FROM "InvoicePaymentApplication" ipa');
    expect(sql).toContain('INSERT INTO "FinancialPostingTask"');
    expect(sql).toContain('ZARINPAL_INVOICE_RECEIPT');
    expect(sql).toContain('ZARINPAL_CUSTOMER_ADVANCE_RECEIPT');
  });
});

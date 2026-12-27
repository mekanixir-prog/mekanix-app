// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reserveZarinpalInvoicePaymentAttempt } from "@/lib/finance/payment-attempt-reservation";

const mocks = vi.hoisted(() => ({
  getD1Binding: vi.fn(),
  requestFingerprint: vi.fn(),
  getInvoiceAmountDueSnapshot: vi.fn(),
  inspectLegacyPrepayEvidence: vi.fn(),
}));

vi.mock("@/lib/idempotency", () => ({
  getD1Binding: mocks.getD1Binding,
  requestFingerprint: mocks.requestFingerprint,
}));

vi.mock("@/lib/finance/invoice-amount-due", () => ({
  getInvoiceAmountDueSnapshot: mocks.getInvoiceAmountDueSnapshot,
}));

vi.mock("@/lib/prepay-reconciliation", () => ({
  inspectLegacyPrepayEvidence: mocks.inspectLegacyPrepayEvidence,
}));

const input = {
  invoiceId: "invoice-1",
  payerUserId: "user-1",
  customerId: "customer-1",
  idempotencyKey: "idem-1",
  expiresAt: new Date("2026-12-27T10:00:00.000Z"),
};

const invoiceIdentity = {
  id: "invoice-1",
  status: "SENT",
  currency: "IRR",
  financialUnitStatus: "VERIFIED_IRR",
  billingCase: {
    id: "billing-case-1",
    customerId: "customer-1",
    invoiceId: "invoice-1",
  },
  job: { id: "job-1", prepayPaid: false },
};

const snapshot = {
  invoiceId: "invoice-1",
  billingCaseId: "billing-case-1",
  customerId: "customer-1",
  grossAmountIrr: 100_000,
  verifiedInvoicePaymentsAppliedIrr: 25_000,
  advanceApplicationsAppliedIrr: 0,
  amountDueIrr: 75_000,
  unappliedAdvanceIrr: 0,
};

function attempt(overrides: Record<string, unknown> = {}) {
  return {
    id: "attempt-1",
    orderId: "order-1",
    idempotencyKey: "idem-1",
    requestFingerprint: "sha256:" + "b".repeat(64),
    payerUserId: "user-1",
    invoiceId: "invoice-1",
    billingCaseId: "billing-case-1",
    billingCase: { customerId: "customer-1" },
    amountIrr: BigInt(75_000),
    status: "INITIATION_PENDING",
    providerAuthority: null,
    expiresAt: input.expiresAt,
    ...overrides,
  };
}

function prismaDb(options: {
  existing?: any;
  active?: any;
  lockCount?: number;
  create?: any;
} = {}) {
  const tx = {
    invoice: {
      findUnique: vi.fn().mockResolvedValue(invoiceIdentity),
    },
    billingCase: {
      updateMany: vi.fn().mockResolvedValue({ count: options.lockCount ?? 1 }),
    },
    paymentAttempt: {
      findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
        if (where.idempotencyKey) return options.existing ?? null;
        return null;
      }),
      findFirst: vi.fn().mockResolvedValue(options.active ?? null),
      create: vi.fn().mockResolvedValue(options.create ?? attempt()),
    },
  };
  const db = {
    invoice: { findUnique: vi.fn().mockResolvedValue(invoiceIdentity) },
    paymentAttempt: {
      findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
        if (where.idempotencyKey) return options.existing ?? null;
        return null;
      }),
      findFirst: vi.fn().mockResolvedValue(options.active ?? null),
    },
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  };
  return { db, tx };
}

describe("reserveZarinpalInvoicePaymentAttempt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getD1Binding.mockResolvedValue(null);
    mocks.requestFingerprint.mockResolvedValue("sha256:" + "b".repeat(64));
    mocks.getInvoiceAmountDueSnapshot.mockResolvedValue(snapshot);
    mocks.inspectLegacyPrepayEvidence.mockResolvedValue({ required: false });
  });

  it("locks the BillingCase, rechecks amount due and reserves only the remaining IRR amount", async () => {
    const { db, tx } = prismaDb();

    const result = await reserveZarinpalInvoicePaymentAttempt(db as never, input);

    expect(result).toMatchObject({
      status: "RESERVED",
      amountIrr: 75_000,
      attempt: { invoiceId: "invoice-1", billingCaseId: "billing-case-1" },
    });
    expect(tx.billingCase.updateMany).toHaveBeenCalledWith({
      where: { id: "billing-case-1" },
      data: { updatedAt: expect.any(Date) },
    });
    expect(tx.paymentAttempt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        idempotencyKey: "idem-1",
        amountIrr: BigInt(75_000),
        currency: "IRR",
        activeInvoiceId: "invoice-1",
      }),
    });
    expect(mocks.getInvoiceAmountDueSnapshot).toHaveBeenCalledTimes(1);
  });

  it("reuses the same idempotency key for the same payer and invoice", async () => {
    const existing = attempt({ status: "REDIRECT_READY", providerAuthority: "A0001" });
    const { db, tx } = prismaDb({ existing });

    const result = await reserveZarinpalInvoicePaymentAttempt(db as never, input);

    expect(result.status).toBe("REUSED");
    expect(result.attempt.providerAuthority).toBe("A0001");
    expect(tx.paymentAttempt.create).not.toHaveBeenCalled();
    expect(tx.billingCase.updateMany).not.toHaveBeenCalled();
  });

  it("rejects an idempotency key belonging to another invoice or payer", async () => {
    const { db, tx } = prismaDb({ existing: attempt({ payerUserId: "user-other" }) });

    await expect(reserveZarinpalInvoicePaymentAttempt(db as never, input))
      .rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    expect(tx.paymentAttempt.create).not.toHaveBeenCalled();
  });

  it("blocks legacy prepayment markers and wallet evidence before reservation", async () => {
    mocks.inspectLegacyPrepayEvidence.mockResolvedValue({
      required: true,
      reason: "ORPHAN_LEGACY_PREPAY_RECORDS",
    });
    const { db, tx } = prismaDb();

    await expect(reserveZarinpalInvoicePaymentAttempt(db as never, input))
      .rejects.toMatchObject({ code: "LEGACY_PREPAY_RECONCILIATION_REQUIRED" });
    expect(tx.paymentAttempt.create).not.toHaveBeenCalled();
  });

  it("blocks an unapplied customer advance before reserving a gateway amount", async () => {
    mocks.getInvoiceAmountDueSnapshot.mockResolvedValue({
      ...snapshot,
      unappliedAdvanceIrr: 30_000,
    });
    const { db, tx } = prismaDb();

    await expect(reserveZarinpalInvoicePaymentAttempt(db as never, input))
      .rejects.toMatchObject({ code: "CUSTOMER_ADVANCE_APPLICATION_REQUIRED" });
    expect(tx.paymentAttempt.create).not.toHaveBeenCalled();
  });

  it("blocks an invoice already covered by verified applications", async () => {
    mocks.getInvoiceAmountDueSnapshot.mockResolvedValue({
      ...snapshot,
      amountDueIrr: 0,
    });
    const { db, tx } = prismaDb();

    await expect(reserveZarinpalInvoicePaymentAttempt(db as never, input))
      .rejects.toMatchObject({ code: "INVOICE_BALANCE_ALREADY_COVERED" });
    expect(tx.paymentAttempt.create).not.toHaveBeenCalled();
  });

  it("blocks a different active payment attempt", async () => {
    const { db, tx } = prismaDb({ active: { orderId: "other-order", status: "REDIRECT_READY" } });

    await expect(reserveZarinpalInvoicePaymentAttempt(db as never, input))
      .rejects.toMatchObject({ code: "ACTIVE_PAYMENT_ATTEMPT_EXISTS" });
    expect(tx.paymentAttempt.create).not.toHaveBeenCalled();
  });

  it("blocks invoice payment while a pre-invoice customer-advance attempt is active in the same BillingCase", async () => {
    const { db, tx } = prismaDb({
      active: {
        orderId: "advance-order",
        status: "VERIFYING",
        purpose: "CUSTOMER_ADVANCE",
        invoiceId: null,
        activeInvoiceId: null,
        billingCaseId: "billing-case-1",
      },
    });

    await expect(reserveZarinpalInvoicePaymentAttempt(db as never, input))
      .rejects.toMatchObject({ code: "ACTIVE_PAYMENT_ATTEMPT_EXISTS" });
    expect(tx.paymentAttempt.create).not.toHaveBeenCalled();
  });

  it("fails closed if the BillingCase serialization fence cannot be acquired", async () => {
    const { db, tx } = prismaDb({ lockCount: 0 });

    await expect(reserveZarinpalInvoicePaymentAttempt(db as never, input))
      .rejects.toMatchObject({ code: "BILLING_CASE_MISMATCH" });
    expect(tx.paymentAttempt.create).not.toHaveBeenCalled();
  });

  it("uses a D1 atomic batch with the shared BillingCase fence and live balance predicates", async () => {
    const statements: Array<{ sql: string }> = [];
    const persisted = attempt();
    const d1 = {
      prepare: (sql: string) => {
        statements.push({ sql });
        return { bind: (..._values: unknown[]) => ({ sql }) };
      },
      batch: vi.fn(async (items: Array<{ sql: string }>) => {
        expect(items).toHaveLength(4);
        return [
          { meta: { changes: 1 } },
          { meta: { changes: 0 } },
          { meta: { changes: 1 } },
          { meta: { changes: 0 } },
        ];
      }),
    };
    mocks.getD1Binding.mockResolvedValue(d1);
    const db = {
      invoice: { findUnique: vi.fn().mockResolvedValue(invoiceIdentity) },
      paymentAttempt: {
        findUnique: vi.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(persisted),
        findFirst: vi.fn().mockResolvedValue(null),
      },
    };

    const result = await reserveZarinpalInvoicePaymentAttempt(db as never, input);

    expect(result.status).toBe("RESERVED");
    expect(result.amountIrr).toBe(75_000);
    expect(d1.batch).toHaveBeenCalledTimes(1);
    const sql = statements.map((statement) => statement.sql).join("\\n");
    expect(sql).toContain('UPDATE "BillingCase" SET "updatedAt" = ?');
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM "PaymentAttempt" pa');
    expect(sql).toContain('pa."billingCaseId" = bc."id"');
    expect(sql).toContain('pa."status" IN (\'INITIATION_PENDING\'');
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM "CustomerAdvance" ca');
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM "WalletTransaction" wt');
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM "WalletLedger" wl');
    expect(sql).toContain('SUM(ipa."amountIrr")');
    expect(sql).toContain('SUM(aa."amountIrr")');
    expect(sql).toContain('ON CONFLICT("idempotencyKey") DO NOTHING');
  });

  it("rejects D1 reservation when the database-side balance predicate no longer matches", async () => {
    const d1 = {
      prepare: (sql: string) => ({ bind: (..._values: unknown[]) => ({ sql }) }),
      batch: vi.fn(async () => { throw new Error("malformed JSON"); }),
    };
    mocks.getD1Binding.mockResolvedValue(d1);
    const db = {
      invoice: { findUnique: vi.fn().mockResolvedValue(invoiceIdentity) },
      paymentAttempt: {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
      },
    };

    await expect(reserveZarinpalInvoicePaymentAttempt(db as never, input))
      .rejects.toMatchObject({ code: "INVOICE_BALANCE_CHANGED" });
  });
});

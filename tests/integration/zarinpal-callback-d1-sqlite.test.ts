// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordZarinpalVerifiedReceiptAtomically } from "@/lib/zarinpal-payment-attempt";

const mockGetD1Binding = vi.hoisted(() => vi.fn());
vi.mock("@/lib/idempotency", () => ({
  getD1Binding: mockGetD1Binding,
}));

type BoundStatement = { sql: string; values: unknown[] };

function makeD1Database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE "Customer" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL UNIQUE
    );
    CREATE TABLE "BillingCase" (
      "id" TEXT PRIMARY KEY,
      "customerId" TEXT NOT NULL,
      "invoiceId" TEXT,
      "updatedAt" TEXT NOT NULL
    );
    CREATE TABLE "PaymentAttempt" (
      "id" TEXT PRIMARY KEY,
      "orderId" TEXT NOT NULL UNIQUE,
      "provider" TEXT NOT NULL,
      "providerAuthority" TEXT NOT NULL,
      "providerReferenceId" TEXT,
      "amountIrr" INTEGER NOT NULL,
      "currency" TEXT NOT NULL,
      "financialUnitStatus" TEXT NOT NULL,
      "status" TEXT NOT NULL,
      "verificationEvidenceHash" TEXT,
      "verifiedAt" TEXT,
      "callbackReceivedAt" TEXT,
      "updatedAt" TEXT NOT NULL,
      "billingCaseId" TEXT NOT NULL,
      "invoiceId" TEXT,
      "purpose" TEXT NOT NULL,
      "activeInvoiceId" TEXT UNIQUE,
      "payerUserId" TEXT NOT NULL
    );
    CREATE TABLE "PaymentReceipt" (
      "id" TEXT PRIMARY KEY,
      "customerId" TEXT NOT NULL,
      "billingCaseId" TEXT NOT NULL,
      "invoiceId" TEXT,
      "gatewayLogId" TEXT,
      "paymentAttemptId" TEXT NOT NULL UNIQUE,
      "purpose" TEXT NOT NULL,
      "provider" TEXT NOT NULL,
      "providerReceiptId" TEXT NOT NULL,
      "sourceEventKey" TEXT NOT NULL,
      "amountIrr" INTEGER NOT NULL,
      "currency" TEXT NOT NULL,
      "verificationEvidenceHash" TEXT NOT NULL,
      "verifiedAt" TEXT NOT NULL,
      "createdAt" TEXT NOT NULL
    );
    CREATE TABLE "CustomerAdvance" (
      "id" TEXT PRIMARY KEY,
      "receiptId" TEXT NOT NULL UNIQUE,
      "customerId" TEXT NOT NULL,
      "billingCaseId" TEXT NOT NULL,
      "createdAt" TEXT NOT NULL
    );
    CREATE TABLE "InvoicePaymentApplication" (
      "id" TEXT PRIMARY KEY,
      "receiptId" TEXT NOT NULL,
      "invoiceId" TEXT NOT NULL,
      "amountIrr" INTEGER NOT NULL,
      "idempotencyKey" TEXT NOT NULL UNIQUE,
      "createdAt" TEXT NOT NULL
    );
    CREATE TABLE "FinancialPostingTask" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "sourceEventKey" TEXT NOT NULL UNIQUE,
      "sourceType" TEXT NOT NULL,
      "sourceId" TEXT NOT NULL,
      "eventType" TEXT NOT NULL,
      "billingCaseId" TEXT NOT NULL,
      "invoiceId" TEXT,
      "amountIrr" INTEGER NOT NULL,
      "state" TEXT NOT NULL DEFAULT 'PENDING',
      "attemptCount" INTEGER NOT NULL DEFAULT 0,
      "nextAttemptAt" TEXT NOT NULL,
      "leaseToken" TEXT,
      "leaseUntil" TEXT,
      "postedJournalId" TEXT,
      "lastError" TEXT,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL,
      UNIQUE ("sourceType", "sourceId", "eventType")
    );
  `);

  const d1 = {
    prepare(sql: string) {
      return {
        sql,
        values: [] as unknown[],
        bind(...values: unknown[]) {
          return {
            sql,
            values,
            first: async <T>() => sqlite.prepare(sql).get(...(values as never[])) as T | undefined,
          };
        },
      };
    },
    async batch(statements: BoundStatement[]) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(({ sql, values }) => {
          const statement = sqlite.prepare(sql);
          if (/^\s*SELECT/i.test(sql)) {
            statement.get(...(values as never[]));
            return { meta: { changes: 0 } };
          }
          const result = statement.run(...(values as never[]));
          return { meta: { changes: Number(result.changes) } };
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };

  return { sqlite, d1 };
}

const input = {
  orderId: "order-verified-1",
  authority: "authority-verified-1",
  amountIrr: 125_000,
  providerReferenceId: "provider-ref-verified-1",
  verificationEvidenceHash: "sha256:" + "d".repeat(64),
  verifiedAt: new Date("2026-12-27T09:00:00.000Z"),
};

function seedAttempt(
  sqlite: DatabaseSync,
  purpose: "INVOICE_PAYMENT" | "CUSTOMER_ADVANCE" = "INVOICE_PAYMENT",
  payerUserId = "user-1",
) {
  sqlite.prepare('INSERT INTO "Customer" VALUES (?,?)').run("customer-1", "user-1");
  sqlite.prepare('INSERT INTO "BillingCase" VALUES (?,?,?,?)').run(
    "billing-case-1", "customer-1", purpose === "INVOICE_PAYMENT" ? "invoice-1" : null,
    "2026-12-27T08:00:00.000Z",
  );
  sqlite.prepare(
    'INSERT INTO "PaymentAttempt" VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
  ).run(
    "attempt-1", input.orderId, "ZARINPAL", input.authority, null,
    input.amountIrr, "IRR", "VERIFIED_IRR", "VERIFYING", null, null, null,
    "2026-12-27T08:30:00.000Z", "billing-case-1",
    purpose === "INVOICE_PAYMENT" ? "invoice-1" : null,
    purpose, purpose === "INVOICE_PAYMENT" ? "invoice-1" : null, payerUserId,
  );
}

describe("D1 verified callback and BillingCase serialization", () => {
  let sqlite: DatabaseSync | null = null;

  afterEach(() => {
    sqlite?.close();
    sqlite = null;
    vi.clearAllMocks();
  });

  it("locks BillingCase and records invoice receipt plus exact invoice application atomically", async () => {
    const created = makeD1Database();
    sqlite = created.sqlite;
    seedAttempt(sqlite);
    mockGetD1Binding.mockResolvedValue(created.d1);

    const result = await recordZarinpalVerifiedReceiptAtomically({} as never, input);

    expect(result).toMatchObject({ receiptId: expect.any(String), alreadyRecorded: false });
    expect(sqlite.prepare('SELECT "updatedAt" FROM "BillingCase" WHERE "id" = ?').get("billing-case-1"))
      .toEqual({ updatedAt: input.verifiedAt.toISOString() });
    expect(sqlite.prepare('SELECT "status","activeInvoiceId","providerReferenceId" FROM "PaymentAttempt" WHERE "id" = ?').get("attempt-1"))
      .toEqual({ status: "VERIFIED", activeInvoiceId: null, providerReferenceId: input.providerReferenceId });
    expect(sqlite.prepare('SELECT "invoiceId","amountIrr","purpose" FROM "PaymentReceipt" WHERE "paymentAttemptId" = ?').get("attempt-1"))
      .toEqual({ invoiceId: "invoice-1", amountIrr: 125_000, purpose: "INVOICE_PAYMENT" });
    expect(sqlite.prepare('SELECT "invoiceId","amountIrr" FROM "InvoicePaymentApplication"').get())
      .toEqual({ invoiceId: "invoice-1", amountIrr: 125_000 });
  });

  it("rejects a verified callback when the attempt payer differs from the BillingCase customer", async () => {
    const created = makeD1Database();
    sqlite = created.sqlite;
    seedAttempt(sqlite, "INVOICE_PAYMENT", "other-user");
    mockGetD1Binding.mockResolvedValue(created.d1);

    await expect(recordZarinpalVerifiedReceiptAtomically({} as never, input))
      .rejects.toThrow();
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "PaymentReceipt"').get()).toEqual({ count: 0 });
    expect(sqlite.prepare('SELECT "status" FROM "PaymentAttempt" WHERE "id" = ?').get("attempt-1"))
      .toEqual({ status: "VERIFYING" });
  });

  it("classifies a pre-invoice advance receipt without linking it to an invoice", async () => {
    const created = makeD1Database();
    sqlite = created.sqlite;
    seedAttempt(sqlite, "CUSTOMER_ADVANCE");
    sqlite.prepare('UPDATE "BillingCase" SET "invoiceId" = ? WHERE "id" = ?').run("invoice-1", "billing-case-1");
    mockGetD1Binding.mockResolvedValue(created.d1);

    const result = await recordZarinpalVerifiedReceiptAtomically({} as never, input);

    expect(result.alreadyRecorded).toBe(false);
    expect(sqlite.prepare('SELECT "invoiceId","purpose" FROM "PaymentReceipt" WHERE "paymentAttemptId" = ?').get("attempt-1"))
      .toEqual({ invoiceId: null, purpose: "CUSTOMER_ADVANCE" });
    expect(sqlite.prepare('SELECT "receiptId","customerId","billingCaseId" FROM "CustomerAdvance"').get())
      .toEqual({ receiptId: result.receiptId, customerId: "customer-1", billingCaseId: "billing-case-1" });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "InvoicePaymentApplication"').get())
      .toEqual({ count: 0 });
  });

  it("replays the same callback idempotently while still taking the BillingCase fence", async () => {
    const created = makeD1Database();
    sqlite = created.sqlite;
    seedAttempt(sqlite);
    mockGetD1Binding.mockResolvedValue(created.d1);

    const first = await recordZarinpalVerifiedReceiptAtomically({} as never, input);
    const second = await recordZarinpalVerifiedReceiptAtomically({} as never, input);

    expect(second).toEqual({ receiptId: first.receiptId, alreadyRecorded: true });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "PaymentReceipt"').get()).toEqual({ count: 1 });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "InvoicePaymentApplication"').get()).toEqual({ count: 1 });
  });

  it("rolls back attempt state and receipt when the BillingCase lock cannot be acquired", async () => {
    const created = makeD1Database();
    sqlite = created.sqlite;
    seedAttempt(sqlite);
    sqlite.prepare('DELETE FROM "BillingCase" WHERE "id" = ?').run("billing-case-1");
    mockGetD1Binding.mockResolvedValue(created.d1);

    await expect(recordZarinpalVerifiedReceiptAtomically({} as never, input)).rejects.toThrow();
    expect(sqlite.prepare('SELECT "status" FROM "PaymentAttempt" WHERE "id" = ?').get("attempt-1"))
      .toEqual({ status: "VERIFYING" });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "PaymentReceipt"').get()).toEqual({ count: 0 });
  });
});

// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getD1Binding: vi.fn(),
  requestFingerprint: vi.fn(),
}));

vi.mock("@/lib/idempotency", () => ({
  getD1Binding: mocks.getD1Binding,
  requestFingerprint: mocks.requestFingerprint,
}));

vi.mock("@/lib/prepay-reconciliation", () => ({
  inspectLegacyPrepayEvidence: vi.fn(async () => ({ required: false })),
}));

vi.mock("@/lib/finance/invoice-amount-due", () => ({
  getInvoiceAmountDueSnapshot: vi.fn(async (_db: unknown, invoiceId: string) => {
    const sqlite = activeDatabase;
    const invoice = sqlite.prepare('SELECT "id","total" FROM "Invoice" WHERE "id" = ?').get(invoiceId) as any;
    if (!invoice) throw new Error("invoice missing");
    const billingCase = sqlite.prepare('SELECT "id","customerId" FROM "BillingCase" WHERE "invoiceId" = ?').get(invoiceId) as any;
    const payments = sqlite.prepare('SELECT COALESCE(SUM("amountIrr"),0) AS total FROM "InvoicePaymentApplication" WHERE "invoiceId" = ?').get(invoiceId) as any;
    const advancesApplied = sqlite.prepare('SELECT COALESCE(SUM("amountIrr"),0) AS total FROM "AdvanceApplication" WHERE "invoiceId" = ?').get(invoiceId) as any;
    const advances = sqlite.prepare(
      'SELECT ca."id", r."amountIrr", ' +
      'COALESCE((SELECT SUM(aa."amountIrr") FROM "AdvanceApplication" aa WHERE aa."advanceId" = ca."id"),0) AS applied, ' +
      'COALESCE((SELECT SUM(ar."amountIrr") FROM "AdvanceRefund" ar WHERE ar."advanceId" = ca."id"),0) AS refunded ' +
      'FROM "CustomerAdvance" ca JOIN "PaymentReceipt" r ON r."id" = ca."receiptId" WHERE ca."billingCaseId" = ?'
    ).all(billingCase.id) as any[];
    const grossAmountIrr = Number(invoice.total);
    const verifiedInvoicePaymentsAppliedIrr = Number(payments.total);
    const advanceApplicationsAppliedIrr = Number(advancesApplied.total);
    const unappliedAdvanceIrr = advances.reduce((sum, row) => sum + Number(row.amountIrr) - Number(row.applied) - Number(row.refunded), 0);
    return {
      invoiceId,
      billingCaseId: billingCase.id,
      customerId: billingCase.customerId,
      grossAmountIrr,
      verifiedInvoicePaymentsAppliedIrr,
      advanceApplicationsAppliedIrr,
      amountDueIrr: grossAmountIrr - verifiedInvoicePaymentsAppliedIrr - advanceApplicationsAppliedIrr,
      unappliedAdvanceIrr,
    };
  }),
}));

import { applyAvailableCustomerAdvancesToInvoice } from "@/lib/finance/advance-application-service";
import { reserveZarinpalInvoicePaymentAttempt } from "@/lib/finance/payment-attempt-reservation";

type BoundStatement = { sql: string; values: unknown[] };

let activeDatabase: DatabaseSync;

function makeDatabase(options: { beforeBatch?: () => void } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  activeDatabase = sqlite;
  sqlite.exec(`
    CREATE TABLE "BillingCase" (
      "id" TEXT PRIMARY KEY,
      "customerId" TEXT NOT NULL,
      "invoiceId" TEXT NOT NULL UNIQUE,
      "updatedAt" TEXT NOT NULL
    );
    CREATE TABLE "Job" (
      "id" TEXT PRIMARY KEY,
      "prepayPaid" INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE "WalletTransaction" (
      "id" TEXT PRIMARY KEY,
      "idempotencyKey" TEXT NOT NULL UNIQUE
    );
    CREATE TABLE "WalletLedger" (
      "id" TEXT PRIMARY KEY,
      "idempotencyKey" TEXT NOT NULL UNIQUE
    );
    CREATE TABLE "Invoice" (
      "id" TEXT PRIMARY KEY,
      "jobId" TEXT NOT NULL,
      "total" NUMERIC NOT NULL,
      "currency" TEXT NOT NULL,
      "financialUnitStatus" TEXT NOT NULL,
      "status" TEXT NOT NULL
    );
    CREATE TABLE "PaymentReceipt" (
      "id" TEXT PRIMARY KEY,
      "purpose" TEXT NOT NULL,
      "invoiceId" TEXT,
      "billingCaseId" TEXT NOT NULL,
      "customerId" TEXT NOT NULL,
      "provider" TEXT NOT NULL,
      "providerReceiptId" TEXT NOT NULL,
      "amountIrr" INTEGER NOT NULL,
      "currency" TEXT NOT NULL,
      "verificationEvidenceHash" TEXT NOT NULL,
      "verifiedAt" TEXT NOT NULL
    );
    CREATE TABLE "CustomerAdvance" (
      "id" TEXT PRIMARY KEY,
      "receiptId" TEXT NOT NULL UNIQUE,
      "billingCaseId" TEXT NOT NULL,
      "customerId" TEXT NOT NULL,
      "createdAt" TEXT NOT NULL
    );
    CREATE TABLE "AdvanceApplication" (
      "id" TEXT PRIMARY KEY,
      "advanceId" TEXT NOT NULL,
      "invoiceId" TEXT NOT NULL,
      "amountIrr" INTEGER NOT NULL,
      "idempotencyKey" TEXT NOT NULL UNIQUE,
      "createdAt" TEXT NOT NULL
    );
    CREATE TABLE "AdvanceRefund" (
      "id" TEXT PRIMARY KEY,
      "advanceId" TEXT NOT NULL,
      "amountIrr" INTEGER NOT NULL,
      "confirmedAt" TEXT NOT NULL,
      "confirmationEvidenceHash" TEXT NOT NULL
    );
    CREATE TABLE "InvoicePaymentApplication" (
      "id" TEXT PRIMARY KEY,
      "receiptId" TEXT NOT NULL,
      "invoiceId" TEXT NOT NULL,
      "amountIrr" INTEGER NOT NULL,
      "idempotencyKey" TEXT NOT NULL UNIQUE,
      "createdAt" TEXT NOT NULL
    );
    CREATE TABLE "PaymentAttempt" (
      "id" TEXT PRIMARY KEY,
      "orderId" TEXT NOT NULL UNIQUE,
      "idempotencyKey" TEXT NOT NULL UNIQUE,
      "requestFingerprint" TEXT NOT NULL,
      "payerUserId" TEXT NOT NULL,
      "billingCaseId" TEXT NOT NULL,
      "invoiceId" TEXT,
      "activeInvoiceId" TEXT UNIQUE,
      "purpose" TEXT NOT NULL,
      "provider" TEXT NOT NULL,
      "status" TEXT NOT NULL,
      "amountIrr" INTEGER NOT NULL,
      "currency" TEXT NOT NULL,
      "financialUnitStatus" TEXT NOT NULL,
      "expiresAt" TEXT NOT NULL,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL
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
  sqlite.prepare('INSERT INTO "BillingCase" VALUES (?,?,?,?)').run(
    "billing-case-1", "customer-1", "invoice-1", "2026-12-27T08:00:00.000Z",
  );
  sqlite.prepare('INSERT INTO "Job" VALUES (?,?)').run("job-1", 0);
  sqlite.prepare('INSERT INTO "Invoice" VALUES (?,?,?,?,?,?)').run(
    "invoice-1", "job-1", 100_000, "IRR", "VERIFIED_IRR", "SENT",
  );

  const d1 = {
    prepare(sql: string) {
      return {
        sql,
        values: [] as unknown[],
        bind(...values: unknown[]) {
          return { sql, values };
        },
      };
    },
    async batch(statements: BoundStatement[]) {
      options.beforeBatch?.();
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(({ sql, values }) => {
          const statement = sqlite.prepare(sql);
          if (/^\s*SELECT/i.test(sql)) {
            statement.get(...(values as never[]));
            return { meta: { changes: 0 } };
          }
          const normalized = values.map((value) =>
            typeof value === "boolean" ? Number(value) : value ?? null
          );
          const result = statement.run(...(normalized as never[]));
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

  function attemptRow(row: any) {
    if (!row) return null;
    return {
      ...row,
      amountIrr: BigInt(row.amountIrr),
      expiresAt: new Date(row.expiresAt),
      billingCase: { customerId: row.customerId },
    };
  }

  const db = {
    invoice: {
      findUnique: vi.fn(async ({ where }: any) => {
        const row = sqlite.prepare(
          'SELECT i."id",i."status",i."currency",i."financialUnitStatus",bc."id" AS "billingCaseId",bc."customerId",bc."invoiceId",j."id" AS "jobId",j."prepayPaid" ' +
          'FROM "Invoice" i JOIN "BillingCase" bc ON bc."invoiceId" = i."id" JOIN "Job" j ON j."id" = i."jobId" WHERE i."id" = ?'
        ).get(where.id) as any;
        return row ? {
          id: row.id,
          status: row.status,
          currency: row.currency,
          financialUnitStatus: row.financialUnitStatus,
          billingCase: { id: row.billingCaseId, customerId: row.customerId, invoiceId: row.invoiceId },
          job: { id: row.jobId, prepayPaid: Boolean(row.prepayPaid) },
        } : null;
      }),
    },
    paymentAttempt: {
      findUnique: vi.fn(async ({ where }: any) => {
        if (!where.idempotencyKey) return null;
        const row = sqlite.prepare(
          'SELECT pa.*,bc."customerId" FROM "PaymentAttempt" pa JOIN "BillingCase" bc ON bc."id" = pa."billingCaseId" WHERE pa."idempotencyKey" = ?'
        ).get(where.idempotencyKey) as any;
        return attemptRow(row);
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        const statusFilter = where.OR?.find((item: any) => item.status)?.status?.in ?? [];
        const activeInvoiceId = where.OR?.find((item: any) => item.activeInvoiceId)?.activeInvoiceId;
        if (!where.billingCaseId || (!statusFilter.length && !activeInvoiceId)) return null;
        const predicates: string[] = [];
        const values: unknown[] = [where.billingCaseId];
        if (statusFilter.length) {
          predicates.push(`pa."status" IN (${statusFilter.map(() => "?").join(",")})`);
          values.push(...statusFilter);
        }
        if (activeInvoiceId) {
          predicates.push('pa."activeInvoiceId" = ?');
          values.push(activeInvoiceId);
        }
        const row = sqlite.prepare(
          'SELECT pa.*,bc."customerId" FROM "PaymentAttempt" pa JOIN "BillingCase" bc ON bc."id" = pa."billingCaseId" ' +
          `WHERE pa."billingCaseId" = ? AND (${predicates.join(" OR ")}) LIMIT 1`
        ).get(...(values as never[])) as any;
        return attemptRow(row);
      }),
    },
    customerAdvance: {
      findMany: vi.fn(async ({ where }: any) => {
        const rows = sqlite.prepare(
          'SELECT ca."id" AS "advanceId",ca."billingCaseId",ca."customerId",ca."createdAt", ' +
          'r."id" AS "receiptId",r."purpose",r."invoiceId",r."billingCaseId" AS "receiptBillingCaseId", ' +
          'r."customerId" AS "receiptCustomerId",r."provider",r."providerReceiptId",r."amountIrr",r."currency", ' +
          'r."verificationEvidenceHash",r."verifiedAt" ' +
          'FROM "CustomerAdvance" ca JOIN "PaymentReceipt" r ON r."id" = ca."receiptId" WHERE ca."billingCaseId" = ? ORDER BY ca."createdAt"'
        ).all(where.billingCaseId) as any[];
        return rows.map((row) => ({
          id: row.advanceId,
          billingCaseId: row.billingCaseId,
          customerId: row.customerId,
          createdAt: new Date(row.createdAt),
          receipt: {
            id: row.receiptId,
            purpose: row.purpose,
            invoiceId: row.invoiceId,
            billingCaseId: row.receiptBillingCaseId,
            customerId: row.receiptCustomerId,
            provider: row.provider,
            providerReceiptId: row.providerReceiptId,
            amountIrr: BigInt(row.amountIrr),
            currency: row.currency,
            verificationEvidenceHash: row.verificationEvidenceHash,
            verifiedAt: new Date(row.verifiedAt),
          },
          applications: sqlite.prepare('SELECT * FROM "AdvanceApplication" WHERE "advanceId" = ?').all(row.advanceId).map((app: any) => ({ ...app, amountIrr: BigInt(app.amountIrr) })),
          refunds: sqlite.prepare('SELECT * FROM "AdvanceRefund" WHERE "advanceId" = ?').all(row.advanceId).map((refund: any) => ({ ...refund, amountIrr: BigInt(refund.amountIrr) })),
        }));
      }),
    },
    advanceApplication: {
      findMany: vi.fn(async ({ where }: any) => {
        if (!where.idempotencyKey?.in?.length) return [];
        const placeholders = where.idempotencyKey.in.map(() => "?").join(",");
        return sqlite.prepare(
          `SELECT "amountIrr" FROM "AdvanceApplication" WHERE "idempotencyKey" IN (${placeholders})`
        ).all(...where.idempotencyKey.in).map((row: any) => ({ amountIrr: BigInt(row.amountIrr) }));
      }),
    },
  };

  return { sqlite, d1, db };
}

function seedAdvance(sqlite: DatabaseSync, amountIrr = 30_000) {
  sqlite.prepare('INSERT INTO "PaymentReceipt" VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(
    "advance-receipt-1", "CUSTOMER_ADVANCE", null, "billing-case-1", "customer-1",
    "ZARINPAL", "provider-ref-advance-1", amountIrr, "IRR",
    "sha256:" + "a".repeat(64), "2026-12-27T07:00:00.000Z",
  );
  sqlite.prepare('INSERT INTO "CustomerAdvance" VALUES (?,?,?,?,?)').run(
    "advance-1", "advance-receipt-1", "billing-case-1", "customer-1", "2026-12-27T07:00:00.000Z",
  );
}

const paymentInput = {
  invoiceId: "invoice-1",
  payerUserId: "user-1",
  customerId: "customer-1",
  idempotencyKey: "payment-idem-1",
  expiresAt: new Date("2026-12-27T10:00:00.000Z"),
};

describe("D1 financial reservation and advance application serialization", () => {
  const databases: DatabaseSync[] = [];

  afterEach(() => {
    for (const database of databases.splice(0)) database.close();
    vi.clearAllMocks();
  });

  it("applies a same-case advance and then reserves only the recalculated amount due", async () => {
    const { sqlite, d1, db } = makeDatabase();
    databases.push(sqlite);
    seedAdvance(sqlite);
    mocks.getD1Binding.mockResolvedValue(d1);
    mocks.requestFingerprint.mockResolvedValue("sha256:" + "b".repeat(64));

    const applied = await applyAvailableCustomerAdvancesToInvoice(db as never, "invoice-1");
    expect(applied).toMatchObject({
      status: "APPLIED",
      appliedAmountIrr: 30_000,
      snapshot: { amountDueIrr: 70_000, unappliedAdvanceIrr: 0 },
    });

    const reserved = await reserveZarinpalInvoicePaymentAttempt(db as never, paymentInput);
    expect(reserved).toMatchObject({ status: "RESERVED", amountIrr: 70_000 });
    expect(Number(sqlite.prepare('SELECT "amountIrr" FROM "PaymentAttempt" WHERE "idempotencyKey" = ?').get(paymentInput.idempotencyKey)?.amountIrr)).toBe(70_000);
    expect(Number(sqlite.prepare('SELECT "amountIrr" FROM "AdvanceApplication" WHERE "advanceId" = ?').get("advance-1")?.amountIrr)).toBe(30_000);
  });

  it("rejects a stale payment amount if a verified invoice payment lands after preflight", async () => {
    let injected = false;
    const { sqlite, d1, db } = makeDatabase({
      beforeBatch: () => {
        if (injected) return;
        injected = true;
        sqlite.prepare('INSERT INTO "PaymentReceipt" VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(
          "invoice-receipt-race", "INVOICE_PAYMENT", "invoice-1", "billing-case-1", "customer-1",
          "ZARINPAL", "provider-ref-race", 20_000, "IRR",
          "sha256:" + "c".repeat(64), "2026-12-27T07:30:00.000Z",
        );
        sqlite.prepare('INSERT INTO "InvoicePaymentApplication" VALUES (?,?,?,?,?,?)').run(
          "invoice-application-race", "invoice-receipt-race", "invoice-1", 20_000,
          "invoice-application-race-key", "2026-12-27T07:31:00.000Z",
        );
      },
    });
    databases.push(sqlite);
    mocks.getD1Binding.mockResolvedValue(d1);
    mocks.requestFingerprint.mockResolvedValue("sha256:" + "b".repeat(64));

    await expect(reserveZarinpalInvoicePaymentAttempt(db as never, paymentInput))
      .rejects.toMatchObject({ code: "INVOICE_BALANCE_CHANGED" });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "PaymentAttempt"').get()).toEqual({ count: 0 });
  });

  it("blocks advance application while an active payment attempt owns the invoice", async () => {
    const { sqlite, d1, db } = makeDatabase();
    databases.push(sqlite);
    seedAdvance(sqlite);
    sqlite.prepare(
      'INSERT INTO "PaymentAttempt" VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).run(
      "attempt-active", "order-active", "active-key", "fingerprint", "user-1",
      "billing-case-1", "invoice-1", "invoice-1", "INVOICE_PAYMENT", "ZARINPAL",
      "REDIRECT_READY", 100_000, "IRR", "VERIFIED_IRR",
      "2026-12-27T10:00:00.000Z", "2026-12-27T08:00:00.000Z", "2026-12-27T08:00:00.000Z",
    );
    mocks.getD1Binding.mockResolvedValue(d1);

    await expect(applyAvailableCustomerAdvancesToInvoice(db as never, "invoice-1"))
      .rejects.toMatchObject({ code: "ADVANCE_APPLICATION_CONFLICT" });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "AdvanceApplication"').get()).toEqual({ count: 0 });
  });

  it("rolls back the BillingCase fence when the advance insert fails", async () => {
    const { sqlite, d1, db } = makeDatabase();
    databases.push(sqlite);
    seedAdvance(sqlite);
    sqlite.exec(`
      CREATE TRIGGER "reject_advance_application"
      BEFORE INSERT ON "AdvanceApplication"
      BEGIN
        SELECT RAISE(ABORT, 'advance insert blocked');
      END;
    `);
    mocks.getD1Binding.mockResolvedValue(d1);

    await expect(applyAvailableCustomerAdvancesToInvoice(db as never, "invoice-1"))
      .rejects.toThrow("advance insert blocked");
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM "AdvanceApplication"').get()).toEqual({ count: 0 });
    expect(sqlite.prepare('SELECT "updatedAt" FROM "BillingCase" WHERE "id" = ?').get("billing-case-1"))
      .toEqual({ updatedAt: "2026-12-27T08:00:00.000Z" });
  });
});

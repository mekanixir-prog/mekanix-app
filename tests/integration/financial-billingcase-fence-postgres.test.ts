// @vitest-environment node
/**
 * PostgreSQL parity probe for the BillingCase financial write fence.
 * Test-owned tables model the ordering contract; no production money route,
 * journal adapter, migration, payout, or settlement is executed.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

const databaseUrl = process.env.DATABASE_URL || "";
const isPostgres = databaseUrl.startsWith("postgresql://") || databaseUrl.startsWith("postgres://");
const runId = randomUUID().replace(/-/g, "");
const table = {
  billingCase: `"BillingCaseFenceTest_${runId}"`,
  invoice: `"InvoiceFenceTest_${runId}"`,
  paymentAttempt: `"PaymentAttemptFenceTest_${runId}"`,
  customerAdvance: `"CustomerAdvanceFenceTest_${runId}"`,
  advanceApplication: `"AdvanceApplicationFenceTest_${runId}"`,
  invoiceReceipt: `"InvoiceReceiptFenceTest_${runId}"`,
  invoicePaymentApplication: `"InvoicePaymentApplicationFenceTest_${runId}"`,
};

type RawTx = {
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
};
type RawDb = RawTx & {
  $transaction<T>(fn: (tx: RawTx) => Promise<T>): Promise<T>;
  $disconnect(): Promise<void>;
};
const prisma = new PrismaClient() as unknown as RawDb;

const activeStatuses = ["INITIATION_PENDING", "REDIRECT_READY", "CALLBACK_RECEIVED", "VERIFYING", "REVIEW_REQUIRED"];

async function ensureTables(db: RawDb) {
  await db.$executeRawUnsafe(`CREATE TABLE ${table.billingCase} ("id" TEXT PRIMARY KEY, "updatedAt" TIMESTAMPTZ NOT NULL)`);
  await db.$executeRawUnsafe(`CREATE TABLE ${table.invoice} ("id" TEXT PRIMARY KEY, "billingCaseId" TEXT NOT NULL REFERENCES ${table.billingCase}("id"), "totalIrr" BIGINT NOT NULL CHECK ("totalIrr" >= 0))`);
  await db.$executeRawUnsafe(`CREATE TABLE ${table.paymentAttempt} (
    "id" TEXT PRIMARY KEY, "orderId" TEXT NOT NULL UNIQUE, "billingCaseId" TEXT NOT NULL,
    "invoiceId" TEXT, "activeInvoiceId" TEXT UNIQUE, "purpose" TEXT NOT NULL,
    "status" TEXT NOT NULL, "amountIrr" BIGINT NOT NULL
  )`);
  await db.$executeRawUnsafe(`CREATE TABLE ${table.customerAdvance} (
    "id" TEXT PRIMARY KEY, "billingCaseId" TEXT NOT NULL, "amountIrr" BIGINT NOT NULL CHECK ("amountIrr" > 0)
  )`);
  await db.$executeRawUnsafe(`CREATE TABLE ${table.advanceApplication} (
    "id" TEXT PRIMARY KEY, "advanceId" TEXT NOT NULL, "billingCaseId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL, "amountIrr" BIGINT NOT NULL CHECK ("amountIrr" > 0)
  )`);
  await db.$executeRawUnsafe(`CREATE TABLE ${table.invoiceReceipt} (
    "id" TEXT PRIMARY KEY, "billingCaseId" TEXT NOT NULL, "invoiceId" TEXT NOT NULL,
    "amountIrr" BIGINT NOT NULL CHECK ("amountIrr" > 0)
  )`);
  await db.$executeRawUnsafe(`CREATE TABLE ${table.invoicePaymentApplication} (
    "id" TEXT PRIMARY KEY, "receiptId" TEXT NOT NULL, "billingCaseId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL, "amountIrr" BIGINT NOT NULL CHECK ("amountIrr" > 0)
  )`);
}

async function seedCase(db: RawDb, invoiceTotalIrr = 100_000) {
  await db.$executeRawUnsafe(`INSERT INTO ${table.billingCase} ("id","updatedAt") VALUES ($1,clock_timestamp())`, "case-1");
  await db.$executeRawUnsafe(`INSERT INTO ${table.invoice} ("id","billingCaseId","totalIrr") VALUES ($1,$2,$3)`, "invoice-1", "case-1", invoiceTotalIrr);
}

async function lockBillingCase(tx: RawTx) {
  const count = await tx.$executeRawUnsafe(
    `UPDATE ${table.billingCase} SET "updatedAt"=clock_timestamp() WHERE "id"=$1`,
    "case-1",
  );
  if (count !== 1) throw new Error("BILLING_CASE_FENCE_MISSING");
}

async function getBalance(tx: RawTx) {
  const rows = await tx.$queryRawUnsafe<Array<{ dueIrr: bigint; unappliedAdvanceIrr: bigint }>>(
    `SELECT
      i."totalIrr"
        - COALESCE((SELECT SUM(ipa."amountIrr") FROM ${table.invoicePaymentApplication} ipa WHERE ipa."invoiceId"=i."id"),0)
        - COALESCE((SELECT SUM(aa."amountIrr") FROM ${table.advanceApplication} aa WHERE aa."invoiceId"=i."id"),0) AS "dueIrr",
      COALESCE((
        SELECT SUM(ca."amountIrr" - COALESCE((
          SELECT SUM(aa."amountIrr") FROM ${table.advanceApplication} aa WHERE aa."advanceId"=ca."id"
        ),0))
        FROM ${table.customerAdvance} ca WHERE ca."billingCaseId"=i."billingCaseId"
      ),0) AS "unappliedAdvanceIrr"
    FROM ${table.invoice} i WHERE i."id"=$1`,
    "invoice-1",
  );
  if (!rows[0]) throw new Error("INVOICE_NOT_FOUND");
  return {
    dueIrr: Number(rows[0].dueIrr),
    unappliedAdvanceIrr: Number(rows[0].unappliedAdvanceIrr),
  };
}

async function assertNoActiveAttempt(tx: RawTx) {
  const active = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT "id" FROM ${table.paymentAttempt}
      WHERE "billingCaseId"=$1
      AND ("status" IN ('INITIATION_PENDING','REDIRECT_READY','CALLBACK_RECEIVED','VERIFYING','REVIEW_REQUIRED')
        OR "activeInvoiceId"=$2)
      LIMIT 1 FOR UPDATE`,
    "case-1", "invoice-1",
  );
  if (active.length) throw new Error("ACTIVE_PAYMENT_ATTEMPT_EXISTS");
}

async function applyAdvance(db: RawDb, afterLock?: () => Promise<void>) {
  return db.$transaction(async (tx) => {
    await lockBillingCase(tx);
    if (afterLock) await afterLock();
    await assertNoActiveAttempt(tx);
    const balance = await getBalance(tx);
    const amount = Math.min(balance.dueIrr, balance.unappliedAdvanceIrr);
    if (amount <= 0) return 0;
    const advances = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT ca."id" FROM ${table.customerAdvance} ca
       WHERE ca."billingCaseId"=$1
       AND ca."amountIrr" > COALESCE((SELECT SUM(aa."amountIrr") FROM ${table.advanceApplication} aa WHERE aa."advanceId"=ca."id"),0)
       ORDER BY ca."id" ASC LIMIT 1 FOR UPDATE`,
      "case-1",
    );
    if (!advances[0]) return 0;
    await tx.$executeRawUnsafe(
      `INSERT INTO ${table.advanceApplication} ("id","advanceId","billingCaseId","invoiceId","amountIrr") VALUES ($1,$2,$3,$4,$5)`,
      randomUUID(), advances[0].id, "case-1", "invoice-1", amount,
    );
    return amount;
  });
}

async function reserveInvoicePayment(db: RawDb, lockTimeout = false) {
  return db.$transaction(async (tx) => {
    if (lockTimeout) await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '250ms'");
    await lockBillingCase(tx);
    await assertNoActiveAttempt(tx);
    const balance = await getBalance(tx);
    if (balance.unappliedAdvanceIrr > 0) throw new Error("CUSTOMER_ADVANCE_APPLICATION_REQUIRED");
    if (balance.dueIrr <= 0) return { status: "NO_AMOUNT_DUE", amountIrr: 0 };
    await tx.$executeRawUnsafe(
      `INSERT INTO ${table.paymentAttempt} ("id","orderId","billingCaseId","invoiceId","activeInvoiceId","purpose","status","amountIrr")
       VALUES ($1,$2,$3,$4,$4,'INVOICE_PAYMENT','INITIATION_PENDING',$5)`,
      randomUUID(), randomUUID(), "case-1", "invoice-1", balance.dueIrr,
    );
    return { status: "RESERVED", amountIrr: balance.dueIrr };
  });
}

async function completeVerifiedCallback(
  db: RawDb,
  attemptId: string,
  purpose: "INVOICE_PAYMENT" | "CUSTOMER_ADVANCE",
  afterLock?: () => Promise<void>,
) {
  return db.$transaction(async (tx) => {
    await lockBillingCase(tx);
    if (afterLock) await afterLock();
    const attempt = await tx.$queryRawUnsafe<Array<{ amountIrr: bigint }>>(
      `SELECT "amountIrr" FROM ${table.paymentAttempt} WHERE "id"=$1 AND "billingCaseId"=$2 AND "status"='VERIFYING' FOR UPDATE`,
      attemptId, "case-1",
    );
    if (!attempt[0]) throw new Error("ATTEMPT_NOT_VERIFYING");
    await tx.$executeRawUnsafe(
      `UPDATE ${table.paymentAttempt} SET "status"='VERIFIED',"activeInvoiceId"=NULL WHERE "id"=$1`,
      attemptId,
    );
    if (purpose === "CUSTOMER_ADVANCE") {
      await tx.$executeRawUnsafe(
        `INSERT INTO ${table.customerAdvance} ("id","billingCaseId","amountIrr") VALUES ($1,$2,$3)`,
        randomUUID(), "case-1", Number(attempt[0].amountIrr),
      );
      return;
    }
    const receiptId = randomUUID();
    await tx.$executeRawUnsafe(
      `INSERT INTO ${table.invoiceReceipt} ("id","billingCaseId","invoiceId","amountIrr") VALUES ($1,$2,$3,$4)`,
      receiptId, "case-1", "invoice-1", Number(attempt[0].amountIrr),
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO ${table.invoicePaymentApplication} ("id","receiptId","billingCaseId","invoiceId","amountIrr") VALUES ($1,$2,$3,$4,$5)`,
      randomUUID(), receiptId, "case-1", "invoice-1", Number(attempt[0].amountIrr),
    );
  });
}

async function seedAttempt(
  db: RawDb,
  purpose: "INVOICE_PAYMENT" | "CUSTOMER_ADVANCE",
  amountIrr: number,
) {
  await db.$executeRawUnsafe(
    `INSERT INTO ${table.paymentAttempt} ("id","orderId","billingCaseId","invoiceId","activeInvoiceId","purpose","status","amountIrr")
     VALUES ($1,$2,$3,$4,$5,$6,'VERIFYING',$7)`,
    "attempt-1", "order-1", "case-1",
    purpose === "INVOICE_PAYMENT" ? "invoice-1" : null,
    purpose === "INVOICE_PAYMENT" ? "invoice-1" : null,
    purpose, amountIrr,
  );
}

describe.skipIf(!isPostgres)("BillingCase financial fence PostgreSQL ordering", () => {
  beforeAll(async () => ensureTables(prisma));
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      `TRUNCATE TABLE ${table.invoicePaymentApplication}, ${table.invoiceReceipt},
        ${table.advanceApplication}, ${table.customerAdvance}, ${table.paymentAttempt},
        ${table.invoice}, ${table.billingCase} CASCADE`,
    );
  });
  afterAll(async () => {
    try {
      for (const name of Object.values(table)) await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS ${name} CASCADE`);
    } finally {
      await prisma.$disconnect();
    }
  });

  it("serializes advance application before reservation and reserves only the reduced IRR due", async () => {
    await seedCase(prisma);
    await prisma.$executeRawUnsafe(
      `INSERT INTO ${table.customerAdvance} ("id","billingCaseId","amountIrr") VALUES ($1,$2,$3)`,
      "advance-1", "case-1", 30_000,
    );

    let signalLock!: () => void;
    let release!: () => void;
    const locked = new Promise<void>((resolve) => { signalLock = resolve; });
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const applying = applyAdvance(prisma, async () => { signalLock(); await hold; });

    await locked;
    await expect(reserveInvoicePayment(prisma, true)).rejects.toThrow(/lock timeout|55P03/i);
    release();
    expect(await applying).toBe(30_000);

    const reservation = await reserveInvoicePayment(prisma);
    expect(reservation).toEqual({ status: "RESERVED", amountIrr: 70_000 });
  });

  it("serializes verified invoice callback before a new reservation and prevents stale gross reservation", async () => {
    await seedCase(prisma);
    await seedAttempt(prisma, "INVOICE_PAYMENT", 100_000);

    let signalLock!: () => void;
    let release!: () => void;
    const locked = new Promise<void>((resolve) => { signalLock = resolve; });
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const callback = completeVerifiedCallback(prisma, "attempt-1", "INVOICE_PAYMENT", async () => {
      signalLock();
      await hold;
    });

    await locked;
    await expect(reserveInvoicePayment(prisma, true)).rejects.toThrow(/lock timeout|55P03/i);
    release();
    await callback;

    const reservation = await reserveInvoicePayment(prisma);
    expect(reservation).toEqual({ status: "NO_AMOUNT_DUE", amountIrr: 0 });
    const attempts = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(
      `SELECT COUNT(*) AS "count" FROM ${table.paymentAttempt} WHERE "purpose"='INVOICE_PAYMENT'`,
    );
    expect(Number(attempts[0].count)).toBe(1);
  });

  it("blocks invoice reservation during a pre-invoice CUSTOMER_ADVANCE attempt and after it becomes a liability", async () => {
    await seedCase(prisma);
    await seedAttempt(prisma, "CUSTOMER_ADVANCE", 30_000);

    await expect(reserveInvoicePayment(prisma)).rejects.toThrow("ACTIVE_PAYMENT_ATTEMPT_EXISTS");
    await completeVerifiedCallback(prisma, "attempt-1", "CUSTOMER_ADVANCE");
    await expect(reserveInvoicePayment(prisma)).rejects.toThrow("CUSTOMER_ADVANCE_APPLICATION_REQUIRED");

    const attempts = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(
      `SELECT COUNT(*) AS "count" FROM ${table.paymentAttempt} WHERE "purpose"='INVOICE_PAYMENT'`,
    );
    expect(Number(attempts[0].count)).toBe(0);
  });
});

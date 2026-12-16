// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

const sql = readFileSync(
  new URL("../../scripts/audit-legacy-prepayments.sql", import.meta.url),
  "utf8",
);

function makeDatabase() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE "Job" (
      "id" TEXT PRIMARY KEY,
      "technicianId" TEXT NOT NULL,
      "prepayPaid" INTEGER NOT NULL DEFAULT 0,
      "prepayPaidAt" TEXT,
      "financialUnitStatus" TEXT
    );
    CREATE TABLE "Technician" ("id" TEXT PRIMARY KEY);
    CREATE TABLE "Wallet" (
      "id" TEXT PRIMARY KEY,
      "technicianId" TEXT NOT NULL
    );
    CREATE TABLE "WalletTransaction" (
      "id" TEXT PRIMARY KEY,
      "idempotencyKey" TEXT UNIQUE,
      "jobId" TEXT,
      "kind" TEXT,
      "status" TEXT,
      "financialUnitStatus" TEXT
    );
    CREATE TABLE "WalletLedger" (
      "id" TEXT PRIMARY KEY,
      "idempotencyKey" TEXT UNIQUE,
      "referenceType" TEXT,
      "referenceId" TEXT,
      "type" TEXT,
      "financialUnitStatus" TEXT
    );
    CREATE TABLE "Invoice" (
      "id" TEXT PRIMARY KEY,
      "jobId" TEXT UNIQUE,
      "status" TEXT,
      "financialUnitStatus" TEXT,
      "currency" TEXT
    );
    CREATE TABLE "Payment" (
      "id" TEXT PRIMARY KEY,
      "invoiceId" TEXT UNIQUE,
      "gatewayLogId" TEXT UNIQUE,
      "status" TEXT,
      "financialUnitStatus" TEXT,
      "currency" TEXT
    );
    CREATE TABLE "PaymentGatewayLog" (
      "id" TEXT PRIMARY KEY,
      "purpose" TEXT NOT NULL,
      "paymentId" TEXT,
      "status" TEXT,
      "currency" TEXT,
      "financialUnitStatus" TEXT,
      "verifiedAt" TEXT
    );
  `);

  db.exec(`
    INSERT INTO "Technician" ("id") VALUES ('tech-1'), ('tech-2'), ('tech-3');
    INSERT INTO "Wallet" ("id", "technicianId") VALUES ('wallet-1', 'tech-1');

    INSERT INTO "Job" ("id", "technicianId", "prepayPaid", "prepayPaidAt", "financialUnitStatus")
    VALUES
      ('job-legacy', 'tech-1', 1, '2026-12-01T10:00:00Z', 'VERIFIED_IRR'),
      ('job-orphan', 'tech-2', 0, NULL, 'UNVERIFIED'),
      ('job-gateway', 'tech-3', 0, NULL, 'UNVERIFIED');

    INSERT INTO "WalletTransaction"
      ("id", "idempotencyKey", "jobId", "kind", "status", "financialUnitStatus") VALUES
      ('wt-prepay', 'prepay:job-legacy:PREPAY', 'job-legacy', 'PREPAY', 'PENDING', 'UNVERIFIED'),
      ('wt-commission', 'prepay:job-legacy:COMMISSION', 'job-legacy', 'COMMISSION', 'COMPLETED', 'UNVERIFIED'),
      ('wt-orphan', 'prepay:job-orphan:PREPAY', 'job-orphan', 'PREPAY', 'PENDING', 'UNVERIFIED');

    INSERT INTO "WalletLedger"
      ("id", "idempotencyKey", "referenceType", "referenceId", "type", "financialUnitStatus") VALUES
      ('wl-hold', 'prepay:job-legacy:LEDGER_HOLD', 'Job', 'job-legacy', 'HOLD', 'UNVERIFIED'),
      ('wl-commission', 'prepay:job-legacy:LEDGER_COMMISSION', 'Job', 'job-legacy', 'COMMISSION', 'UNVERIFIED');

    INSERT INTO "Invoice" ("id", "jobId", "status", "financialUnitStatus", "currency") VALUES
      ('invoice-legacy', 'job-legacy', 'SENT', 'UNVERIFIED', 'IRR'),
      ('invoice-gateway', 'job-gateway', 'SENT', 'UNVERIFIED', 'IRR');
    INSERT INTO "Payment"
      ("id", "invoiceId", "gatewayLogId", "status", "financialUnitStatus", "currency") VALUES
      ('payment-legacy', 'invoice-legacy', NULL, 'PENDING', 'UNVERIFIED', 'IRR'),
      ('payment-gateway', 'invoice-gateway', 'gateway-linked', 'SUCCEEDED', 'VERIFIED_IRR', 'IRR');

    INSERT INTO "PaymentGatewayLog"
      ("id", "purpose", "paymentId", "status", "currency", "financialUnitStatus", "verifiedAt")
    VALUES
      ('gateway-linked', 'prepay', NULL, 'VERIFIED', 'IRR', 'VERIFIED_IRR', '2026-12-01T10:00:00Z'),
      ('gateway-unlinked', 'prepay', NULL, 'INITIATED', 'IRR', 'UNVERIFIED', NULL);
  `);

  return db;
}

describe("legacy prepayment reconciliation report on SQLite/D1-compatible schema", () => {
  const databases: DatabaseSync[] = [];
  afterEach(() => {
    for (const database of databases.splice(0)) database.close();
  });

  it("classifies legacy markers, orphan wallet rows, invoice-linked gateway attempts and unlinked gateway logs", () => {
    const db = makeDatabase();
    databases.push(db);

    const executable = sql.replace(/--[^\n]*/g, "");
    const statements = executable
      .split(";")
      .map((statement) => statement.trim())
      .filter(Boolean);
    expect(statements).toHaveLength(4);

    const [summary, worklist, evidenceRows, unlinkedGatewayLogs] = statements.map((statement) =>
      db.prepare(statement).all() as Record<string, unknown>[]
    );

    expect(summary).toEqual(expect.arrayContaining([
      expect.objectContaining({
        reconciliation_class: "LEGACY_MARKER_AND_FOUR_WALLET_ROWS_NO_RECEIPT_PROOF",
        job_count: 1,
        linked_invoice_count: 1,
        linked_invoice_payment_count: 1,
      }),
      expect.objectContaining({
        reconciliation_class: "ORPHAN_LEGACY_WALLET_ROWS_WITHOUT_JOB_MARKER",
        job_count: 1,
      }),
      expect.objectContaining({
        reconciliation_class: "PREPAY_GATEWAY_ATTEMPT_LINKED_TO_INVOICE_PAYMENT",
        job_count: 1,
        linked_prepay_gateway_count: 1,
      }),
    ]));

    expect(worklist.map((row) => row.job_id)).toEqual([
      "job-gateway",
      "job-legacy",
      "job-orphan",
    ]);
    expect(evidenceRows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        job_id: "job-legacy",
        record_family: "JOB",
        record_id: "job-legacy",
        record_role: "PREPAY_MARKER_TRUE",
      }),
      expect.objectContaining({
        job_id: "job-legacy",
        record_family: "WALLET_TRANSACTION",
        record_id: "wt-prepay",
        record_role: "PREPAY",
      }),
      expect.objectContaining({
        job_id: "job-legacy",
        record_family: "WALLET_LEDGER",
        record_id: "wl-hold",
        record_role: "LEDGER_HOLD",
      }),
      expect.objectContaining({
        job_id: "job-legacy",
        record_family: "INVOICE",
        record_id: "invoice-legacy",
      }),
      expect.objectContaining({
        job_id: "job-legacy",
        record_family: "PAYMENT",
        record_id: "payment-legacy",
      }),
      expect.objectContaining({
        job_id: "job-gateway",
        record_family: "GATEWAY_LOG",
        record_id: "gateway-linked",
      }),
    ]));

    expect(unlinkedGatewayLogs).toEqual([
      expect.objectContaining({
        gateway_log_id: "gateway-unlinked",
        gateway_status: "INITIATED",
        payment_id_present: 0,
      }),
    ]);

    const serialized = JSON.stringify([summary, worklist, evidenceRows, unlinkedGatewayLogs]);
    expect(serialized).not.toMatch(/customer|technician|mobile|card|amount|balance/i);
  });
});

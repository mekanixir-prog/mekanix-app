-- Minimal test-owned parent tables required by the additive financial migrations.
-- These tables and rows exist only in Wrangler local D1.
CREATE TABLE IF NOT EXISTS "Customer" ("id" TEXT NOT NULL PRIMARY KEY);
CREATE TABLE IF NOT EXISTS "ServiceRequest" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "customerId" TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS "Job" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "requestId" TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS "Invoice" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "jobId" TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS "PaymentGatewayLog" ("id" TEXT NOT NULL PRIMARY KEY);

-- Existing invoice-linked rows are inserted by the next fixture after the
-- initial financial tables exist, then migrated into BillingCase.
INSERT INTO "Customer" ("id") VALUES ('fin-core-backfill-customer');
INSERT INTO "ServiceRequest" ("id", "customerId")
VALUES ('fin-core-backfill-request', 'fin-core-backfill-customer');
INSERT INTO "Job" ("id", "requestId")
VALUES ('fin-core-backfill-job', 'fin-core-backfill-request');
INSERT INTO "Invoice" ("id", "jobId")
VALUES ('fin-core-backfill-invoice', 'fin-core-backfill-job');

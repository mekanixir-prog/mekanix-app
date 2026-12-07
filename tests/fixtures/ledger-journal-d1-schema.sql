-- Test-owned tables for Wrangler local-D1 journal adapter verification.
-- Never applied to the application database or any remote D1 database.
CREATE TABLE IF NOT EXISTS "JournalTestHeader" (
  "id" TEXT PRIMARY KEY,
  "sourceId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL UNIQUE,
  "fingerprint" TEXT NOT NULL,
  "postingToken" TEXT NOT NULL,
  "status" TEXT NOT NULL CHECK ("status" IN ('DRAFT', 'POSTED')),
  "debitTotal" INTEGER NOT NULL CHECK ("debitTotal" > 0),
  "creditTotal" INTEGER NOT NULL CHECK ("creditTotal" > 0)
);
CREATE TABLE IF NOT EXISTS "JournalTestLine" (
  "id" TEXT PRIMARY KEY,
  "journalId" TEXT NOT NULL REFERENCES "JournalTestHeader"("id") ON DELETE CASCADE,
  "ordinal" INTEGER NOT NULL,
  "accountId" TEXT NOT NULL,
  "side" TEXT NOT NULL CHECK ("side" IN ('DEBIT', 'CREDIT')),
  "amount" INTEGER NOT NULL CHECK ("amount" > 0),
  "sourceId" TEXT NOT NULL,
  UNIQUE ("journalId", "ordinal")
);

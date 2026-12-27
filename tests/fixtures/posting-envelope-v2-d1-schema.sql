-- Isolated, test-owned schema for Posting Envelope V2 D1 atomicity tests.
-- Never applied to the application DB or remote D1.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS "PostingTestHeader" (
  "id" TEXT PRIMARY KEY,
  "postingKey" TEXT NOT NULL UNIQUE,
  "sourceEventKey" TEXT NOT NULL UNIQUE,
  "fingerprint" TEXT NOT NULL,
  "postingToken" TEXT NOT NULL,
  "status" TEXT NOT NULL CHECK ("status" IN ('DRAFT', 'POSTED')),
  "debitTotal" TEXT NOT NULL,
  "creditTotal" TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS "PostingTestLine" (
  "id" TEXT PRIMARY KEY,
  "journalId" TEXT NOT NULL REFERENCES "PostingTestHeader"("id") ON DELETE CASCADE,
  "ordinal" INTEGER NOT NULL,
  "accountCode" TEXT NOT NULL,
  "side" TEXT NOT NULL CHECK ("side" IN ('DEBIT', 'CREDIT')),
  "amountIrr" TEXT NOT NULL CHECK (length("amountIrr") > 0),
  "sourceRecordType" TEXT NOT NULL,
  "sourceRecordId" TEXT NOT NULL,
  UNIQUE ("journalId", "ordinal")
);

CREATE TABLE IF NOT EXISTS "PostingTestOutbox" (
  "id" TEXT PRIMARY KEY,
  "journalId" TEXT NOT NULL REFERENCES "PostingTestHeader"("id") ON DELETE CASCADE,
  "eventOrdinal" INTEGER NOT NULL,
  "eventKey" TEXT NOT NULL UNIQUE,
  "eventType" TEXT NOT NULL,
  "eventSchemaVersion" INTEGER NOT NULL CHECK ("eventSchemaVersion" >= 1),
  "aggregateType" TEXT NOT NULL,
  "aggregateId" TEXT NOT NULL,
  "payloadJson" TEXT NOT NULL,
  "deliveryStatus" TEXT NOT NULL CHECK ("deliveryStatus" IN ('PENDING', 'DELIVERED', 'FAILED')),
  UNIQUE ("journalId", "eventOrdinal")
);

CREATE TABLE IF NOT EXISTS "PostingTestFailureProbe" (
  "id" TEXT PRIMARY KEY
);
INSERT OR IGNORE INTO "PostingTestFailureProbe" ("id") VALUES ('always-fails');

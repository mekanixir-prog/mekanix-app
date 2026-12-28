-- Additive production ledger schema for SQLite / Cloudflare D1.
-- No account chart or allocation policy is seeded by this migration.
PRAGMA foreign_keys = ON;

CREATE TABLE "LedgerAccount" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "code" TEXT NOT NULL UNIQUE,
  "name" TEXT NOT NULL,
  "normalSide" TEXT NOT NULL CHECK ("normalSide" IN ('DEBIT','CREDIT')),
  "status" TEXT NOT NULL DEFAULT 'ACTIVE' CHECK ("status" IN ('ACTIVE','SUSPENDED','CLOSED')),
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "LedgerJournal" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "postingKey" TEXT NOT NULL UNIQUE,
  "sourceEventKey" TEXT NOT NULL UNIQUE,
  "eventType" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceId" TEXT NOT NULL,
  "sourceVersionOrSnapshotId" TEXT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'IRR' CHECK ("currency" = 'IRR'),
  "financialUnitStatus" TEXT NOT NULL DEFAULT 'VERIFIED_IRR' CHECK ("financialUnitStatus" = 'VERIFIED_IRR'),
  "policyId" TEXT,
  "policyVersionId" TEXT,
  "policyContentDigest" TEXT,
  "reversalOfJournalId" TEXT UNIQUE,
  "canonicalSchemaVersion" INTEGER NOT NULL CHECK ("canonicalSchemaVersion" = 2),
  "fingerprintAlgorithm" TEXT NOT NULL CHECK ("fingerprintAlgorithm" = 'SHA-256'),
  "postingFingerprint" TEXT NOT NULL CHECK (length("postingFingerprint") = 64),
  "canonicalIdentity" TEXT NOT NULL,
  "postingAttemptToken" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT' CHECK ("status" IN ('DRAFT','POSTED')),
  "debitTotalIrr" INTEGER NOT NULL CHECK ("debitTotalIrr" > 0 AND "debitTotalIrr" <= 9007199254740991),
  "creditTotalIrr" INTEGER NOT NULL CHECK ("creditTotalIrr" > 0 AND "creditTotalIrr" <= 9007199254740991),
  "lineCount" INTEGER NOT NULL CHECK ("lineCount" >= 2),
  "outboxCount" INTEGER NOT NULL CHECK ("outboxCount" >= 0),
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "postedAt" DATETIME,
  CHECK (("policyId" IS NULL AND "policyVersionId" IS NULL AND "policyContentDigest" IS NULL) OR
         ("policyId" IS NOT NULL AND "policyVersionId" IS NOT NULL AND "policyContentDigest" IS NOT NULL)),
  CHECK ("reversalOfJournalId" IS NULL OR "reversalOfJournalId" <> "id"),
  FOREIGN KEY ("reversalOfJournalId") REFERENCES "LedgerJournal"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "LedgerJournal_source_created_idx" ON "LedgerJournal"("sourceType","sourceId","createdAt");
CREATE INDEX "LedgerJournal_status_created_idx" ON "LedgerJournal"("status","createdAt");

CREATE TABLE "LedgerJournalLine" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "journalId" TEXT NOT NULL,
  "lineNumber" INTEGER NOT NULL CHECK ("lineNumber" > 0),
  "accountCode" TEXT NOT NULL,
  "side" TEXT NOT NULL CHECK ("side" IN ('DEBIT','CREDIT')),
  "amountIrr" INTEGER NOT NULL CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  "sourceRecordType" TEXT NOT NULL,
  "sourceRecordId" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("journalId","lineNumber"),
  FOREIGN KEY ("journalId") REFERENCES "LedgerJournal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY ("accountCode") REFERENCES "LedgerAccount"("code") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "LedgerJournalLine_account_created_idx" ON "LedgerJournalLine"("accountCode","createdAt");
CREATE INDEX "LedgerJournalLine_source_idx" ON "LedgerJournalLine"("sourceRecordType","sourceRecordId");

CREATE TABLE "LedgerOutboxEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "eventKey" TEXT NOT NULL UNIQUE,
  "journalId" TEXT NOT NULL,
  "eventOrdinal" INTEGER NOT NULL CHECK ("eventOrdinal" >= 0),
  "eventType" TEXT NOT NULL,
  "eventSchemaVersion" INTEGER NOT NULL CHECK ("eventSchemaVersion" > 0),
  "aggregateType" TEXT NOT NULL,
  "aggregateId" TEXT NOT NULL,
  "payloadCanonical" TEXT NOT NULL,
  "payloadDigest" TEXT NOT NULL CHECK (length("payloadDigest") = 64),
  "state" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("state" IN ('PENDING','LEASED','DELIVERED','DEAD')),
  "attemptCount" INTEGER NOT NULL DEFAULT 0 CHECK ("attemptCount" >= 0),
  "nextAttemptAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseToken" TEXT,
  "leaseUntil" DATETIME,
  "deliveredAt" DATETIME,
  "lastError" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("journalId","eventOrdinal"),
  FOREIGN KEY ("journalId") REFERENCES "LedgerJournal"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "LedgerOutboxEvent_dispatch_idx" ON "LedgerOutboxEvent"("state","nextAttemptAt","createdAt");
CREATE INDEX "LedgerOutboxEvent_aggregate_idx" ON "LedgerOutboxEvent"("aggregateType","aggregateId","createdAt");

CREATE TRIGGER "LedgerJournal_posted_immutable_update"
BEFORE UPDATE ON "LedgerJournal"
WHEN OLD."status" = 'POSTED'
BEGIN SELECT RAISE(ABORT, 'LEDGER_JOURNAL_POSTED_IMMUTABLE'); END;
CREATE TRIGGER "LedgerJournal_posted_immutable_delete"
BEFORE DELETE ON "LedgerJournal"
WHEN OLD."status" = 'POSTED'
BEGIN SELECT RAISE(ABORT, 'LEDGER_JOURNAL_POSTED_IMMUTABLE'); END;
CREATE TRIGGER "LedgerJournalLine_insert_only_draft"
BEFORE INSERT ON "LedgerJournalLine"
WHEN NOT EXISTS (SELECT 1 FROM "LedgerJournal" j WHERE j."id" = NEW."journalId" AND j."status" = 'DRAFT')
BEGIN SELECT RAISE(ABORT, 'LEDGER_JOURNAL_NOT_DRAFT'); END;
CREATE TRIGGER "LedgerJournalLine_immutable_update"
BEFORE UPDATE ON "LedgerJournalLine"
BEGIN SELECT RAISE(ABORT, 'LEDGER_JOURNAL_LINE_IMMUTABLE'); END;
CREATE TRIGGER "LedgerJournalLine_immutable_delete"
BEFORE DELETE ON "LedgerJournalLine"
BEGIN SELECT RAISE(ABORT, 'LEDGER_JOURNAL_LINE_IMMUTABLE'); END;
CREATE TRIGGER "LedgerOutboxEvent_insert_only_draft"
BEFORE INSERT ON "LedgerOutboxEvent"
WHEN NOT EXISTS (SELECT 1 FROM "LedgerJournal" j WHERE j."id" = NEW."journalId" AND j."status" = 'DRAFT')
BEGIN SELECT RAISE(ABORT, 'LEDGER_JOURNAL_NOT_DRAFT'); END;
CREATE TRIGGER "LedgerOutboxEvent_identity_immutable"
BEFORE UPDATE ON "LedgerOutboxEvent"
WHEN NEW."eventKey" <> OLD."eventKey"
  OR NEW."journalId" <> OLD."journalId"
  OR NEW."eventOrdinal" <> OLD."eventOrdinal"
  OR NEW."eventType" <> OLD."eventType"
  OR NEW."eventSchemaVersion" <> OLD."eventSchemaVersion"
  OR NEW."aggregateType" <> OLD."aggregateType"
  OR NEW."aggregateId" <> OLD."aggregateId"
  OR NEW."payloadCanonical" <> OLD."payloadCanonical"
  OR NEW."payloadDigest" <> OLD."payloadDigest"
BEGIN SELECT RAISE(ABORT, 'LEDGER_OUTBOX_EVENT_IDENTITY_IMMUTABLE'); END;
CREATE TRIGGER "LedgerOutboxEvent_immutable_delete"
BEFORE DELETE ON "LedgerOutboxEvent"
BEGIN SELECT RAISE(ABORT, 'LEDGER_OUTBOX_EVENT_IMMUTABLE'); END;

CREATE TABLE "FinancialPostingGuardRevision" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "kind" TEXT NOT NULL,
  "subjectKey" TEXT NOT NULL,
  "revision" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE' CHECK ("status" IN ('ACTIVE','SUSPENDED')),
  "updatedAt" DATETIME NOT NULL,
  UNIQUE ("kind","subjectKey")
);
CREATE INDEX "FinancialPostingGuardRevision_status_kind_idx" ON "FinancialPostingGuardRevision"("status","kind");

CREATE TRIGGER "LedgerJournal_finalize_invariants"
BEFORE UPDATE OF "status" ON "LedgerJournal"
WHEN NEW."status" = 'POSTED'
BEGIN
  SELECT CASE WHEN OLD."status" <> 'DRAFT' OR
    (SELECT COUNT(*) FROM "LedgerJournalLine" WHERE "journalId" = NEW."id") <> NEW."lineCount" OR
    (SELECT COUNT(*) FROM "LedgerOutboxEvent" WHERE "journalId" = NEW."id") <> NEW."outboxCount" OR
    (SELECT COALESCE(SUM("amountIrr"),0) FROM "LedgerJournalLine" WHERE "journalId" = NEW."id" AND "side" = 'DEBIT') <> NEW."debitTotalIrr" OR
    (SELECT COALESCE(SUM("amountIrr"),0) FROM "LedgerJournalLine" WHERE "journalId" = NEW."id" AND "side" = 'CREDIT') <> NEW."creditTotalIrr" OR
    NEW."debitTotalIrr" <> NEW."creditTotalIrr" OR NEW."postedAt" IS NULL
  THEN RAISE(ABORT, 'LEDGER_JOURNAL_FINALIZATION_INVARIANT') END;
END;

CREATE TRIGGER "LedgerAccount_code_immutable"
BEFORE UPDATE OF "code" ON "LedgerAccount"
WHEN NEW."code" <> OLD."code"
BEGIN SELECT RAISE(ABORT, 'LEDGER_ACCOUNT_CODE_IMMUTABLE'); END;
CREATE TRIGGER "LedgerAccount_no_delete"
BEFORE DELETE ON "LedgerAccount"
BEGIN SELECT RAISE(ABORT, 'LEDGER_ACCOUNT_IMMUTABLE'); END;

CREATE TRIGGER "LedgerJournal_reversal_requires_posted_target"
BEFORE INSERT ON "LedgerJournal"
WHEN NEW."reversalOfJournalId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "LedgerJournal" target WHERE target."id" = NEW."reversalOfJournalId" AND target."status" = 'POSTED')
BEGIN SELECT RAISE(ABORT, 'LEDGER_REVERSAL_TARGET_NOT_POSTED'); END;

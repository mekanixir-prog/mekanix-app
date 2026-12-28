-- Additive production ledger schema for PostgreSQL.
-- No account chart or allocation policy is seeded by this migration.
CREATE TABLE "LedgerAccount" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "normalSide" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LedgerAccount_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LedgerAccount_code_key" UNIQUE ("code"),
  CONSTRAINT "LedgerAccount_normalSide_check" CHECK ("normalSide" IN ('DEBIT','CREDIT')),
  CONSTRAINT "LedgerAccount_status_check" CHECK ("status" IN ('ACTIVE','SUSPENDED','CLOSED'))
);

CREATE TABLE "LedgerJournal" (
  "id" TEXT NOT NULL,
  "postingKey" TEXT NOT NULL,
  "sourceEventKey" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceId" TEXT NOT NULL,
  "sourceVersionOrSnapshotId" TEXT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'IRR',
  "financialUnitStatus" TEXT NOT NULL DEFAULT 'VERIFIED_IRR',
  "policyId" TEXT,
  "policyVersionId" TEXT,
  "policyContentDigest" TEXT,
  "reversalOfJournalId" TEXT,
  "canonicalSchemaVersion" INTEGER NOT NULL,
  "fingerprintAlgorithm" TEXT NOT NULL,
  "postingFingerprint" TEXT NOT NULL,
  "canonicalIdentity" TEXT NOT NULL,
  "postingAttemptToken" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "debitTotalIrr" BIGINT NOT NULL,
  "creditTotalIrr" BIGINT NOT NULL,
  "lineCount" INTEGER NOT NULL,
  "outboxCount" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "postedAt" TIMESTAMP(3),
  CONSTRAINT "LedgerJournal_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LedgerJournal_postingKey_key" UNIQUE ("postingKey"),
  CONSTRAINT "LedgerJournal_sourceEventKey_key" UNIQUE ("sourceEventKey"),
  CONSTRAINT "LedgerJournal_reversalOfJournalId_key" UNIQUE ("reversalOfJournalId"),
  CONSTRAINT "LedgerJournal_currency_check" CHECK ("currency" = 'IRR'),
  CONSTRAINT "LedgerJournal_unit_check" CHECK ("financialUnitStatus" = 'VERIFIED_IRR'),
  CONSTRAINT "LedgerJournal_policy_tuple_check" CHECK (
    ("policyId" IS NULL AND "policyVersionId" IS NULL AND "policyContentDigest" IS NULL) OR
    ("policyId" IS NOT NULL AND "policyVersionId" IS NOT NULL AND "policyContentDigest" IS NOT NULL)
  ),
  CONSTRAINT "LedgerJournal_version_check" CHECK ("canonicalSchemaVersion" = 2),
  CONSTRAINT "LedgerJournal_fingerprint_check" CHECK ("fingerprintAlgorithm" = 'SHA-256' AND length("postingFingerprint") = 64),
  CONSTRAINT "LedgerJournal_status_check" CHECK ("status" IN ('DRAFT','POSTED')),
  CONSTRAINT "LedgerJournal_totals_check" CHECK (
    "debitTotalIrr" > 0 AND "creditTotalIrr" > 0 AND
    "debitTotalIrr" <= 9007199254740991 AND "creditTotalIrr" <= 9007199254740991
  ),
  CONSTRAINT "LedgerJournal_counts_check" CHECK ("lineCount" >= 2 AND "outboxCount" >= 0),
  CONSTRAINT "LedgerJournal_self_reversal_check" CHECK ("reversalOfJournalId" IS NULL OR "reversalOfJournalId" <> "id"),
  CONSTRAINT "LedgerJournal_reversal_fkey" FOREIGN KEY ("reversalOfJournalId") REFERENCES "LedgerJournal"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "LedgerJournal_source_created_idx" ON "LedgerJournal"("sourceType","sourceId","createdAt");
CREATE INDEX "LedgerJournal_status_created_idx" ON "LedgerJournal"("status","createdAt");

CREATE TABLE "LedgerJournalLine" (
  "id" TEXT NOT NULL,
  "journalId" TEXT NOT NULL,
  "lineNumber" INTEGER NOT NULL,
  "accountCode" TEXT NOT NULL,
  "side" TEXT NOT NULL,
  "amountIrr" BIGINT NOT NULL,
  "sourceRecordType" TEXT NOT NULL,
  "sourceRecordId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LedgerJournalLine_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LedgerJournalLine_journalId_lineNumber_key" UNIQUE ("journalId","lineNumber"),
  CONSTRAINT "LedgerJournalLine_side_check" CHECK ("side" IN ('DEBIT','CREDIT')),
  CONSTRAINT "LedgerJournalLine_amount_check" CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  CONSTRAINT "LedgerJournalLine_journal_fkey" FOREIGN KEY ("journalId") REFERENCES "LedgerJournal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "LedgerJournalLine_account_fkey" FOREIGN KEY ("accountCode") REFERENCES "LedgerAccount"("code") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "LedgerJournalLine_account_created_idx" ON "LedgerJournalLine"("accountCode","createdAt");
CREATE INDEX "LedgerJournalLine_source_idx" ON "LedgerJournalLine"("sourceRecordType","sourceRecordId");

CREATE TABLE "LedgerOutboxEvent" (
  "id" TEXT NOT NULL,
  "eventKey" TEXT NOT NULL,
  "journalId" TEXT NOT NULL,
  "eventOrdinal" INTEGER NOT NULL,
  "eventType" TEXT NOT NULL,
  "eventSchemaVersion" INTEGER NOT NULL,
  "aggregateType" TEXT NOT NULL,
  "aggregateId" TEXT NOT NULL,
  "payloadCanonical" TEXT NOT NULL,
  "payloadDigest" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'PENDING',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseToken" TEXT,
  "leaseUntil" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LedgerOutboxEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LedgerOutboxEvent_eventKey_key" UNIQUE ("eventKey"),
  CONSTRAINT "LedgerOutboxEvent_journalId_eventOrdinal_key" UNIQUE ("journalId","eventOrdinal"),
  CONSTRAINT "LedgerOutboxEvent_schema_check" CHECK ("eventSchemaVersion" > 0),
  CONSTRAINT "LedgerOutboxEvent_state_check" CHECK ("state" IN ('PENDING','LEASED','DELIVERED','DEAD')),
  CONSTRAINT "LedgerOutboxEvent_attempts_check" CHECK ("attemptCount" >= 0),
  CONSTRAINT "LedgerOutboxEvent_payload_digest_check" CHECK (length("payloadDigest") = 64),
  CONSTRAINT "LedgerOutboxEvent_journal_fkey" FOREIGN KEY ("journalId") REFERENCES "LedgerJournal"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "LedgerOutboxEvent_dispatch_idx" ON "LedgerOutboxEvent"("state","nextAttemptAt","createdAt");
CREATE INDEX "LedgerOutboxEvent_aggregate_idx" ON "LedgerOutboxEvent"("aggregateType","aggregateId","createdAt");

CREATE OR REPLACE FUNCTION reject_posted_ledger_journal_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" = 'POSTED' THEN RAISE EXCEPTION 'LEDGER_JOURNAL_POSTED_IMMUTABLE'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "LedgerJournal_posted_immutable_update" BEFORE UPDATE OR DELETE ON "LedgerJournal"
FOR EACH ROW EXECUTE FUNCTION reject_posted_ledger_journal_mutation();

CREATE OR REPLACE FUNCTION enforce_ledger_child_insert_draft() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "LedgerJournal" j WHERE j."id" = NEW."journalId" AND j."status" = 'DRAFT') THEN
    RAISE EXCEPTION 'LEDGER_JOURNAL_NOT_DRAFT';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "LedgerJournalLine_insert_only_draft" BEFORE INSERT ON "LedgerJournalLine"
FOR EACH ROW EXECUTE FUNCTION enforce_ledger_child_insert_draft();
CREATE TRIGGER "LedgerOutboxEvent_insert_only_draft" BEFORE INSERT ON "LedgerOutboxEvent"
FOR EACH ROW EXECUTE FUNCTION enforce_ledger_child_insert_draft();

CREATE OR REPLACE FUNCTION reject_ledger_child_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'LEDGER_CHILD_IMMUTABLE'; END;
$$;
CREATE TRIGGER "LedgerJournalLine_immutable" BEFORE UPDATE OR DELETE ON "LedgerJournalLine"
FOR EACH ROW EXECUTE FUNCTION reject_ledger_child_mutation();

CREATE OR REPLACE FUNCTION protect_ledger_outbox_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."eventKey" IS DISTINCT FROM OLD."eventKey"
    OR NEW."journalId" IS DISTINCT FROM OLD."journalId"
    OR NEW."eventOrdinal" IS DISTINCT FROM OLD."eventOrdinal"
    OR NEW."eventType" IS DISTINCT FROM OLD."eventType"
    OR NEW."eventSchemaVersion" IS DISTINCT FROM OLD."eventSchemaVersion"
    OR NEW."aggregateType" IS DISTINCT FROM OLD."aggregateType"
    OR NEW."aggregateId" IS DISTINCT FROM OLD."aggregateId"
    OR NEW."payloadCanonical" IS DISTINCT FROM OLD."payloadCanonical"
    OR NEW."payloadDigest" IS DISTINCT FROM OLD."payloadDigest"
  THEN RAISE EXCEPTION 'LEDGER_OUTBOX_EVENT_IDENTITY_IMMUTABLE'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "LedgerOutboxEvent_identity_immutable" BEFORE UPDATE ON "LedgerOutboxEvent"
FOR EACH ROW EXECUTE FUNCTION protect_ledger_outbox_identity();
CREATE TRIGGER "LedgerOutboxEvent_immutable_delete" BEFORE DELETE ON "LedgerOutboxEvent"
FOR EACH ROW EXECUTE FUNCTION reject_ledger_child_mutation();

CREATE TABLE "FinancialPostingGuardRevision" (
  "id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "subjectKey" TEXT NOT NULL,
  "revision" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "FinancialPostingGuardRevision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FinancialPostingGuardRevision_kind_subjectKey_key" UNIQUE ("kind","subjectKey"),
  CONSTRAINT "FinancialPostingGuardRevision_status_check" CHECK ("status" IN ('ACTIVE','SUSPENDED'))
);
CREATE INDEX "FinancialPostingGuardRevision_status_kind_idx" ON "FinancialPostingGuardRevision"("status","kind");

CREATE OR REPLACE FUNCTION enforce_ledger_journal_finalization() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  actual_lines INTEGER;
  actual_outbox INTEGER;
  actual_debit BIGINT;
  actual_credit BIGINT;
BEGIN
  IF NEW."status" = 'POSTED' THEN
    IF OLD."status" <> 'DRAFT' OR NEW."postedAt" IS NULL THEN
      RAISE EXCEPTION 'LEDGER_JOURNAL_FINALIZATION_INVARIANT';
    END IF;
    SELECT COUNT(*), COALESCE(SUM("amountIrr") FILTER (WHERE "side" = 'DEBIT'),0),
      COALESCE(SUM("amountIrr") FILTER (WHERE "side" = 'CREDIT'),0)
      INTO actual_lines, actual_debit, actual_credit
      FROM "LedgerJournalLine" WHERE "journalId" = NEW."id";
    SELECT COUNT(*) INTO actual_outbox FROM "LedgerOutboxEvent" WHERE "journalId" = NEW."id";
    IF actual_lines <> NEW."lineCount" OR actual_outbox <> NEW."outboxCount"
      OR actual_debit <> NEW."debitTotalIrr" OR actual_credit <> NEW."creditTotalIrr"
      OR actual_debit <> actual_credit
    THEN RAISE EXCEPTION 'LEDGER_JOURNAL_FINALIZATION_INVARIANT'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "LedgerJournal_finalize_invariants" BEFORE UPDATE OF "status" ON "LedgerJournal"
FOR EACH ROW EXECUTE FUNCTION enforce_ledger_journal_finalization();

CREATE OR REPLACE FUNCTION protect_ledger_account_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW."code" IS DISTINCT FROM OLD."code" THEN
    RAISE EXCEPTION 'LEDGER_ACCOUNT_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "LedgerAccount_code_immutable" BEFORE UPDATE OF "code" ON "LedgerAccount"
FOR EACH ROW EXECUTE FUNCTION protect_ledger_account_identity();
CREATE TRIGGER "LedgerAccount_no_delete" BEFORE DELETE ON "LedgerAccount"
FOR EACH ROW EXECUTE FUNCTION protect_ledger_account_identity();

CREATE OR REPLACE FUNCTION enforce_posted_ledger_reversal_target() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."reversalOfJournalId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "LedgerJournal" target
    WHERE target."id" = NEW."reversalOfJournalId" AND target."status" = 'POSTED'
    FOR SHARE
  ) THEN
    RAISE EXCEPTION 'LEDGER_REVERSAL_TARGET_NOT_POSTED';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "LedgerJournal_reversal_requires_posted_target"
BEFORE INSERT ON "LedgerJournal"
FOR EACH ROW EXECUTE FUNCTION enforce_posted_ledger_reversal_target();

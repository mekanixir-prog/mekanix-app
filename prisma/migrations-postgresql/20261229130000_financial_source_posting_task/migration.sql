CREATE TABLE "FinancialPostingTask" (
  "id" TEXT NOT NULL,
  "sourceEventKey" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL CHECK ("sourceType" IN ('Invoice', 'PaymentReceipt', 'AdvanceApplication')),
  "sourceId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL CHECK ("eventType" IN (
    'INVOICE_ISSUED_GROSS',
    'ZARINPAL_INVOICE_RECEIPT',
    'ZARINPAL_CUSTOMER_ADVANCE_RECEIPT',
    'CUSTOMER_ADVANCE_APPLIED',
    'INVOICE_GROSS_SETTLED'
  )),
  "billingCaseId" TEXT NOT NULL,
  "invoiceId" TEXT,
  "amountIrr" BIGINT NOT NULL CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  "state" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("state" IN ('PENDING', 'LEASED', 'POSTED', 'DEAD')),
  "attemptCount" INTEGER NOT NULL DEFAULT 0 CHECK ("attemptCount" >= 0),
  CHECK (
    ("state" = 'LEASED' AND "leaseToken" IS NOT NULL AND "leaseUntil" IS NOT NULL)
    OR ("state" <> 'LEASED' AND "leaseToken" IS NULL AND "leaseUntil" IS NULL)
  ),
  CHECK (
    ("state" = 'POSTED' AND "postedJournalId" IS NOT NULL)
    OR ("state" <> 'POSTED' AND "postedJournalId" IS NULL)
  ),
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseToken" TEXT,
  "leaseUntil" TIMESTAMP(3),
  "postedJournalId" TEXT,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FinancialPostingTask_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FinancialPostingTask_sourceEventKey_key" UNIQUE ("sourceEventKey"),
  CONSTRAINT "FinancialPostingTask_sourceType_sourceId_eventType_key" UNIQUE ("sourceType", "sourceId", "eventType"),
  CONSTRAINT "FinancialPostingTask_postedJournalId_fkey"
    FOREIGN KEY ("postedJournalId") REFERENCES "LedgerJournal" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "FinancialPostingTask_state_nextAttemptAt_createdAt_idx"
  ON "FinancialPostingTask"("state", "nextAttemptAt", "createdAt");
CREATE INDEX "FinancialPostingTask_billingCaseId_createdAt_idx"
  ON "FinancialPostingTask"("billingCaseId", "createdAt");
CREATE INDEX "FinancialPostingTask_invoiceId_createdAt_idx"
  ON "FinancialPostingTask"("invoiceId", "createdAt");

CREATE OR REPLACE FUNCTION reject_financial_posting_task_identity_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."sourceEventKey" IS DISTINCT FROM NEW."sourceEventKey"
    OR OLD."sourceType" IS DISTINCT FROM NEW."sourceType"
    OR OLD."sourceId" IS DISTINCT FROM NEW."sourceId"
    OR OLD."eventType" IS DISTINCT FROM NEW."eventType"
    OR OLD."billingCaseId" IS DISTINCT FROM NEW."billingCaseId"
    OR OLD."invoiceId" IS DISTINCT FROM NEW."invoiceId"
    OR OLD."amountIrr" IS DISTINCT FROM NEW."amountIrr"
    OR (OLD."state" = 'POSTED' AND NEW."state" <> 'POSTED')
    OR (OLD."postedJournalId" IS NOT NULL AND OLD."postedJournalId" IS DISTINCT FROM NEW."postedJournalId") THEN
    RAISE EXCEPTION 'FINANCIAL_POSTING_TASK_IDENTITY_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "FinancialPostingTask_identity_immutable"
BEFORE UPDATE ON "FinancialPostingTask"
FOR EACH ROW EXECUTE FUNCTION reject_financial_posting_task_identity_mutation();

CREATE OR REPLACE FUNCTION reject_financial_posting_task_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'FINANCIAL_POSTING_TASK_IMMUTABLE';
END;
$$;

CREATE TRIGGER "FinancialPostingTask_delete_immutable"
BEFORE DELETE ON "FinancialPostingTask"
FOR EACH ROW EXECUTE FUNCTION reject_financial_posting_task_delete();

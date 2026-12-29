CREATE TABLE "FinancialPostingTask" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "sourceEventKey" TEXT NOT NULL UNIQUE,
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
  "amountIrr" INTEGER NOT NULL CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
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
  "nextAttemptAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseToken" TEXT,
  "leaseUntil" DATETIME,
  "postedJournalId" TEXT,
  "lastError" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FinancialPostingTask_postedJournalId_fkey"
    FOREIGN KEY ("postedJournalId") REFERENCES "LedgerJournal" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "FinancialPostingTask_sourceType_sourceId_eventType_key"
    UNIQUE ("sourceType", "sourceId", "eventType")
);

CREATE INDEX "FinancialPostingTask_state_nextAttemptAt_createdAt_idx"
  ON "FinancialPostingTask"("state", "nextAttemptAt", "createdAt");
CREATE INDEX "FinancialPostingTask_billingCaseId_createdAt_idx"
  ON "FinancialPostingTask"("billingCaseId", "createdAt");
CREATE INDEX "FinancialPostingTask_invoiceId_createdAt_idx"
  ON "FinancialPostingTask"("invoiceId", "createdAt");

CREATE TRIGGER "FinancialPostingTask_identity_immutable"
BEFORE UPDATE OF "sourceEventKey", "sourceType", "sourceId", "eventType", "billingCaseId", "invoiceId", "amountIrr"
ON "FinancialPostingTask"
WHEN OLD."sourceEventKey" IS NOT NEW."sourceEventKey"
  OR OLD."sourceType" IS NOT NEW."sourceType"
  OR OLD."sourceId" IS NOT NEW."sourceId"
  OR OLD."eventType" IS NOT NEW."eventType"
  OR OLD."billingCaseId" IS NOT NEW."billingCaseId"
  OR OLD."invoiceId" IS NOT NEW."invoiceId"
  OR OLD."amountIrr" IS NOT NEW."amountIrr"
  OR (OLD."state" = 'POSTED' AND NEW."state" <> 'POSTED')
  OR (OLD."postedJournalId" IS NOT NULL AND OLD."postedJournalId" IS NOT NEW."postedJournalId")
BEGIN
  SELECT RAISE(ABORT, 'FINANCIAL_POSTING_TASK_IDENTITY_IMMUTABLE');
END;

CREATE TRIGGER "FinancialPostingTask_delete_immutable"
BEFORE DELETE ON "FinancialPostingTask"
BEGIN
  SELECT RAISE(ABORT, 'FINANCIAL_POSTING_TASK_IMMUTABLE');
END;

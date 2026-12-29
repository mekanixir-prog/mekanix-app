DROP TRIGGER IF EXISTS "LedgerOutboxEvent_production_failure_probe";
DROP TABLE IF EXISTS "PostingProductionFailureProbe";
DROP TABLE IF EXISTS "FinancialPostingTask";
DROP TABLE IF EXISTS "FinancialOutboxConsumerReceipt";
DROP TABLE IF EXISTS "LedgerOutboxEvent";
DROP TABLE IF EXISTS "LedgerJournalLine";
DROP TABLE IF EXISTS "LedgerJournal";
DROP TABLE IF EXISTS "FinancialPostingGuardRevision";
DROP TABLE IF EXISTS "LedgerAccount";
-- Only drops isolated test-owned tables.
DROP TABLE IF EXISTS "PostingTestOutbox";
DROP TABLE IF EXISTS "PostingTestLine";
DROP TABLE IF EXISTS "PostingTestHeader";
DROP TABLE IF EXISTS "PostingTestFailureProbe";

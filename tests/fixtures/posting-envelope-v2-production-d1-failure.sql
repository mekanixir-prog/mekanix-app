-- Test-only failure injection for the production D1 adapter harness.
-- This table and trigger are never part of application migrations.
CREATE TABLE IF NOT EXISTS "PostingProductionFailureProbe" (
  "eventKey" TEXT NOT NULL PRIMARY KEY
);
CREATE TRIGGER IF NOT EXISTS "LedgerOutboxEvent_production_failure_probe"
BEFORE INSERT ON "LedgerOutboxEvent"
WHEN EXISTS (
  SELECT 1 FROM "PostingProductionFailureProbe" p WHERE p."eventKey" = NEW."eventKey"
)
BEGIN SELECT RAISE(ABORT, 'INJECTED_PRODUCTION_OUTBOX_FAILURE'); END;

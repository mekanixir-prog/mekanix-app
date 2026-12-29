-- MEKANIX PostgreSQL financial ledger operational audit (READ ONLY)
--
-- PostgreSQL-specific: run against an isolated PostgreSQL staging clone with a read-only role.
-- Preserve output with database snapshot identifier and exact application SHA.
-- This script contains SELECT statements only. It never mutates money,
-- task state, account activation, journal evidence or Outbox delivery state.
--
-- Interpret PENDING/LEASED tasks in the context of the staging test run.
-- Any POSTED journal imbalance, posted-task mismatch, expired lease,
-- unexpected DEAD row, or DELIVERED event without a consumer receipt requires
-- investigation before release. Do not repair by editing posted evidence.

-- 1. Account and trusted-guard registry state.
SELECT 'LEDGER_ACCOUNT' AS record_type, status, COUNT(*) AS record_count
FROM "LedgerAccount"
GROUP BY status
UNION ALL
SELECT 'POSTING_GUARD_' || kind AS record_type, status, COUNT(*) AS record_count
FROM "FinancialPostingGuardRevision"
GROUP BY kind, status
ORDER BY record_type, status;

SELECT code, "normalSide", status
FROM "LedgerAccount"
ORDER BY code;

-- 2. Posted journals whose headers do not match their actual balanced lines.
WITH line_totals AS (
  SELECT
    "journalId",
    COUNT(*) AS actual_line_count,
    SUM(CASE WHEN side = 'DEBIT' THEN "amountIrr" ELSE 0 END) AS actual_debit_irr,
    SUM(CASE WHEN side = 'CREDIT' THEN "amountIrr" ELSE 0 END) AS actual_credit_irr
  FROM "LedgerJournalLine"
  GROUP BY "journalId"
)
SELECT
  j.id,
  j."sourceEventKey",
  j."eventType",
  j."sourceType",
  j."sourceId",
  j.currency,
  j."financialUnitStatus",
  j."debitTotalIrr",
  j."creditTotalIrr",
  COALESCE(t.actual_debit_irr, 0) AS actual_debit_irr,
  COALESCE(t.actual_credit_irr, 0) AS actual_credit_irr,
  j."lineCount",
  COALESCE(t.actual_line_count, 0) AS actual_line_count
FROM "LedgerJournal" j
LEFT JOIN line_totals t ON t."journalId" = j.id
WHERE j.status = 'POSTED'
  AND (
    j.currency <> 'IRR'
    OR j."financialUnitStatus" <> 'VERIFIED_IRR'
    OR j."debitTotalIrr" <> j."creditTotalIrr"
    OR j."debitTotalIrr" <> COALESCE(t.actual_debit_irr, 0)
    OR j."creditTotalIrr" <> COALESCE(t.actual_credit_irr, 0)
    OR j."lineCount" <> COALESCE(t.actual_line_count, 0)
  )
ORDER BY j."createdAt", j.id;

-- 3. Durable posting-task state counts.
SELECT state, COUNT(*) AS task_count
FROM "FinancialPostingTask"
GROUP BY state
ORDER BY state;

-- 4. Expired leases and POSTED tasks whose exact journal evidence is missing
-- or does not match the immutable task identity and amount.
SELECT
  t.id,
  t."sourceEventKey",
  t."eventType",
  t."sourceType",
  t."sourceId",
  t.state,
  t."attemptCount",
  t."leaseUntil",
  t."postedJournalId",
  j.status AS journal_status,
  j."sourceEventKey" AS journal_source_event_key,
  j."eventType" AS journal_event_type,
  j."sourceId" AS journal_source_id,
  j.currency AS journal_currency,
  j."debitTotalIrr",
  j."creditTotalIrr",
  t."amountIrr"
FROM "FinancialPostingTask" t
LEFT JOIN "LedgerJournal" j ON j.id = t."postedJournalId"
WHERE
  (t.state = 'LEASED' AND (t."leaseToken" IS NULL OR t."leaseUntil" IS NULL OR t."leaseUntil" <= CURRENT_TIMESTAMP))
  OR
  (t.state = 'POSTED' AND (
    j.id IS NULL
    OR j.status <> 'POSTED'
    OR j."sourceEventKey" <> t."sourceEventKey"
    OR j."eventType" <> t."eventType"
    OR j."sourceId" <> t."sourceId"
    OR j.currency <> 'IRR'
    OR j."debitTotalIrr" <> t."amountIrr"
    OR j."creditTotalIrr" <> t."amountIrr"
  ))
ORDER BY t."updatedAt", t.id;

-- 5. Outbox state counts and delivery evidence anomalies.
SELECT state, COUNT(*) AS event_count
FROM "LedgerOutboxEvent"
GROUP BY state
ORDER BY state;

SELECT
  e.id,
  e."eventKey",
  e.state,
  e."attemptCount",
  e."leaseUntil",
  e."deliveredAt",
  e."lastError",
  COUNT(r.id) AS consumer_receipt_count
FROM "LedgerOutboxEvent" e
LEFT JOIN "FinancialOutboxConsumerReceipt" r ON r."eventKey" = e."eventKey"
WHERE
  (e.state = 'LEASED' AND (e."leaseToken" IS NULL OR e."leaseUntil" IS NULL OR e."leaseUntil" <= CURRENT_TIMESTAMP))
  OR
  (e.state = 'DELIVERED' AND r.id IS NULL)
  OR
  (e.state = 'PENDING' AND r.id IS NOT NULL)
GROUP BY e.id, e."eventKey", e.state, e."attemptCount", e."leaseUntil", e."deliveredAt", e."lastError"
ORDER BY e."updatedAt", e.id;

SELECT
  r.id,
  r."eventKey",
  r."consumerName",
  r."payloadDigest",
  r."processedAt"
FROM "FinancialOutboxConsumerReceipt" r
LEFT JOIN "LedgerOutboxEvent" e ON e."eventKey" = r."eventKey"
WHERE e.id IS NULL
ORDER BY r."processedAt", r.id;

-- 6. Posted balance totals by account. These are control totals, not a payout
-- or beneficiary allocation. A normal-side balance is debit minus credit for
-- DEBIT accounts and credit minus debit for CREDIT accounts.
SELECT
  a.code,
  a.name,
  a."normalSide",
  a.status,
  COALESCE(SUM(CASE WHEN j.status = 'POSTED' AND l.side = 'DEBIT' THEN l."amountIrr" ELSE 0 END), 0) AS debit_total_irr,
  COALESCE(SUM(CASE WHEN j.status = 'POSTED' AND l.side = 'CREDIT' THEN l."amountIrr" ELSE 0 END), 0) AS credit_total_irr,
  CASE
    WHEN a."normalSide" = 'DEBIT'
      THEN COALESCE(SUM(CASE WHEN j.status = 'POSTED' AND l.side = 'DEBIT' THEN l."amountIrr" ELSE 0 END), 0)
         - COALESCE(SUM(CASE WHEN j.status = 'POSTED' AND l.side = 'CREDIT' THEN l."amountIrr" ELSE 0 END), 0)
    ELSE COALESCE(SUM(CASE WHEN j.status = 'POSTED' AND l.side = 'CREDIT' THEN l."amountIrr" ELSE 0 END), 0)
       - COALESCE(SUM(CASE WHEN j.status = 'POSTED' AND l.side = 'DEBIT' THEN l."amountIrr" ELSE 0 END), 0)
  END AS normal_side_balance_irr
FROM "LedgerAccount" a
LEFT JOIN "LedgerJournalLine" l ON l."accountCode" = a.code
LEFT JOIN "LedgerJournal" j ON j.id = l."journalId"
GROUP BY a.code, a.name, a."normalSide", a.status
ORDER BY a.code;

-- 7. Receipts and issued invoices with missing source journals. Pending tasks
-- may explain these rows; correlate by the immutable source key before action.
SELECT
  'PAYMENT_RECEIPT' AS source_type,
  r.id AS source_id,
  'mekanix:verified-receipt:' || r.id || ':v1' AS expected_source_event_key,
  t.state AS task_state,
  j.status AS journal_status
FROM "PaymentReceipt" r
LEFT JOIN "FinancialPostingTask" t
  ON t."sourceEventKey" = 'mekanix:verified-receipt:' || r.id || ':v1'
LEFT JOIN "LedgerJournal" j
  ON j."sourceEventKey" = 'mekanix:verified-receipt:' || r.id || ':v1'
WHERE j.id IS NULL
UNION ALL
SELECT
  'INVOICE_ISSUANCE' AS source_type,
  i.id AS source_id,
  'mekanix:invoice-issued:' || i.id || ':v1' AS expected_source_event_key,
  t.state AS task_state,
  j.status AS journal_status
FROM "Invoice" i
LEFT JOIN "FinancialPostingTask" t
  ON t."sourceEventKey" = 'mekanix:invoice-issued:' || i.id || ':v1'
LEFT JOIN "LedgerJournal" j
  ON j."sourceEventKey" = 'mekanix:invoice-issued:' || i.id || ':v1'
WHERE i."financialUnitStatus" = 'VERIFIED_IRR'
  AND i.currency = 'IRR'
  AND i.status IN ('SENT', 'APPROVED', 'OVERDUE', 'PAID', 'REFUNDED')
  AND j.id IS NULL
ORDER BY source_type, source_id;

-- No UPDATE, INSERT, DELETE, DDL, unit conversion or task replay is performed.

COMMIT;

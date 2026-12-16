-- MEKANIX legacy prepayment reconciliation worklist (READ ONLY)
--
-- Purpose:
--   Correlate legacy Job prepayment markers, the four legacy wallet rows,
--   invoice/payment links, and any prepay-purpose gateway attempts that can
--   be linked through Payment. This is a triage report, not a receipt verifier.
--
-- Safety:
--   SELECT-only. No financial amounts, customer/technician identifiers,
--   phone/card data, callback payloads, or mutable balance values are emitted.
--   Run first against an isolated staging clone with read-only credentials.
--   Preserve output with database snapshot identifier and exact application SHA.
--
-- Important source constraints:
--   * The legacy prepay simulator writer did not create PaymentGatewayLog rows.
--   * PaymentGatewayLog.referenceId is an external gateway reference, not a
--     Job foreign key. Never join it to Job.id.
--   * Gateway logs are associated to an invoice's Payment only through
--     Payment.gatewayLogId or PaymentGatewayLog.paymentId.
--   * A gateway status, local VERIFIED_IRR marker, or four wallet rows is not
--     independent proof of a provider receipt or customer-advance liability.
--
-- Output is identifiers, record-presence counts and statuses only. It never
-- promotes, repairs, reverses, allocates, or deletes historical records.

WITH evidence AS (
  SELECT
    j.id AS job_id,
    j.prepayPaid AS prepay_paid,
    j.prepayPaidAt AS prepay_paid_at,
    COALESCE(j.financialUnitStatus, '<NULL>') AS job_unit_status,
    (
      SELECT COUNT(*) FROM "WalletTransaction" wt
      WHERE wt.idempotencyKey = 'prepay:' || j.id || ':PREPAY'
    ) AS prepay_transaction_count,
    (
      SELECT COUNT(*) FROM "WalletTransaction" wt
      WHERE wt.idempotencyKey = 'prepay:' || j.id || ':COMMISSION'
    ) AS commission_transaction_count,
    (
      SELECT COUNT(*) FROM "WalletLedger" wl
      WHERE wl.idempotencyKey = 'prepay:' || j.id || ':LEDGER_HOLD'
    ) AS hold_ledger_count,
    (
      SELECT COUNT(*) FROM "WalletLedger" wl
      WHERE wl.idempotencyKey = 'prepay:' || j.id || ':LEDGER_COMMISSION'
    ) AS commission_ledger_count,
    (
      SELECT COUNT(*) FROM "WalletTransaction" wt
      WHERE wt.jobId = j.id
    ) AS all_job_wallet_transaction_count,
    (
      SELECT COUNT(*) FROM "WalletLedger" wl
      WHERE wl.referenceType = 'Job' AND wl.referenceId = j.id
    ) AS all_job_wallet_ledger_count,
    (
      SELECT COUNT(*) FROM "Invoice" i
      WHERE i.jobId = j.id
    ) AS invoice_count,
    (
      SELECT COUNT(*) FROM "Payment" p
      INNER JOIN "Invoice" i ON i.id = p.invoiceId
      WHERE i.jobId = j.id
    ) AS invoice_payment_count,
    (
      SELECT COUNT(*) FROM "PaymentGatewayLog" g
      INNER JOIN "Payment" p
        ON p.gatewayLogId = g.id OR g.paymentId = p.id
      INNER JOIN "Invoice" i ON i.id = p.invoiceId
      WHERE i.jobId = j.id AND g.purpose = 'prepay'
    ) AS invoice_linked_prepay_gateway_count,
    (
      SELECT COUNT(*) FROM "Wallet" w
      INNER JOIN "Technician" t ON t.id = j.technicianId
      WHERE w.technicianId = t.id
    ) AS technician_wallet_count
  FROM "Job" j
  WHERE
    j.prepayPaid = TRUE
    OR EXISTS (
      SELECT 1 FROM "WalletTransaction" wt
      WHERE wt.idempotencyKey IN (
        'prepay:' || j.id || ':PREPAY',
        'prepay:' || j.id || ':COMMISSION'
      )
    )
    OR EXISTS (
      SELECT 1 FROM "WalletLedger" wl
      WHERE wl.idempotencyKey IN (
        'prepay:' || j.id || ':LEDGER_HOLD',
        'prepay:' || j.id || ':LEDGER_COMMISSION'
      )
    )
    OR EXISTS (
      SELECT 1
      FROM "Invoice" i
      INNER JOIN "Payment" p ON p.invoiceId = i.id
      INNER JOIN "PaymentGatewayLog" g
        ON p.gatewayLogId = g.id OR g.paymentId = p.id
      WHERE i.jobId = j.id AND g.purpose = 'prepay'
    )
),
classified AS (
  SELECT
    evidence.*,
    CASE
      WHEN prepay_paid = TRUE
       AND prepay_transaction_count = 1
       AND commission_transaction_count = 1
       AND hold_ledger_count = 1
       AND commission_ledger_count = 1
        THEN 'LEGACY_MARKER_AND_FOUR_WALLET_ROWS_NO_RECEIPT_PROOF'
      WHEN prepay_paid = TRUE
        THEN 'LEGACY_MARKER_WITH_INCOMPLETE_WALLET_ROWS'
      WHEN prepay_transaction_count + commission_transaction_count
         + hold_ledger_count + commission_ledger_count > 0
        THEN 'ORPHAN_LEGACY_WALLET_ROWS_WITHOUT_JOB_MARKER'
      WHEN invoice_linked_prepay_gateway_count > 0
        THEN 'PREPAY_GATEWAY_ATTEMPT_LINKED_TO_INVOICE_PAYMENT'
      ELSE 'REQUIRES_MANUAL_CLASSIFICATION'
    END AS reconciliation_class
  FROM evidence
)
-- Aggregate work volume by class. This is not a financial balance report.
SELECT
  reconciliation_class,
  COUNT(*) AS job_count,
  SUM(invoice_count) AS linked_invoice_count,
  SUM(invoice_payment_count) AS linked_invoice_payment_count,
  SUM(invoice_linked_prepay_gateway_count) AS linked_prepay_gateway_count
FROM classified
GROUP BY reconciliation_class
ORDER BY reconciliation_class;

-- Capped, non-PII worklist. No amount, phone, card, callback, or user fields.
WITH evidence AS (
  SELECT
    j.id AS job_id,
    CASE WHEN j.prepayPaid = TRUE THEN 1 ELSE 0 END AS prepay_marker_present,
    CASE WHEN j.prepayPaidAt IS NOT NULL THEN 1 ELSE 0 END AS prepay_timestamp_present,
    COALESCE(j.financialUnitStatus, '<NULL>') AS job_unit_status,
    (SELECT COUNT(*) FROM "WalletTransaction" wt
      WHERE wt.idempotencyKey = 'prepay:' || j.id || ':PREPAY') AS prepay_transaction_count,
    (SELECT COUNT(*) FROM "WalletTransaction" wt
      WHERE wt.idempotencyKey = 'prepay:' || j.id || ':COMMISSION') AS commission_transaction_count,
    (SELECT COUNT(*) FROM "WalletLedger" wl
      WHERE wl.idempotencyKey = 'prepay:' || j.id || ':LEDGER_HOLD') AS hold_ledger_count,
    (SELECT COUNT(*) FROM "WalletLedger" wl
      WHERE wl.idempotencyKey = 'prepay:' || j.id || ':LEDGER_COMMISSION') AS commission_ledger_count,
    (SELECT COUNT(*) FROM "WalletTransaction" wt WHERE wt.jobId = j.id) AS all_job_wallet_transaction_count,
    (SELECT COUNT(*) FROM "WalletLedger" wl
      WHERE wl.referenceType = 'Job' AND wl.referenceId = j.id) AS all_job_wallet_ledger_count,
    (SELECT i.id FROM "Invoice" i WHERE i.jobId = j.id LIMIT 1) AS invoice_id,
    (SELECT p.id FROM "Payment" p
      INNER JOIN "Invoice" i ON i.id = p.invoiceId
      WHERE i.jobId = j.id LIMIT 1) AS invoice_payment_id,
    (SELECT COUNT(*) FROM "PaymentGatewayLog" g
      INNER JOIN "Payment" p ON p.gatewayLogId = g.id OR g.paymentId = p.id
      INNER JOIN "Invoice" i ON i.id = p.invoiceId
      WHERE i.jobId = j.id AND g.purpose = 'prepay') AS invoice_linked_prepay_gateway_count
  FROM "Job" j
  WHERE
    j.prepayPaid = TRUE
    OR EXISTS (SELECT 1 FROM "WalletTransaction" wt
      WHERE wt.idempotencyKey IN (
        'prepay:' || j.id || ':PREPAY',
        'prepay:' || j.id || ':COMMISSION'
      ))
    OR EXISTS (SELECT 1 FROM "WalletLedger" wl
      WHERE wl.idempotencyKey IN (
        'prepay:' || j.id || ':LEDGER_HOLD',
        'prepay:' || j.id || ':LEDGER_COMMISSION'
      ))
    OR EXISTS (
      SELECT 1 FROM "Invoice" i
      INNER JOIN "Payment" p ON p.invoiceId = i.id
      INNER JOIN "PaymentGatewayLog" g ON p.gatewayLogId = g.id OR g.paymentId = p.id
      WHERE i.jobId = j.id AND g.purpose = 'prepay'
    )
)
SELECT
  job_id,
  prepay_marker_present,
  prepay_timestamp_present,
  job_unit_status,
  prepay_transaction_count,
  commission_transaction_count,
  hold_ledger_count,
  commission_ledger_count,
  all_job_wallet_transaction_count,
  all_job_wallet_ledger_count,
  invoice_id,
  invoice_payment_id,
  invoice_linked_prepay_gateway_count
FROM evidence
ORDER BY job_id
LIMIT 1000;

-- Row-level evidence inventory for every job selected above. This exposes
-- record IDs and statuses so an authorized reviewer can correlate records,
-- while still withholding all monetary values and personal identifiers.
WITH target_jobs AS (
  SELECT j.id AS job_id
  FROM "Job" j
  WHERE
    j.prepayPaid = TRUE
    OR EXISTS (SELECT 1 FROM "WalletTransaction" wt
      WHERE wt.idempotencyKey IN (
        'prepay:' || j.id || ':PREPAY',
        'prepay:' || j.id || ':COMMISSION'
      ))
    OR EXISTS (SELECT 1 FROM "WalletLedger" wl
      WHERE wl.idempotencyKey IN (
        'prepay:' || j.id || ':LEDGER_HOLD',
        'prepay:' || j.id || ':LEDGER_COMMISSION'
      ))
    OR EXISTS (
      SELECT 1 FROM "Invoice" i
      INNER JOIN "Payment" p ON p.invoiceId = i.id
      INNER JOIN "PaymentGatewayLog" g ON p.gatewayLogId = g.id OR g.paymentId = p.id
      WHERE i.jobId = j.id AND g.purpose = 'prepay'
    )
)
SELECT
  tj.job_id,
  'JOB' AS record_family,
  j.id AS record_id,
  CASE WHEN j.prepayPaid = TRUE THEN 'PREPAY_MARKER_TRUE' ELSE 'PREPAY_MARKER_FALSE' END AS record_role,
  CASE WHEN j.prepayPaid = TRUE THEN 'MARKED' ELSE 'NOT_MARKED' END AS evidence_status,
  COALESCE(j.financialUnitStatus, '<NULL>') AS financial_unit_status,
  '<NOT_APPLICABLE>' AS currency,
  0 AS external_link_present,
  CASE WHEN j.prepayPaidAt IS NOT NULL THEN 1 ELSE 0 END AS local_timestamp_present
FROM target_jobs tj
INNER JOIN "Job" j ON j.id = tj.job_id

UNION ALL

SELECT
  tj.job_id,
  'WALLET_TRANSACTION' AS record_family,
  wt.id AS record_id,
  CASE
    WHEN wt.idempotencyKey = 'prepay:' || tj.job_id || ':PREPAY' THEN 'PREPAY'
    WHEN wt.idempotencyKey = 'prepay:' || tj.job_id || ':COMMISSION' THEN 'COMMISSION'
    ELSE 'OTHER_JOB_TRANSACTION'
  END AS record_role,
  CAST(wt.status AS TEXT) AS evidence_status,
  COALESCE(wt.financialUnitStatus, '<NULL>') AS financial_unit_status,
  '<NOT_APPLICABLE>' AS currency,
  CASE WHEN wt.jobId = tj.job_id THEN 1 ELSE 0 END AS external_link_present,
  0 AS local_timestamp_present
FROM target_jobs tj
INNER JOIN "WalletTransaction" wt
  ON wt.jobId = tj.job_id
  OR wt.idempotencyKey IN (
    'prepay:' || tj.job_id || ':PREPAY',
    'prepay:' || tj.job_id || ':COMMISSION'
  )

UNION ALL

SELECT
  tj.job_id,
  'WALLET_LEDGER' AS record_family,
  wl.id AS record_id,
  CASE
    WHEN wl.idempotencyKey = 'prepay:' || tj.job_id || ':LEDGER_HOLD' THEN 'LEDGER_HOLD'
    WHEN wl.idempotencyKey = 'prepay:' || tj.job_id || ':LEDGER_COMMISSION' THEN 'LEDGER_COMMISSION'
    ELSE 'OTHER_JOB_LEDGER'
  END AS record_role,
  CAST(wl.type AS TEXT) AS evidence_status,
  COALESCE(wl.financialUnitStatus, '<NULL>') AS financial_unit_status,
  '<NOT_APPLICABLE>' AS currency,
  CASE WHEN wl.referenceType = 'Job' AND wl.referenceId = tj.job_id THEN 1 ELSE 0 END AS external_link_present,
  0 AS local_timestamp_present
FROM target_jobs tj
INNER JOIN "WalletLedger" wl
  ON (wl.referenceType = 'Job' AND wl.referenceId = tj.job_id)
  OR wl.idempotencyKey IN (
    'prepay:' || tj.job_id || ':LEDGER_HOLD',
    'prepay:' || tj.job_id || ':LEDGER_COMMISSION'
  )

UNION ALL

SELECT
  tj.job_id,
  'INVOICE' AS record_family,
  i.id AS record_id,
  'JOB_INVOICE' AS record_role,
  CAST(i.status AS TEXT) AS evidence_status,
  COALESCE(i.financialUnitStatus, '<NULL>') AS financial_unit_status,
  COALESCE(i.currency, '<NULL>') AS currency,
  1 AS external_link_present,
  0 AS local_timestamp_present
FROM target_jobs tj
INNER JOIN "Invoice" i ON i.jobId = tj.job_id

UNION ALL

SELECT
  tj.job_id,
  'PAYMENT' AS record_family,
  p.id AS record_id,
  CASE WHEN p.gatewayLogId IS NOT NULL THEN 'INVOICE_PAYMENT_WITH_GATEWAY_LINK'
       ELSE 'INVOICE_PAYMENT_WITHOUT_GATEWAY_LINK' END AS record_role,
  CAST(p.status AS TEXT) AS evidence_status,
  COALESCE(p.financialUnitStatus, '<NULL>') AS financial_unit_status,
  COALESCE(p.currency, '<NULL>') AS currency,
  CASE WHEN p.gatewayLogId IS NOT NULL THEN 1 ELSE 0 END AS external_link_present,
  0 AS local_timestamp_present
FROM target_jobs tj
INNER JOIN "Invoice" i ON i.jobId = tj.job_id
INNER JOIN "Payment" p ON p.invoiceId = i.id

UNION ALL

SELECT
  tj.job_id,
  'GATEWAY_LOG' AS record_family,
  g.id AS record_id,
  'PREPAY_PURPOSE_GATEWAY_ATTEMPT' AS record_role,
  CAST(g.status AS TEXT) AS evidence_status,
  COALESCE(g.financialUnitStatus, '<NULL>') AS financial_unit_status,
  COALESCE(g.currency, '<NULL>') AS currency,
  1 AS external_link_present,
  CASE WHEN g.verifiedAt IS NOT NULL THEN 1 ELSE 0 END AS local_timestamp_present
FROM target_jobs tj
INNER JOIN "Invoice" i ON i.jobId = tj.job_id
INNER JOIN "Payment" p ON p.invoiceId = i.id
INNER JOIN "PaymentGatewayLog" g
  ON p.gatewayLogId = g.id OR g.paymentId = p.id
WHERE g.purpose = 'prepay'

ORDER BY job_id, record_family, record_id
LIMIT 5000;

-- Prepay-purpose gateway attempts that cannot be connected to an invoice
-- Payment through either supported Payment/GatewayLog link. The schema does
-- not provide a Job foreign key on PaymentGatewayLog; do not guess from the
-- external referenceId or userId. Resolve these with separately approved,
-- access-controlled provider evidence.
SELECT
  g.id AS gateway_log_id,
  g.status AS gateway_status,
  COALESCE(g.currency, '<NULL>') AS currency,
  COALESCE(g.financialUnitStatus, '<NULL>') AS financial_unit_status,
  CASE WHEN g.verifiedAt IS NOT NULL THEN 1 ELSE 0 END AS local_verified_timestamp_present,
  CASE WHEN g.paymentId IS NOT NULL THEN 1 ELSE 0 END AS payment_id_present
FROM "PaymentGatewayLog" g
WHERE g.purpose = 'prepay'
  AND NOT EXISTS (
    SELECT 1
    FROM "Payment" p
    INNER JOIN "Invoice" i ON i.id = p.invoiceId
    WHERE i.jobId IS NOT NULL
      AND (p.gatewayLogId = g.id OR g.paymentId = p.id)
  )
ORDER BY g.id
LIMIT 1000;

-- This report intentionally emits no monetary amounts. A separate
-- access-controlled evidence review may inspect amounts only after an
-- isolated snapshot and independent provider evidence are available.
-- No result in this report may be promoted to a receipt or customer advance
-- solely because a local status, timestamp, or matching wallet row exists.

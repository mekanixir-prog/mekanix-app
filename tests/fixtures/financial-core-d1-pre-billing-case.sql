-- Seed pre-existing invoice-linked receipt/advance evidence before the
-- BillingCase migration. The next migration must preserve and re-associate it.
INSERT INTO "PaymentGatewayLog" ("id") VALUES ('fin-core-backfill-gateway');
INSERT INTO "PaymentReceipt" (
  "id", "customerId", "invoiceId", "gatewayLogId", "purpose",
  "provider", "providerReceiptId", "sourceEventKey", "amountIrr",
  "currency", "verificationEvidenceHash", "verifiedAt"
) VALUES (
  'fin-core-backfill-receipt', 'fin-core-backfill-customer',
  'fin-core-backfill-invoice', 'fin-core-backfill-gateway', 'CUSTOMER_ADVANCE',
  'backfill-provider', 'backfill-provider-receipt', 'backfill-source-event',
  12000, 'IRR', 'sha256:backfill-evidence', CURRENT_TIMESTAMP
);
INSERT INTO "CustomerAdvance" ("id", "receiptId", "customerId", "invoiceId")
VALUES (
  'fin-core-backfill-advance', 'fin-core-backfill-receipt',
  'fin-core-backfill-customer', 'fin-core-backfill-invoice'
);

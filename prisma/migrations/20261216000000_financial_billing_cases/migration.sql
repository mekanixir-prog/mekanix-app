PRAGMA defer_foreign_keys=ON;

-- A BillingCase is the durable Job-level billing identity. It exists before
-- the final invoice and later links to that invoice without inventing one.
CREATE TABLE "BillingCase" (
  "id" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "invoiceId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BillingCase_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BillingCase_jobId_key" UNIQUE ("jobId"),
  CONSTRAINT "BillingCase_invoiceId_key" UNIQUE ("invoiceId"),
  CONSTRAINT "BillingCase_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BillingCase_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BillingCase_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "BillingCase_customerId_status_createdAt_idx" ON "BillingCase"("customerId", "status", "createdAt");

-- Preserve existing evidence by deriving the BillingCase from the receipt's
-- existing Invoice -> Job -> ServiceRequest -> Customer ownership chain.
INSERT INTO "BillingCase" ("id", "jobId", "customerId", "invoiceId", "status", "createdAt", "updatedAt")
SELECT 'billing_case_' || j."id", j."id", sr."customerId", i."id", 'INVOICED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Job" j
JOIN "ServiceRequest" sr ON sr."id" = j."requestId"
JOIN "Invoice" i ON i."jobId" = j."id"
WHERE EXISTS (SELECT 1 FROM "PaymentReceipt" pr WHERE pr."invoiceId" = i."id")
   OR EXISTS (SELECT 1 FROM "CustomerAdvance" ca WHERE ca."invoiceId" = i."id")
GROUP BY j."id", sr."customerId", i."id";

-- Receipt.invoiceId is nullable because a verified advance can be collected
-- before invoice issuance. Invoice-payment receipts still require an invoice.
CREATE TABLE "new_PaymentReceipt" (
  "id" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "billingCaseId" TEXT NOT NULL,
  "invoiceId" TEXT,
  "gatewayLogId" TEXT,
  "purpose" TEXT NOT NULL CHECK ("purpose" IN ('INVOICE_PAYMENT', 'CUSTOMER_ADVANCE')),
  "provider" TEXT NOT NULL,
  "providerReceiptId" TEXT NOT NULL,
  "sourceEventKey" TEXT NOT NULL,
  "amountIrr" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'IRR',
  "verificationEvidenceHash" TEXT NOT NULL,
  "verifiedAt" DATETIME NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentReceipt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentReceipt_amountIrr_check" CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  CONSTRAINT "PaymentReceipt_currency_check" CHECK ("currency" = 'IRR'),
  CONSTRAINT "PaymentReceipt_purpose_invoice_check" CHECK (("purpose" = 'CUSTOMER_ADVANCE' AND "invoiceId" IS NULL) OR ("purpose" = 'INVOICE_PAYMENT' AND "invoiceId" IS NOT NULL)),
  CONSTRAINT "PaymentReceipt_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PaymentReceipt_billingCaseId_fkey" FOREIGN KEY ("billingCaseId") REFERENCES "BillingCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PaymentReceipt_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PaymentReceipt_gatewayLogId_fkey" FOREIGN KEY ("gatewayLogId") REFERENCES "PaymentGatewayLog"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_PaymentReceipt" (
  "id", "customerId", "billingCaseId", "invoiceId", "gatewayLogId", "purpose",
  "provider", "providerReceiptId", "sourceEventKey", "amountIrr", "currency",
  "verificationEvidenceHash", "verifiedAt", "createdAt"
)
SELECT pr."id", pr."customerId", bc."id",
       CASE WHEN pr."purpose" = 'CUSTOMER_ADVANCE' THEN NULL ELSE pr."invoiceId" END,
       pr."gatewayLogId", pr."purpose", pr."provider", pr."providerReceiptId",
       pr."sourceEventKey", pr."amountIrr", pr."currency",
       pr."verificationEvidenceHash", pr."verifiedAt", pr."createdAt"
FROM "PaymentReceipt" pr
JOIN "BillingCase" bc ON bc."invoiceId" = pr."invoiceId";
DROP TABLE "PaymentReceipt";
ALTER TABLE "new_PaymentReceipt" RENAME TO "PaymentReceipt";
CREATE UNIQUE INDEX "PaymentReceipt_gatewayLogId_key" ON "PaymentReceipt"("gatewayLogId");
CREATE UNIQUE INDEX "PaymentReceipt_sourceEventKey_key" ON "PaymentReceipt"("sourceEventKey");
CREATE UNIQUE INDEX "PaymentReceipt_provider_providerReceiptId_key" ON "PaymentReceipt"("provider", "providerReceiptId");
CREATE INDEX "PaymentReceipt_customerId_createdAt_idx" ON "PaymentReceipt"("customerId", "createdAt");
CREATE INDEX "PaymentReceipt_billingCaseId_createdAt_idx" ON "PaymentReceipt"("billingCaseId", "createdAt");
CREATE INDEX "PaymentReceipt_invoiceId_purpose_createdAt_idx" ON "PaymentReceipt"("invoiceId", "purpose", "createdAt");

-- Customer advances remain attached to the BillingCase, not a not-yet-issued
-- invoice. Existing advance records are moved to that stable identity.
CREATE TABLE "new_CustomerAdvance" (
  "id" TEXT NOT NULL,
  "receiptId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "billingCaseId" TEXT NOT NULL,
  "invoiceId" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CustomerAdvance_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CustomerAdvance_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "PaymentReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CustomerAdvance_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CustomerAdvance_billingCaseId_fkey" FOREIGN KEY ("billingCaseId") REFERENCES "BillingCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CustomerAdvance_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_CustomerAdvance" ("id", "receiptId", "customerId", "billingCaseId", "invoiceId", "createdAt")
SELECT ca."id", ca."receiptId", ca."customerId", bc."id", NULL, ca."createdAt"
FROM "CustomerAdvance" ca
JOIN "BillingCase" bc ON bc."invoiceId" = ca."invoiceId";
DROP TABLE "CustomerAdvance";
ALTER TABLE "new_CustomerAdvance" RENAME TO "CustomerAdvance";
CREATE UNIQUE INDEX "CustomerAdvance_receiptId_key" ON "CustomerAdvance"("receiptId");
CREATE INDEX "CustomerAdvance_customerId_createdAt_idx" ON "CustomerAdvance"("customerId", "createdAt");
CREATE INDEX "CustomerAdvance_billingCaseId_createdAt_idx" ON "CustomerAdvance"("billingCaseId", "createdAt");
CREATE INDEX "CustomerAdvance_invoiceId_createdAt_idx" ON "CustomerAdvance"("invoiceId", "createdAt");

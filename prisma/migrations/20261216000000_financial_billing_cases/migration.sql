-- BillingCase is the durable Job-level billing identity. It exists before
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

-- Preserve existing invoice-linked evidence by deriving BillingCase from the
-- existing Invoice -> Job -> ServiceRequest -> Customer ownership chain.
INSERT INTO "BillingCase" ("id", "jobId", "customerId", "invoiceId", "status", "createdAt", "updatedAt")
SELECT 'billing_case_' || j."id", j."id", sr."customerId", i."id", 'INVOICED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Job" j
JOIN "ServiceRequest" sr ON sr."id" = j."requestId"
JOIN "Invoice" i ON i."jobId" = j."id"
WHERE EXISTS (SELECT 1 FROM "PaymentReceipt" pr WHERE pr."invoiceId" = i."id")
   OR EXISTS (SELECT 1 FROM "CustomerAdvance" ca WHERE ca."invoiceId" = i."id")
GROUP BY j."id", sr."customerId", i."id";

-- SQLite/D1 cannot change NOT NULL in place. Rebuild the financial evidence
-- tables as a dependency set so child rows are copied before old parents drop.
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

CREATE TABLE "new_CustomerAdvance" (
  "id" TEXT NOT NULL,
  "receiptId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "billingCaseId" TEXT NOT NULL,
  "invoiceId" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CustomerAdvance_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CustomerAdvance_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "new_PaymentReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CustomerAdvance_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CustomerAdvance_billingCaseId_fkey" FOREIGN KEY ("billingCaseId") REFERENCES "BillingCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CustomerAdvance_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "new_InvoicePaymentApplication" (
  "id" TEXT NOT NULL,
  "receiptId" TEXT NOT NULL,
  "invoiceId" TEXT NOT NULL,
  "amountIrr" INTEGER NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InvoicePaymentApplication_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "InvoicePaymentApplication_amountIrr_check" CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  CONSTRAINT "InvoicePaymentApplication_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "new_PaymentReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "InvoicePaymentApplication_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "new_AdvanceApplication" (
  "id" TEXT NOT NULL,
  "advanceId" TEXT NOT NULL,
  "invoiceId" TEXT NOT NULL,
  "amountIrr" INTEGER NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AdvanceApplication_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AdvanceApplication_amountIrr_check" CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  CONSTRAINT "AdvanceApplication_advanceId_fkey" FOREIGN KEY ("advanceId") REFERENCES "new_CustomerAdvance"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AdvanceApplication_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "new_AdvanceRefund" (
  "id" TEXT NOT NULL,
  "advanceId" TEXT NOT NULL,
  "amountIrr" INTEGER NOT NULL,
  "provider" TEXT,
  "providerRefundId" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "confirmationEvidenceHash" TEXT NOT NULL,
  "confirmedAt" DATETIME NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AdvanceRefund_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AdvanceRefund_amountIrr_check" CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  CONSTRAINT "AdvanceRefund_provider_identity_check" CHECK (("provider" IS NULL AND "providerRefundId" IS NULL) OR ("provider" IS NOT NULL AND length(trim("provider")) > 0 AND "providerRefundId" IS NOT NULL AND length(trim("providerRefundId")) > 0)),
  CONSTRAINT "AdvanceRefund_advanceId_fkey" FOREIGN KEY ("advanceId") REFERENCES "new_CustomerAdvance"("id") ON DELETE RESTRICT ON UPDATE CASCADE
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

INSERT INTO "new_CustomerAdvance" ("id", "receiptId", "customerId", "billingCaseId", "invoiceId", "createdAt")
SELECT ca."id", ca."receiptId", ca."customerId", bc."id", NULL, ca."createdAt"
FROM "CustomerAdvance" ca
JOIN "PaymentReceipt" pr ON pr."id" = ca."receiptId"
JOIN "BillingCase" bc ON bc."invoiceId" = pr."invoiceId";

-- Fail closed rather than silently dropping or cross-linking legacy evidence.
CREATE TABLE "_BillingCaseMigrationGuard" (
  "ok" INTEGER NOT NULL CHECK ("ok" = 1)
);
INSERT INTO "_BillingCaseMigrationGuard" ("ok")
SELECT CASE WHEN EXISTS (
  SELECT 1
  FROM "PaymentReceipt" pr
  JOIN "BillingCase" bc ON bc."invoiceId" = pr."invoiceId"
  WHERE pr."customerId" <> bc."customerId"
) THEN 0 ELSE 1 END;
INSERT INTO "_BillingCaseMigrationGuard" ("ok")
SELECT CASE WHEN EXISTS (
  SELECT 1
  FROM "CustomerAdvance" ca
  JOIN "PaymentReceipt" pr ON pr."id" = ca."receiptId"
  JOIN "BillingCase" bc ON bc."invoiceId" = pr."invoiceId"
  WHERE ca."customerId" <> pr."customerId"
     OR ca."invoiceId" <> bc."invoiceId"
     OR bc."customerId" <> ca."customerId"
) THEN 0 ELSE 1 END;
INSERT INTO "_BillingCaseMigrationGuard" ("ok")
SELECT CASE WHEN
  (SELECT COUNT(*) FROM "PaymentReceipt") = (SELECT COUNT(*) FROM "new_PaymentReceipt")
  AND (SELECT COUNT(*) FROM "CustomerAdvance") = (SELECT COUNT(*) FROM "new_CustomerAdvance")
  AND (SELECT COUNT(*) FROM "InvoicePaymentApplication") = (SELECT COUNT(*) FROM "new_InvoicePaymentApplication")
  AND (SELECT COUNT(*) FROM "AdvanceApplication") = (SELECT COUNT(*) FROM "new_AdvanceApplication")
  AND (SELECT COUNT(*) FROM "AdvanceRefund") = (SELECT COUNT(*) FROM "new_AdvanceRefund")
THEN 1 ELSE 0 END;
DROP TABLE "_BillingCaseMigrationGuard";

-- Drop old children before old parents. Their replacement tables already
-- contain the copied rows and point to the replacement parent tables.
DROP TABLE "AdvanceRefund";
DROP TABLE "AdvanceApplication";
DROP TABLE "InvoicePaymentApplication";
DROP TABLE "CustomerAdvance";
DROP TABLE "PaymentReceipt";

ALTER TABLE "new_PaymentReceipt" RENAME TO "PaymentReceipt";
ALTER TABLE "new_CustomerAdvance" RENAME TO "CustomerAdvance";
ALTER TABLE "new_InvoicePaymentApplication" RENAME TO "InvoicePaymentApplication";
ALTER TABLE "new_AdvanceApplication" RENAME TO "AdvanceApplication";
ALTER TABLE "new_AdvanceRefund" RENAME TO "AdvanceRefund";

CREATE UNIQUE INDEX "PaymentReceipt_gatewayLogId_key" ON "PaymentReceipt"("gatewayLogId");
CREATE UNIQUE INDEX "PaymentReceipt_sourceEventKey_key" ON "PaymentReceipt"("sourceEventKey");
CREATE UNIQUE INDEX "PaymentReceipt_provider_providerReceiptId_key" ON "PaymentReceipt"("provider", "providerReceiptId");
CREATE INDEX "PaymentReceipt_customerId_createdAt_idx" ON "PaymentReceipt"("customerId", "createdAt");
CREATE INDEX "PaymentReceipt_billingCaseId_createdAt_idx" ON "PaymentReceipt"("billingCaseId", "createdAt");
CREATE INDEX "PaymentReceipt_invoiceId_purpose_createdAt_idx" ON "PaymentReceipt"("invoiceId", "purpose", "createdAt");

CREATE UNIQUE INDEX "CustomerAdvance_receiptId_key" ON "CustomerAdvance"("receiptId");
CREATE INDEX "CustomerAdvance_customerId_createdAt_idx" ON "CustomerAdvance"("customerId", "createdAt");
CREATE INDEX "CustomerAdvance_billingCaseId_createdAt_idx" ON "CustomerAdvance"("billingCaseId", "createdAt");
CREATE INDEX "CustomerAdvance_invoiceId_createdAt_idx" ON "CustomerAdvance"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "InvoicePaymentApplication_idempotencyKey_key" ON "InvoicePaymentApplication"("idempotencyKey");
CREATE INDEX "InvoicePaymentApplication_receiptId_createdAt_idx" ON "InvoicePaymentApplication"("receiptId", "createdAt");
CREATE INDEX "InvoicePaymentApplication_invoiceId_createdAt_idx" ON "InvoicePaymentApplication"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "AdvanceApplication_idempotencyKey_key" ON "AdvanceApplication"("idempotencyKey");
CREATE INDEX "AdvanceApplication_advanceId_createdAt_idx" ON "AdvanceApplication"("advanceId", "createdAt");
CREATE INDEX "AdvanceApplication_invoiceId_createdAt_idx" ON "AdvanceApplication"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "AdvanceRefund_provider_providerRefundId_key" ON "AdvanceRefund"("provider", "providerRefundId");
CREATE UNIQUE INDEX "AdvanceRefund_idempotencyKey_key" ON "AdvanceRefund"("idempotencyKey");
CREATE INDEX "AdvanceRefund_advanceId_confirmedAt_idx" ON "AdvanceRefund"("advanceId", "confirmedAt");
) ELSE 1 END;
SELECT CASE WHEN EXISTS (
  SELECT 1
  FROM "CustomerAdvance" ca
  JOIN "PaymentReceipt" pr ON pr."id" = ca."receiptId"
  JOIN "BillingCase" bc ON bc."invoiceId" = pr."invoiceId"
  WHERE ca."customerId" <> pr."customerId"
     OR ca."invoiceId" <> bc."invoiceId"
     OR bc."customerId" <> ca."customerId"
) THEN json_extract('not-json', '

INSERT INTO "new_InvoicePaymentApplication" ("id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt")
SELECT "id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt"
FROM "InvoicePaymentApplication";

INSERT INTO "new_AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt")
SELECT "id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt"
FROM "AdvanceApplication";

INSERT INTO "new_AdvanceRefund" (
  "id", "advanceId", "amountIrr", "provider", "providerRefundId",
  "idempotencyKey", "confirmationEvidenceHash", "confirmedAt", "createdAt"
)
SELECT "id", "advanceId", "amountIrr", "provider", "providerRefundId",
       "idempotencyKey", "confirmationEvidenceHash", "confirmedAt", "createdAt"
FROM "AdvanceRefund";

-- Drop old children before old parents. Their replacement tables already
-- contain the copied rows and point to the replacement parent tables.
DROP TABLE "AdvanceRefund";
DROP TABLE "AdvanceApplication";
DROP TABLE "InvoicePaymentApplication";
DROP TABLE "CustomerAdvance";
DROP TABLE "PaymentReceipt";

ALTER TABLE "new_PaymentReceipt" RENAME TO "PaymentReceipt";
ALTER TABLE "new_CustomerAdvance" RENAME TO "CustomerAdvance";
ALTER TABLE "new_InvoicePaymentApplication" RENAME TO "InvoicePaymentApplication";
ALTER TABLE "new_AdvanceApplication" RENAME TO "AdvanceApplication";
ALTER TABLE "new_AdvanceRefund" RENAME TO "AdvanceRefund";

CREATE UNIQUE INDEX "PaymentReceipt_gatewayLogId_key" ON "PaymentReceipt"("gatewayLogId");
CREATE UNIQUE INDEX "PaymentReceipt_sourceEventKey_key" ON "PaymentReceipt"("sourceEventKey");
CREATE UNIQUE INDEX "PaymentReceipt_provider_providerReceiptId_key" ON "PaymentReceipt"("provider", "providerReceiptId");
CREATE INDEX "PaymentReceipt_customerId_createdAt_idx" ON "PaymentReceipt"("customerId", "createdAt");
CREATE INDEX "PaymentReceipt_billingCaseId_createdAt_idx" ON "PaymentReceipt"("billingCaseId", "createdAt");
CREATE INDEX "PaymentReceipt_invoiceId_purpose_createdAt_idx" ON "PaymentReceipt"("invoiceId", "purpose", "createdAt");

CREATE UNIQUE INDEX "CustomerAdvance_receiptId_key" ON "CustomerAdvance"("receiptId");
CREATE INDEX "CustomerAdvance_customerId_createdAt_idx" ON "CustomerAdvance"("customerId", "createdAt");
CREATE INDEX "CustomerAdvance_billingCaseId_createdAt_idx" ON "CustomerAdvance"("billingCaseId", "createdAt");
CREATE INDEX "CustomerAdvance_invoiceId_createdAt_idx" ON "CustomerAdvance"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "InvoicePaymentApplication_idempotencyKey_key" ON "InvoicePaymentApplication"("idempotencyKey");
CREATE INDEX "InvoicePaymentApplication_receiptId_createdAt_idx" ON "InvoicePaymentApplication"("receiptId", "createdAt");
CREATE INDEX "InvoicePaymentApplication_invoiceId_createdAt_idx" ON "InvoicePaymentApplication"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "AdvanceApplication_idempotencyKey_key" ON "AdvanceApplication"("idempotencyKey");
CREATE INDEX "AdvanceApplication_advanceId_createdAt_idx" ON "AdvanceApplication"("advanceId", "createdAt");
CREATE INDEX "AdvanceApplication_invoiceId_createdAt_idx" ON "AdvanceApplication"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "AdvanceRefund_provider_providerRefundId_key" ON "AdvanceRefund"("provider", "providerRefundId");
CREATE UNIQUE INDEX "AdvanceRefund_idempotencyKey_key" ON "AdvanceRefund"("idempotencyKey");
CREATE INDEX "AdvanceRefund_advanceId_confirmedAt_idx" ON "AdvanceRefund"("advanceId", "confirmedAt");
) ELSE 1 END;
SELECT CASE WHEN
  (SELECT COUNT(*) FROM "PaymentReceipt") = (SELECT COUNT(*) FROM "new_PaymentReceipt")
  AND (SELECT COUNT(*) FROM "CustomerAdvance") = (SELECT COUNT(*) FROM "new_CustomerAdvance")
  AND (SELECT COUNT(*) FROM "InvoicePaymentApplication") = (SELECT COUNT(*) FROM "new_InvoicePaymentApplication")
  AND (SELECT COUNT(*) FROM "AdvanceApplication") = (SELECT COUNT(*) FROM "new_AdvanceApplication")
  AND (SELECT COUNT(*) FROM "AdvanceRefund") = (SELECT COUNT(*) FROM "new_AdvanceRefund")
THEN 1 ELSE json_extract('not-json', '

INSERT INTO "new_InvoicePaymentApplication" ("id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt")
SELECT "id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt"
FROM "InvoicePaymentApplication";

INSERT INTO "new_AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt")
SELECT "id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt"
FROM "AdvanceApplication";

INSERT INTO "new_AdvanceRefund" (
  "id", "advanceId", "amountIrr", "provider", "providerRefundId",
  "idempotencyKey", "confirmationEvidenceHash", "confirmedAt", "createdAt"
)
SELECT "id", "advanceId", "amountIrr", "provider", "providerRefundId",
       "idempotencyKey", "confirmationEvidenceHash", "confirmedAt", "createdAt"
FROM "AdvanceRefund";

-- Drop old children before old parents. Their replacement tables already
-- contain the copied rows and point to the replacement parent tables.
DROP TABLE "AdvanceRefund";
DROP TABLE "AdvanceApplication";
DROP TABLE "InvoicePaymentApplication";
DROP TABLE "CustomerAdvance";
DROP TABLE "PaymentReceipt";

ALTER TABLE "new_PaymentReceipt" RENAME TO "PaymentReceipt";
ALTER TABLE "new_CustomerAdvance" RENAME TO "CustomerAdvance";
ALTER TABLE "new_InvoicePaymentApplication" RENAME TO "InvoicePaymentApplication";
ALTER TABLE "new_AdvanceApplication" RENAME TO "AdvanceApplication";
ALTER TABLE "new_AdvanceRefund" RENAME TO "AdvanceRefund";

CREATE UNIQUE INDEX "PaymentReceipt_gatewayLogId_key" ON "PaymentReceipt"("gatewayLogId");
CREATE UNIQUE INDEX "PaymentReceipt_sourceEventKey_key" ON "PaymentReceipt"("sourceEventKey");
CREATE UNIQUE INDEX "PaymentReceipt_provider_providerReceiptId_key" ON "PaymentReceipt"("provider", "providerReceiptId");
CREATE INDEX "PaymentReceipt_customerId_createdAt_idx" ON "PaymentReceipt"("customerId", "createdAt");
CREATE INDEX "PaymentReceipt_billingCaseId_createdAt_idx" ON "PaymentReceipt"("billingCaseId", "createdAt");
CREATE INDEX "PaymentReceipt_invoiceId_purpose_createdAt_idx" ON "PaymentReceipt"("invoiceId", "purpose", "createdAt");

CREATE UNIQUE INDEX "CustomerAdvance_receiptId_key" ON "CustomerAdvance"("receiptId");
CREATE INDEX "CustomerAdvance_customerId_createdAt_idx" ON "CustomerAdvance"("customerId", "createdAt");
CREATE INDEX "CustomerAdvance_billingCaseId_createdAt_idx" ON "CustomerAdvance"("billingCaseId", "createdAt");
CREATE INDEX "CustomerAdvance_invoiceId_createdAt_idx" ON "CustomerAdvance"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "InvoicePaymentApplication_idempotencyKey_key" ON "InvoicePaymentApplication"("idempotencyKey");
CREATE INDEX "InvoicePaymentApplication_receiptId_createdAt_idx" ON "InvoicePaymentApplication"("receiptId", "createdAt");
CREATE INDEX "InvoicePaymentApplication_invoiceId_createdAt_idx" ON "InvoicePaymentApplication"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "AdvanceApplication_idempotencyKey_key" ON "AdvanceApplication"("idempotencyKey");
CREATE INDEX "AdvanceApplication_advanceId_createdAt_idx" ON "AdvanceApplication"("advanceId", "createdAt");
CREATE INDEX "AdvanceApplication_invoiceId_createdAt_idx" ON "AdvanceApplication"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "AdvanceRefund_provider_providerRefundId_key" ON "AdvanceRefund"("provider", "providerRefundId");
CREATE UNIQUE INDEX "AdvanceRefund_idempotencyKey_key" ON "AdvanceRefund"("idempotencyKey");
CREATE INDEX "AdvanceRefund_advanceId_confirmedAt_idx" ON "AdvanceRefund"("advanceId", "confirmedAt");
) END;

INSERT INTO "new_InvoicePaymentApplication" ("id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt")
SELECT "id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt"
FROM "InvoicePaymentApplication";

INSERT INTO "new_AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt")
SELECT "id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt"
FROM "AdvanceApplication";

INSERT INTO "new_AdvanceRefund" (
  "id", "advanceId", "amountIrr", "provider", "providerRefundId",
  "idempotencyKey", "confirmationEvidenceHash", "confirmedAt", "createdAt"
)
SELECT "id", "advanceId", "amountIrr", "provider", "providerRefundId",
       "idempotencyKey", "confirmationEvidenceHash", "confirmedAt", "createdAt"
FROM "AdvanceRefund";

-- Drop old children before old parents. Their replacement tables already
-- contain the copied rows and point to the replacement parent tables.
DROP TABLE "AdvanceRefund";
DROP TABLE "AdvanceApplication";
DROP TABLE "InvoicePaymentApplication";
DROP TABLE "CustomerAdvance";
DROP TABLE "PaymentReceipt";

ALTER TABLE "new_PaymentReceipt" RENAME TO "PaymentReceipt";
ALTER TABLE "new_CustomerAdvance" RENAME TO "CustomerAdvance";
ALTER TABLE "new_InvoicePaymentApplication" RENAME TO "InvoicePaymentApplication";
ALTER TABLE "new_AdvanceApplication" RENAME TO "AdvanceApplication";
ALTER TABLE "new_AdvanceRefund" RENAME TO "AdvanceRefund";

CREATE UNIQUE INDEX "PaymentReceipt_gatewayLogId_key" ON "PaymentReceipt"("gatewayLogId");
CREATE UNIQUE INDEX "PaymentReceipt_sourceEventKey_key" ON "PaymentReceipt"("sourceEventKey");
CREATE UNIQUE INDEX "PaymentReceipt_provider_providerReceiptId_key" ON "PaymentReceipt"("provider", "providerReceiptId");
CREATE INDEX "PaymentReceipt_customerId_createdAt_idx" ON "PaymentReceipt"("customerId", "createdAt");
CREATE INDEX "PaymentReceipt_billingCaseId_createdAt_idx" ON "PaymentReceipt"("billingCaseId", "createdAt");
CREATE INDEX "PaymentReceipt_invoiceId_purpose_createdAt_idx" ON "PaymentReceipt"("invoiceId", "purpose", "createdAt");

CREATE UNIQUE INDEX "CustomerAdvance_receiptId_key" ON "CustomerAdvance"("receiptId");
CREATE INDEX "CustomerAdvance_customerId_createdAt_idx" ON "CustomerAdvance"("customerId", "createdAt");
CREATE INDEX "CustomerAdvance_billingCaseId_createdAt_idx" ON "CustomerAdvance"("billingCaseId", "createdAt");
CREATE INDEX "CustomerAdvance_invoiceId_createdAt_idx" ON "CustomerAdvance"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "InvoicePaymentApplication_idempotencyKey_key" ON "InvoicePaymentApplication"("idempotencyKey");
CREATE INDEX "InvoicePaymentApplication_receiptId_createdAt_idx" ON "InvoicePaymentApplication"("receiptId", "createdAt");
CREATE INDEX "InvoicePaymentApplication_invoiceId_createdAt_idx" ON "InvoicePaymentApplication"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "AdvanceApplication_idempotencyKey_key" ON "AdvanceApplication"("idempotencyKey");
CREATE INDEX "AdvanceApplication_advanceId_createdAt_idx" ON "AdvanceApplication"("advanceId", "createdAt");
CREATE INDEX "AdvanceApplication_invoiceId_createdAt_idx" ON "AdvanceApplication"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "AdvanceRefund_provider_providerRefundId_key" ON "AdvanceRefund"("provider", "providerRefundId");
CREATE UNIQUE INDEX "AdvanceRefund_idempotencyKey_key" ON "AdvanceRefund"("idempotencyKey");
CREATE INDEX "AdvanceRefund_advanceId_confirmedAt_idx" ON "AdvanceRefund"("advanceId", "confirmedAt");

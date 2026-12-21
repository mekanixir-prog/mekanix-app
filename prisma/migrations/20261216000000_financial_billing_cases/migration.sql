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
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CustomerAdvance_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CustomerAdvance_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "new_PaymentReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CustomerAdvance_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CustomerAdvance_billingCaseId_fkey" FOREIGN KEY ("billingCaseId") REFERENCES "BillingCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE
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
SELECT pr."id", pr."customerId",
       CASE WHEN pr."customerId" = bc."customerId" THEN bc."id" ELSE NULL END,
       CASE WHEN pr."purpose" = 'CUSTOMER_ADVANCE' THEN NULL ELSE pr."invoiceId" END,
       pr."gatewayLogId", pr."purpose", pr."provider", pr."providerReceiptId",
       pr."sourceEventKey", pr."amountIrr", pr."currency",
       pr."verificationEvidenceHash", pr."verifiedAt", pr."createdAt"
FROM "PaymentReceipt" pr
LEFT JOIN "BillingCase" bc ON bc."invoiceId" = pr."invoiceId";

INSERT INTO "new_CustomerAdvance" ("id", "receiptId", "customerId", "billingCaseId", "createdAt")
SELECT ca."id", ca."receiptId", ca."customerId",
       CASE WHEN ca."customerId" = pr."customerId"
                  AND ca."invoiceId" = bc."invoiceId"
                  AND bc."customerId" = ca."customerId"
            THEN bc."id" ELSE NULL END,
       ca."createdAt"
FROM "CustomerAdvance" ca
LEFT JOIN "PaymentReceipt" pr ON pr."id" = ca."receiptId"
LEFT JOIN "BillingCase" bc ON bc."invoiceId" = pr."invoiceId";

-- Validate legacy application-to-receipt/invoice ownership before copying.
-- A malformed historical application must stop the migration, not be silently
-- carried into the new BillingCase model.
SELECT CASE WHEN
  EXISTS (
    SELECT 1
    FROM "InvoicePaymentApplication" ipa
    JOIN "PaymentReceipt" pr ON pr."id" = ipa."receiptId"
    LEFT JOIN "BillingCase" bc ON bc."invoiceId" = ipa."invoiceId"
    WHERE pr."purpose" <> 'INVOICE_PAYMENT'
       OR pr."invoiceId" <> ipa."invoiceId"
       OR bc."id" IS NULL
       OR bc."customerId" <> pr."customerId"
  )
  OR EXISTS (
    SELECT 1
    FROM "AdvanceApplication" aa
    JOIN "CustomerAdvance" ca ON ca."id" = aa."advanceId"
    JOIN "PaymentReceipt" pr ON pr."id" = ca."receiptId"
    LEFT JOIN "BillingCase" bc ON bc."invoiceId" = ca."invoiceId"
    WHERE pr."purpose" <> 'CUSTOMER_ADVANCE'
       OR ca."customerId" <> pr."customerId"
       OR bc."id" IS NULL
       OR bc."customerId" <> ca."customerId"
       OR ca."invoiceId" <> aa."invoiceId"
  )
THEN json_extract('not-json', '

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

CREATE UNIQUE INDEX "InvoicePaymentApplication_idempotencyKey_key" ON "InvoicePaymentApplication"("idempotencyKey");
CREATE INDEX "InvoicePaymentApplication_receiptId_createdAt_idx" ON "InvoicePaymentApplication"("receiptId", "createdAt");
CREATE INDEX "InvoicePaymentApplication_invoiceId_createdAt_idx" ON "InvoicePaymentApplication"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "AdvanceApplication_idempotencyKey_key" ON "AdvanceApplication"("idempotencyKey");
CREATE INDEX "AdvanceApplication_advanceId_createdAt_idx" ON "AdvanceApplication"("advanceId", "createdAt");
CREATE INDEX "AdvanceApplication_invoiceId_createdAt_idx" ON "AdvanceApplication"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "AdvanceRefund_provider_providerRefundId_key" ON "AdvanceRefund"("provider", "providerRefundId");
CREATE UNIQUE INDEX "AdvanceRefund_idempotencyKey_key" ON "AdvanceRefund"("idempotencyKey");
CREATE INDEX "AdvanceRefund_advanceId_confirmedAt_idx" ON "AdvanceRefund"("advanceId", "confirmedAt");


-- Enforce cross-row ownership and same-case rules at the database boundary.
-- Application checks are still required for amount caps and concurrency, but
-- no caller can attach a receipt/application to another customer's case.
CREATE TRIGGER "BillingCase_invoice_link_guard"
BEFORE UPDATE OF "jobId", "customerId", "invoiceId" ON "BillingCase"
WHEN NEW."jobId" <> OLD."jobId"
  OR NEW."customerId" <> OLD."customerId"
  OR (OLD."invoiceId" IS NOT NULL AND NEW."invoiceId" IS NOT OLD."invoiceId")
  OR (NEW."invoiceId" IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "Invoice" i
    JOIN "Job" j ON j."id" = i."jobId"
    JOIN "ServiceRequest" sr ON sr."id" = j."requestId"
    WHERE i."id" = NEW."invoiceId"
      AND i."jobId" = NEW."jobId"
      AND sr."customerId" = NEW."customerId"
  ))
BEGIN
  SELECT RAISE(ABORT, 'BILLING_CASE_INVOICE_LINK_CONFLICT');
END;

CREATE TRIGGER "PaymentReceipt_case_integrity_insert"
BEFORE INSERT ON "PaymentReceipt"
WHEN NOT EXISTS (
  SELECT 1 FROM "BillingCase" bc
  WHERE bc."id" = NEW."billingCaseId"
    AND bc."customerId" = NEW."customerId"
    AND (
      (NEW."purpose" = 'CUSTOMER_ADVANCE' AND NEW."invoiceId" IS NULL)
      OR
      (NEW."purpose" = 'INVOICE_PAYMENT' AND NEW."invoiceId" = bc."invoiceId")
    )
)
BEGIN
  SELECT RAISE(ABORT, 'PAYMENT_RECEIPT_BILLING_CASE_MISMATCH');
END;

CREATE TRIGGER "CustomerAdvance_case_integrity_insert"
BEFORE INSERT ON "CustomerAdvance"
WHEN NOT EXISTS (
  SELECT 1 FROM "PaymentReceipt" pr
  WHERE pr."id" = NEW."receiptId"
    AND pr."purpose" = 'CUSTOMER_ADVANCE'
    AND pr."customerId" = NEW."customerId"
    AND pr."billingCaseId" = NEW."billingCaseId"
)
BEGIN
  SELECT RAISE(ABORT, 'CUSTOMER_ADVANCE_SOURCE_RECEIPT_MISMATCH');
END;

CREATE TRIGGER "InvoicePaymentApplication_case_integrity_insert"
BEFORE INSERT ON "InvoicePaymentApplication"
WHEN NOT EXISTS (
  SELECT 1
  FROM "PaymentReceipt" pr
  JOIN "BillingCase" bc ON bc."id" = pr."billingCaseId"
  WHERE pr."id" = NEW."receiptId"
    AND pr."purpose" = 'INVOICE_PAYMENT'
    AND pr."invoiceId" = NEW."invoiceId"
    AND bc."invoiceId" = NEW."invoiceId"
)
BEGIN
  SELECT RAISE(ABORT, 'INVOICE_PAYMENT_APPLICATION_CASE_MISMATCH');
END;

CREATE TRIGGER "AdvanceApplication_case_integrity_insert"
BEFORE INSERT ON "AdvanceApplication"
WHEN NOT EXISTS (
  SELECT 1
  FROM "CustomerAdvance" ca
  JOIN "BillingCase" bc ON bc."id" = ca."billingCaseId"
  WHERE ca."id" = NEW."advanceId"
    AND bc."invoiceId" = NEW."invoiceId"
)
BEGIN
  SELECT RAISE(ABORT, 'ADVANCE_APPLICATION_CASE_MISMATCH');
END;

-- Verified receipts, advances, applications and confirmed refunds are
-- append-only evidence. Corrections must be represented by compensating rows.
CREATE TRIGGER "PaymentReceipt_immutable_update"
BEFORE UPDATE ON "PaymentReceipt"
BEGIN
  SELECT RAISE(ABORT, 'PAYMENT_RECEIPT_IMMUTABLE');
END;
CREATE TRIGGER "PaymentReceipt_immutable_delete"
BEFORE DELETE ON "PaymentReceipt"
BEGIN
  SELECT RAISE(ABORT, 'PAYMENT_RECEIPT_IMMUTABLE');
END;
CREATE TRIGGER "CustomerAdvance_immutable_update"
BEFORE UPDATE ON "CustomerAdvance"
BEGIN
  SELECT RAISE(ABORT, 'CUSTOMER_ADVANCE_IMMUTABLE');
END;
CREATE TRIGGER "CustomerAdvance_immutable_delete"
BEFORE DELETE ON "CustomerAdvance"
BEGIN
  SELECT RAISE(ABORT, 'CUSTOMER_ADVANCE_IMMUTABLE');
END;
CREATE TRIGGER "InvoicePaymentApplication_immutable_update"
BEFORE UPDATE ON "InvoicePaymentApplication"
BEGIN
  SELECT RAISE(ABORT, 'INVOICE_PAYMENT_APPLICATION_IMMUTABLE');
END;
CREATE TRIGGER "InvoicePaymentApplication_immutable_delete"
BEFORE DELETE ON "InvoicePaymentApplication"
BEGIN
  SELECT RAISE(ABORT, 'INVOICE_PAYMENT_APPLICATION_IMMUTABLE');
END;
CREATE TRIGGER "AdvanceApplication_immutable_update"
BEFORE UPDATE ON "AdvanceApplication"
BEGIN
  SELECT RAISE(ABORT, 'ADVANCE_APPLICATION_IMMUTABLE');
END;
CREATE TRIGGER "AdvanceApplication_immutable_delete"
BEFORE DELETE ON "AdvanceApplication"
BEGIN
  SELECT RAISE(ABORT, 'ADVANCE_APPLICATION_IMMUTABLE');
END;
CREATE TRIGGER "AdvanceRefund_immutable_update"
BEFORE UPDATE ON "AdvanceRefund"
BEGIN
  SELECT RAISE(ABORT, 'ADVANCE_REFUND_IMMUTABLE');
END;
CREATE TRIGGER "AdvanceRefund_immutable_delete"
BEFORE DELETE ON "AdvanceRefund"
BEGIN
  SELECT RAISE(ABORT, 'ADVANCE_REFUND_IMMUTABLE');
END;
) ELSE 1 END;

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

CREATE UNIQUE INDEX "InvoicePaymentApplication_idempotencyKey_key" ON "InvoicePaymentApplication"("idempotencyKey");
CREATE INDEX "InvoicePaymentApplication_receiptId_createdAt_idx" ON "InvoicePaymentApplication"("receiptId", "createdAt");
CREATE INDEX "InvoicePaymentApplication_invoiceId_createdAt_idx" ON "InvoicePaymentApplication"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "AdvanceApplication_idempotencyKey_key" ON "AdvanceApplication"("idempotencyKey");
CREATE INDEX "AdvanceApplication_advanceId_createdAt_idx" ON "AdvanceApplication"("advanceId", "createdAt");
CREATE INDEX "AdvanceApplication_invoiceId_createdAt_idx" ON "AdvanceApplication"("invoiceId", "createdAt");

CREATE UNIQUE INDEX "AdvanceRefund_provider_providerRefundId_key" ON "AdvanceRefund"("provider", "providerRefundId");
CREATE UNIQUE INDEX "AdvanceRefund_idempotencyKey_key" ON "AdvanceRefund"("idempotencyKey");
CREATE INDEX "AdvanceRefund_advanceId_confirmedAt_idx" ON "AdvanceRefund"("advanceId", "confirmedAt");


-- Enforce cross-row ownership and same-case rules at the database boundary.
-- Application checks are still required for amount caps and concurrency, but
-- no caller can attach a receipt/application to another customer's case.
CREATE TRIGGER "BillingCase_invoice_link_guard"
BEFORE UPDATE OF "jobId", "customerId", "invoiceId" ON "BillingCase"
WHEN NEW."jobId" <> OLD."jobId"
  OR NEW."customerId" <> OLD."customerId"
  OR (OLD."invoiceId" IS NOT NULL AND NEW."invoiceId" IS NOT OLD."invoiceId")
  OR (NEW."invoiceId" IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "Invoice" i
    JOIN "Job" j ON j."id" = i."jobId"
    JOIN "ServiceRequest" sr ON sr."id" = j."requestId"
    WHERE i."id" = NEW."invoiceId"
      AND i."jobId" = NEW."jobId"
      AND sr."customerId" = NEW."customerId"
  ))
BEGIN
  SELECT RAISE(ABORT, 'BILLING_CASE_INVOICE_LINK_CONFLICT');
END;

CREATE TRIGGER "PaymentReceipt_case_integrity_insert"
BEFORE INSERT ON "PaymentReceipt"
WHEN NOT EXISTS (
  SELECT 1 FROM "BillingCase" bc
  WHERE bc."id" = NEW."billingCaseId"
    AND bc."customerId" = NEW."customerId"
    AND (
      (NEW."purpose" = 'CUSTOMER_ADVANCE' AND NEW."invoiceId" IS NULL)
      OR
      (NEW."purpose" = 'INVOICE_PAYMENT' AND NEW."invoiceId" = bc."invoiceId")
    )
)
BEGIN
  SELECT RAISE(ABORT, 'PAYMENT_RECEIPT_BILLING_CASE_MISMATCH');
END;

CREATE TRIGGER "CustomerAdvance_case_integrity_insert"
BEFORE INSERT ON "CustomerAdvance"
WHEN NOT EXISTS (
  SELECT 1 FROM "PaymentReceipt" pr
  WHERE pr."id" = NEW."receiptId"
    AND pr."purpose" = 'CUSTOMER_ADVANCE'
    AND pr."customerId" = NEW."customerId"
    AND pr."billingCaseId" = NEW."billingCaseId"
)
BEGIN
  SELECT RAISE(ABORT, 'CUSTOMER_ADVANCE_SOURCE_RECEIPT_MISMATCH');
END;

CREATE TRIGGER "InvoicePaymentApplication_case_integrity_insert"
BEFORE INSERT ON "InvoicePaymentApplication"
WHEN NOT EXISTS (
  SELECT 1
  FROM "PaymentReceipt" pr
  JOIN "BillingCase" bc ON bc."id" = pr."billingCaseId"
  WHERE pr."id" = NEW."receiptId"
    AND pr."purpose" = 'INVOICE_PAYMENT'
    AND pr."invoiceId" = NEW."invoiceId"
    AND bc."invoiceId" = NEW."invoiceId"
)
BEGIN
  SELECT RAISE(ABORT, 'INVOICE_PAYMENT_APPLICATION_CASE_MISMATCH');
END;

CREATE TRIGGER "AdvanceApplication_case_integrity_insert"
BEFORE INSERT ON "AdvanceApplication"
WHEN NOT EXISTS (
  SELECT 1
  FROM "CustomerAdvance" ca
  JOIN "BillingCase" bc ON bc."id" = ca."billingCaseId"
  WHERE ca."id" = NEW."advanceId"
    AND bc."invoiceId" = NEW."invoiceId"
)
BEGIN
  SELECT RAISE(ABORT, 'ADVANCE_APPLICATION_CASE_MISMATCH');
END;

-- Verified receipts, advances, applications and confirmed refunds are
-- append-only evidence. Corrections must be represented by compensating rows.
CREATE TRIGGER "PaymentReceipt_immutable_update"
BEFORE UPDATE ON "PaymentReceipt"
BEGIN
  SELECT RAISE(ABORT, 'PAYMENT_RECEIPT_IMMUTABLE');
END;
CREATE TRIGGER "PaymentReceipt_immutable_delete"
BEFORE DELETE ON "PaymentReceipt"
BEGIN
  SELECT RAISE(ABORT, 'PAYMENT_RECEIPT_IMMUTABLE');
END;
CREATE TRIGGER "CustomerAdvance_immutable_update"
BEFORE UPDATE ON "CustomerAdvance"
BEGIN
  SELECT RAISE(ABORT, 'CUSTOMER_ADVANCE_IMMUTABLE');
END;
CREATE TRIGGER "CustomerAdvance_immutable_delete"
BEFORE DELETE ON "CustomerAdvance"
BEGIN
  SELECT RAISE(ABORT, 'CUSTOMER_ADVANCE_IMMUTABLE');
END;
CREATE TRIGGER "InvoicePaymentApplication_immutable_update"
BEFORE UPDATE ON "InvoicePaymentApplication"
BEGIN
  SELECT RAISE(ABORT, 'INVOICE_PAYMENT_APPLICATION_IMMUTABLE');
END;
CREATE TRIGGER "InvoicePaymentApplication_immutable_delete"
BEFORE DELETE ON "InvoicePaymentApplication"
BEGIN
  SELECT RAISE(ABORT, 'INVOICE_PAYMENT_APPLICATION_IMMUTABLE');
END;
CREATE TRIGGER "AdvanceApplication_immutable_update"
BEFORE UPDATE ON "AdvanceApplication"
BEGIN
  SELECT RAISE(ABORT, 'ADVANCE_APPLICATION_IMMUTABLE');
END;
CREATE TRIGGER "AdvanceApplication_immutable_delete"
BEFORE DELETE ON "AdvanceApplication"
BEGIN
  SELECT RAISE(ABORT, 'ADVANCE_APPLICATION_IMMUTABLE');
END;
CREATE TRIGGER "AdvanceRefund_immutable_update"
BEFORE UPDATE ON "AdvanceRefund"
BEGIN
  SELECT RAISE(ABORT, 'ADVANCE_REFUND_IMMUTABLE');
END;
CREATE TRIGGER "AdvanceRefund_immutable_delete"
BEFORE DELETE ON "AdvanceRefund"
BEGIN
  SELECT RAISE(ABORT, 'ADVANCE_REFUND_IMMUTABLE');
END;


CREATE TRIGGER "BillingCase_owner_guard_insert"
BEFORE INSERT ON "BillingCase"
WHEN NOT EXISTS (
  SELECT 1
  FROM "Job" j
  JOIN "ServiceRequest" sr ON sr."id" = j."requestId"
  WHERE j."id" = NEW."jobId"
    AND sr."customerId" = NEW."customerId"
    AND (
      NEW."invoiceId" IS NULL
      OR EXISTS (
        SELECT 1
        FROM "Invoice" i
        JOIN "Job" ij ON ij."id" = i."jobId"
        JOIN "ServiceRequest" isr ON isr."id" = ij."requestId"
        WHERE i."id" = NEW."invoiceId"
          AND i."jobId" = NEW."jobId"
          AND isr."customerId" = NEW."customerId"
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'BILLING_CASE_JOB_OWNER_MISMATCH');
END;

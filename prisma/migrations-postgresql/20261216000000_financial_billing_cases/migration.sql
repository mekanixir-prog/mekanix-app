CREATE TABLE "BillingCase" (
  "id" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "invoiceId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BillingCase_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BillingCase_jobId_key" UNIQUE ("jobId"),
  CONSTRAINT "BillingCase_invoiceId_key" UNIQUE ("invoiceId"),
  CONSTRAINT "BillingCase_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BillingCase_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BillingCase_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "BillingCase_customerId_status_createdAt_idx" ON "BillingCase"("customerId", "status", "createdAt");

INSERT INTO "BillingCase" ("id", "jobId", "customerId", "invoiceId", "status", "createdAt", "updatedAt")
SELECT 'billing_case_' || j."id", j."id", sr."customerId", i."id", 'INVOICED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Job" j
JOIN "ServiceRequest" sr ON sr."id" = j."requestId"
JOIN "Invoice" i ON i."jobId" = j."id"
GROUP BY j."id", sr."customerId", i."id";

ALTER TABLE "PaymentReceipt" ADD COLUMN "billingCaseId" TEXT;
UPDATE "PaymentReceipt" pr
SET "billingCaseId" = bc."id",
    "invoiceId" = CASE WHEN pr."purpose" = 'CUSTOMER_ADVANCE' THEN NULL ELSE pr."invoiceId" END
FROM "Invoice" i
JOIN "BillingCase" bc ON bc."invoiceId" = i."id"
WHERE pr."invoiceId" = i."id";
ALTER TABLE "PaymentReceipt" ALTER COLUMN "billingCaseId" SET NOT NULL;
ALTER TABLE "PaymentReceipt" ALTER COLUMN "invoiceId" DROP NOT NULL;
ALTER TABLE "PaymentReceipt" ADD CONSTRAINT "PaymentReceipt_billingCaseId_fkey"
  FOREIGN KEY ("billingCaseId") REFERENCES "BillingCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentReceipt" ADD CONSTRAINT "PaymentReceipt_purpose_invoice_check"
  CHECK (("purpose" = 'CUSTOMER_ADVANCE' AND "invoiceId" IS NULL) OR ("purpose" = 'INVOICE_PAYMENT' AND "invoiceId" IS NOT NULL));
CREATE INDEX "PaymentReceipt_billingCaseId_createdAt_idx" ON "PaymentReceipt"("billingCaseId", "createdAt");

DO $billing_case_validation$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "PaymentReceipt" pr
    JOIN "BillingCase" bc ON bc."id" = pr."billingCaseId"
    WHERE pr."customerId" <> bc."customerId"
  ) THEN
    RAISE EXCEPTION 'BILLING_CASE_RECEIPT_CUSTOMER_MISMATCH';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM "CustomerAdvance" ca
    JOIN "PaymentReceipt" pr ON pr."id" = ca."receiptId"
    JOIN "BillingCase" bc ON bc."id" = pr."billingCaseId"
    WHERE pr."purpose" <> 'CUSTOMER_ADVANCE'
       OR ca."customerId" <> pr."customerId"
       OR ca."invoiceId" <> bc."invoiceId"
       OR bc."customerId" <> ca."customerId"
  ) THEN
    RAISE EXCEPTION 'BILLING_CASE_ADVANCE_SOURCE_MISMATCH';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM "InvoicePaymentApplication" ipa
    JOIN "PaymentReceipt" pr ON pr."id" = ipa."receiptId"
    LEFT JOIN "BillingCase" bc ON bc."id" = pr."billingCaseId"
    WHERE pr."purpose" <> 'INVOICE_PAYMENT'
       OR pr."invoiceId" <> ipa."invoiceId"
       OR bc."invoiceId" <> ipa."invoiceId"
       OR pr."customerId" <> bc."customerId"
  ) THEN
    RAISE EXCEPTION 'BILLING_CASE_INVOICE_APPLICATION_MISMATCH';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM "AdvanceApplication" aa
    JOIN "CustomerAdvance" ca ON ca."id" = aa."advanceId"
    JOIN "PaymentReceipt" pr ON pr."id" = ca."receiptId"
    LEFT JOIN "BillingCase" bc ON bc."id" = pr."billingCaseId"
    WHERE pr."purpose" <> 'CUSTOMER_ADVANCE'
       OR ca."customerId" <> pr."customerId"
       OR bc."invoiceId" <> aa."invoiceId"
       OR ca."invoiceId" <> aa."invoiceId"
  ) THEN
    RAISE EXCEPTION 'BILLING_CASE_ADVANCE_APPLICATION_MISMATCH';
  END IF;
END
$billing_case_validation$;

ALTER TABLE "CustomerAdvance" ADD COLUMN "billingCaseId" TEXT;
UPDATE "CustomerAdvance" ca
SET "billingCaseId" = pr."billingCaseId"
FROM "PaymentReceipt" pr
WHERE pr."id" = ca."receiptId";
ALTER TABLE "CustomerAdvance" ALTER COLUMN "billingCaseId" SET NOT NULL;
ALTER TABLE "CustomerAdvance" DROP COLUMN "invoiceId";
ALTER TABLE "CustomerAdvance" ADD CONSTRAINT "CustomerAdvance_billingCaseId_fkey"
  FOREIGN KEY ("billingCaseId") REFERENCES "BillingCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "CustomerAdvance_billingCaseId_createdAt_idx" ON "CustomerAdvance"("billingCaseId", "createdAt");


-- Enforce cross-row ownership and same-case rules at the database boundary.
CREATE OR REPLACE FUNCTION enforce_billing_case_invoice_link() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."jobId" <> OLD."jobId"
     OR NEW."customerId" <> OLD."customerId"
     OR (OLD."invoiceId" IS NOT NULL AND NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId")
     OR (
       NEW."invoiceId" IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
         FROM "Invoice" i
         JOIN "Job" j ON j."id" = i."jobId"
         JOIN "ServiceRequest" sr ON sr."id" = j."requestId"
         WHERE i."id" = NEW."invoiceId"
           AND i."jobId" = NEW."jobId"
           AND sr."customerId" = NEW."customerId"
       )
     ) THEN
    RAISE EXCEPTION 'BILLING_CASE_INVOICE_LINK_CONFLICT';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "BillingCase_invoice_link_guard"
BEFORE UPDATE OF "jobId", "customerId", "invoiceId" ON "BillingCase"
FOR EACH ROW EXECUTE FUNCTION enforce_billing_case_invoice_link();

CREATE OR REPLACE FUNCTION enforce_payment_receipt_case() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "BillingCase" bc
    WHERE bc."id" = NEW."billingCaseId"
      AND bc."customerId" = NEW."customerId"
      AND (
        (NEW."purpose" = 'CUSTOMER_ADVANCE' AND NEW."invoiceId" IS NULL)
        OR
        (NEW."purpose" = 'INVOICE_PAYMENT' AND NEW."invoiceId" = bc."invoiceId")
      )
  ) THEN
    RAISE EXCEPTION 'PAYMENT_RECEIPT_BILLING_CASE_MISMATCH';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "PaymentReceipt_case_integrity_insert"
BEFORE INSERT ON "PaymentReceipt"
FOR EACH ROW EXECUTE FUNCTION enforce_payment_receipt_case();

CREATE OR REPLACE FUNCTION enforce_customer_advance_source_receipt() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "PaymentReceipt" pr
    WHERE pr."id" = NEW."receiptId"
      AND pr."purpose" = 'CUSTOMER_ADVANCE'
      AND pr."customerId" = NEW."customerId"
      AND pr."billingCaseId" = NEW."billingCaseId"
  ) THEN
    RAISE EXCEPTION 'CUSTOMER_ADVANCE_SOURCE_RECEIPT_MISMATCH';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "CustomerAdvance_case_integrity_insert"
BEFORE INSERT ON "CustomerAdvance"
FOR EACH ROW EXECUTE FUNCTION enforce_customer_advance_source_receipt();

CREATE OR REPLACE FUNCTION enforce_invoice_payment_application_case() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "PaymentReceipt" pr
    JOIN "BillingCase" bc ON bc."id" = pr."billingCaseId"
    WHERE pr."id" = NEW."receiptId"
      AND pr."purpose" = 'INVOICE_PAYMENT'
      AND pr."invoiceId" = NEW."invoiceId"
      AND bc."invoiceId" = NEW."invoiceId"
  ) THEN
    RAISE EXCEPTION 'INVOICE_PAYMENT_APPLICATION_CASE_MISMATCH';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "InvoicePaymentApplication_case_integrity_insert"
BEFORE INSERT ON "InvoicePaymentApplication"
FOR EACH ROW EXECUTE FUNCTION enforce_invoice_payment_application_case();

CREATE OR REPLACE FUNCTION enforce_advance_application_case() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "CustomerAdvance" ca
    JOIN "BillingCase" bc ON bc."id" = ca."billingCaseId"
    WHERE ca."id" = NEW."advanceId"
      AND bc."invoiceId" = NEW."invoiceId"
  ) THEN
    RAISE EXCEPTION 'ADVANCE_APPLICATION_CASE_MISMATCH';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "AdvanceApplication_case_integrity_insert"
BEFORE INSERT ON "AdvanceApplication"
FOR EACH ROW EXECUTE FUNCTION enforce_advance_application_case();

-- Verified receipts, advances, applications and confirmed refunds are
-- append-only evidence. Corrections must be represented by compensating rows.
CREATE OR REPLACE FUNCTION reject_immutable_financial_evidence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is immutable', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER "PaymentReceipt_immutable"
BEFORE UPDATE OR DELETE ON "PaymentReceipt"
FOR EACH ROW EXECUTE FUNCTION reject_immutable_financial_evidence();
CREATE TRIGGER "CustomerAdvance_immutable"
BEFORE UPDATE OR DELETE ON "CustomerAdvance"
FOR EACH ROW EXECUTE FUNCTION reject_immutable_financial_evidence();
CREATE TRIGGER "InvoicePaymentApplication_immutable"
BEFORE UPDATE OR DELETE ON "InvoicePaymentApplication"
FOR EACH ROW EXECUTE FUNCTION reject_immutable_financial_evidence();
CREATE TRIGGER "AdvanceApplication_immutable"
BEFORE UPDATE OR DELETE ON "AdvanceApplication"
FOR EACH ROW EXECUTE FUNCTION reject_immutable_financial_evidence();
CREATE TRIGGER "AdvanceRefund_immutable"
BEFORE UPDATE OR DELETE ON "AdvanceRefund"
FOR EACH ROW EXECUTE FUNCTION reject_immutable_financial_evidence();


CREATE OR REPLACE FUNCTION enforce_billing_case_owner_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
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
  ) THEN
    RAISE EXCEPTION 'BILLING_CASE_JOB_OWNER_MISMATCH';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "BillingCase_owner_guard_insert"
BEFORE INSERT ON "BillingCase"
FOR EACH ROW EXECUTE FUNCTION enforce_billing_case_owner_insert();

CREATE TRIGGER "BillingCase_immutable_delete"
BEFORE DELETE ON "BillingCase"
FOR EACH ROW EXECUTE FUNCTION reject_immutable_financial_evidence();

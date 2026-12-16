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
WHERE EXISTS (SELECT 1 FROM "PaymentReceipt" pr WHERE pr."invoiceId" = i."id")
   OR EXISTS (SELECT 1 FROM "CustomerAdvance" ca WHERE ca."invoiceId" = i."id")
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
    WHERE ca."customerId" <> pr."customerId"
       OR ca."invoiceId" <> bc."invoiceId"
       OR bc."customerId" <> ca."customerId"
  ) THEN
    RAISE EXCEPTION 'BILLING_CASE_ADVANCE_SOURCE_MISMATCH';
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
ALTER TABLE "CustomerAdvance" ALTER COLUMN "invoiceId" DROP NOT NULL;
ALTER TABLE "CustomerAdvance" ADD CONSTRAINT "CustomerAdvance_billingCaseId_fkey"
  FOREIGN KEY ("billingCaseId") REFERENCES "BillingCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "CustomerAdvance_billingCaseId_createdAt_idx" ON "CustomerAdvance"("billingCaseId", "createdAt");

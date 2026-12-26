-- First-class immutable payment-attempt identity. Legacy PaymentGatewayLog rows are untouched.
CREATE TABLE "PaymentAttempt" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestFingerprint" TEXT NOT NULL,
  "payerUserId" TEXT NOT NULL,
  "billingCaseId" TEXT NOT NULL,
  "invoiceId" TEXT,
  "activeInvoiceId" TEXT,
  "purpose" "ReceiptPurpose" NOT NULL,
  "provider" TEXT NOT NULL DEFAULT 'ZARINPAL',
  "status" TEXT NOT NULL DEFAULT 'CREATED',
  "amountIrr" BIGINT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'IRR',
  "financialUnitStatus" TEXT NOT NULL DEFAULT 'VERIFIED_IRR',
  "providerAuthority" TEXT,
  "providerReferenceId" TEXT,
  "verificationEvidenceHash" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "callbackReceivedAt" TIMESTAMP(3),
  "verifiedAt" TIMESTAMP(3),
  "failureCode" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentAttempt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentAttempt_amountIrr_check" CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  CONSTRAINT "PaymentAttempt_currency_check" CHECK ("currency" = 'IRR'),
  CONSTRAINT "PaymentAttempt_financialUnitStatus_check" CHECK ("financialUnitStatus" = 'VERIFIED_IRR'),
  CONSTRAINT "PaymentAttempt_provider_check" CHECK ("provider" = 'ZARINPAL'),
  CONSTRAINT "PaymentAttempt_status_check" CHECK ("status" IN ('CREATED','INITIATION_PENDING','REDIRECT_READY','CALLBACK_RECEIVED','VERIFYING','VERIFIED','INITIATION_FAILED','VERIFICATION_FAILED','EXPIRED','CANCELLED','REVIEW_REQUIRED')),
  CONSTRAINT "PaymentAttempt_requestFingerprint_check" CHECK (length("requestFingerprint") = 71),
  CONSTRAINT "PaymentAttempt_invoice_purpose_check" CHECK (("purpose" = 'INVOICE_PAYMENT' AND "invoiceId" IS NOT NULL) OR ("purpose" = 'CUSTOMER_ADVANCE' AND "invoiceId" IS NULL)),
  CONSTRAINT "PaymentAttempt_active_invoice_check" CHECK ("activeInvoiceId" IS NULL OR ("purpose" = 'INVOICE_PAYMENT' AND "activeInvoiceId" = "invoiceId")),
  CONSTRAINT "PaymentAttempt_payerUserId_fkey" FOREIGN KEY ("payerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PaymentAttempt_billingCaseId_fkey" FOREIGN KEY ("billingCaseId") REFERENCES "BillingCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PaymentAttempt_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PaymentAttempt_orderId_key" ON "PaymentAttempt"("orderId");
CREATE UNIQUE INDEX "PaymentAttempt_idempotencyKey_key" ON "PaymentAttempt"("idempotencyKey");
CREATE UNIQUE INDEX "PaymentAttempt_activeInvoiceId_key" ON "PaymentAttempt"("activeInvoiceId");
CREATE UNIQUE INDEX "PaymentAttempt_providerAuthority_key" ON "PaymentAttempt"("providerAuthority");
CREATE UNIQUE INDEX "PaymentAttempt_provider_providerReferenceId_key" ON "PaymentAttempt"("provider", "providerReferenceId");
CREATE INDEX "PaymentAttempt_payerUserId_status_createdAt_idx" ON "PaymentAttempt"("payerUserId", "status", "createdAt");
CREATE INDEX "PaymentAttempt_billingCaseId_createdAt_idx" ON "PaymentAttempt"("billingCaseId", "createdAt");
CREATE INDEX "PaymentAttempt_invoiceId_status_createdAt_idx" ON "PaymentAttempt"("invoiceId", "status", "createdAt");

ALTER TABLE "PaymentReceipt" ADD COLUMN "paymentAttemptId" TEXT;
ALTER TABLE "PaymentReceipt" ADD CONSTRAINT "PaymentReceipt_paymentAttemptId_fkey"
  FOREIGN KEY ("paymentAttemptId") REFERENCES "PaymentAttempt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "PaymentReceipt_paymentAttemptId_key" ON "PaymentReceipt"("paymentAttemptId");

CREATE OR REPLACE FUNCTION enforce_payment_attempt_case() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "BillingCase" bc
    JOIN "Customer" c ON c."id" = bc."customerId"
    LEFT JOIN "Invoice" i ON i."id" = NEW."invoiceId"
    WHERE bc."id" = NEW."billingCaseId"
      AND c."userId" = NEW."payerUserId"
      AND (
        (NEW."purpose" = 'CUSTOMER_ADVANCE' AND NEW."invoiceId" IS NULL)
        OR
        (NEW."purpose" = 'INVOICE_PAYMENT' AND NEW."invoiceId" = bc."invoiceId" AND i."jobId" = bc."jobId")
      )
  ) THEN
    RAISE EXCEPTION 'PAYMENT_ATTEMPT_BILLING_CASE_MISMATCH';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "PaymentAttempt_case_integrity_insert"
BEFORE INSERT ON "PaymentAttempt"
FOR EACH ROW EXECUTE FUNCTION enforce_payment_attempt_case();

CREATE OR REPLACE FUNCTION enforce_payment_attempt_identity_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD."activeInvoiceId" IS NOT NULL AND NEW."activeInvoiceId" IS NULL AND NEW."status" NOT IN ('VERIFIED', 'INITIATION_FAILED', 'CANCELLED', 'EXPIRED'))
     OR (OLD."status" = 'VERIFIED' AND NEW."activeInvoiceId" IS NOT NULL) THEN
    RAISE EXCEPTION 'PAYMENT_ATTEMPT_ACTIVE_SLOT_LIFECYCLE';
  END IF;
  IF NEW."orderId" IS DISTINCT FROM OLD."orderId"
     OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
     OR NEW."requestFingerprint" IS DISTINCT FROM OLD."requestFingerprint"
     OR NEW."payerUserId" IS DISTINCT FROM OLD."payerUserId"
     OR NEW."billingCaseId" IS DISTINCT FROM OLD."billingCaseId"
     OR NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId"
     OR NEW."purpose" IS DISTINCT FROM OLD."purpose"
     OR NEW."provider" IS DISTINCT FROM OLD."provider"
     OR NEW."amountIrr" IS DISTINCT FROM OLD."amountIrr"
     OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."financialUnitStatus" IS DISTINCT FROM OLD."financialUnitStatus"
     OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt"
     OR (OLD."providerAuthority" IS NOT NULL AND NEW."providerAuthority" IS DISTINCT FROM OLD."providerAuthority")
     OR (OLD."providerReferenceId" IS NOT NULL AND NEW."providerReferenceId" IS DISTINCT FROM OLD."providerReferenceId")
     OR (OLD."verificationEvidenceHash" IS NOT NULL AND NEW."verificationEvidenceHash" IS DISTINCT FROM OLD."verificationEvidenceHash")
     OR (OLD."verifiedAt" IS NOT NULL AND NEW."verifiedAt" IS DISTINCT FROM OLD."verifiedAt")
     OR (OLD."status" = 'VERIFIED' AND NEW."status" <> 'VERIFIED') THEN
    RAISE EXCEPTION 'PAYMENT_ATTEMPT_IDENTITY_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "PaymentAttempt_identity_immutable"
BEFORE UPDATE ON "PaymentAttempt"
FOR EACH ROW EXECUTE FUNCTION enforce_payment_attempt_identity_immutable();

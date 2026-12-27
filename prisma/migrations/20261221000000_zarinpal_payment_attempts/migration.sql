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
  "purpose" TEXT NOT NULL CHECK ("purpose" IN ('INVOICE_PAYMENT', 'CUSTOMER_ADVANCE')),
  "provider" TEXT NOT NULL DEFAULT 'ZARINPAL' CHECK ("provider" = 'ZARINPAL'),
  "status" TEXT NOT NULL DEFAULT 'CREATED' CHECK ("status" IN ('CREATED','INITIATION_PENDING','REDIRECT_READY','CALLBACK_RECEIVED','VERIFYING','VERIFIED','INITIATION_FAILED','VERIFICATION_FAILED','EXPIRED','CANCELLED','REVIEW_REQUIRED')),
  "amountIrr" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'IRR' CHECK ("currency" = 'IRR'),
  "financialUnitStatus" TEXT NOT NULL DEFAULT 'VERIFIED_IRR' CHECK ("financialUnitStatus" = 'VERIFIED_IRR'),
  "providerAuthority" TEXT,
  "providerReferenceId" TEXT,
  "verificationEvidenceHash" TEXT,
  "expiresAt" DATETIME NOT NULL,
  "callbackReceivedAt" DATETIME,
  "verifiedAt" DATETIME,
  "failureCode" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentAttempt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentAttempt_amountIrr_check" CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  CONSTRAINT "PaymentAttempt_requestFingerprint_check" CHECK (length(trim("requestFingerprint")) = 71),
  CONSTRAINT "PaymentAttempt_orderId_nonempty_check" CHECK (length(trim("orderId")) > 0),
  CONSTRAINT "PaymentAttempt_idempotencyKey_nonempty_check" CHECK (length(trim("idempotencyKey")) > 0),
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

ALTER TABLE "PaymentReceipt" ADD COLUMN "paymentAttemptId" TEXT REFERENCES "PaymentAttempt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "PaymentReceipt_paymentAttemptId_key" ON "PaymentReceipt"("paymentAttemptId");

CREATE TRIGGER "PaymentAttempt_case_integrity_insert"
BEFORE INSERT ON "PaymentAttempt"
WHEN NOT EXISTS (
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
)
BEGIN
  SELECT RAISE(ABORT, 'PAYMENT_ATTEMPT_BILLING_CASE_MISMATCH');
END;

CREATE TRIGGER "PaymentAttempt_identity_immutable"
BEFORE UPDATE OF "orderId", "idempotencyKey", "requestFingerprint", "payerUserId", "billingCaseId", "invoiceId", "purpose", "provider", "amountIrr", "currency", "financialUnitStatus", "expiresAt"
ON "PaymentAttempt"
BEGIN
  SELECT RAISE(ABORT, 'PAYMENT_ATTEMPT_IDENTITY_IMMUTABLE');
END;

CREATE TRIGGER "PaymentAttempt_provider_evidence_immutable"
BEFORE UPDATE OF "providerAuthority", "providerReferenceId", "verificationEvidenceHash", "verifiedAt", "status"
ON "PaymentAttempt"
WHEN
  (OLD."providerAuthority" IS NOT NULL AND NEW."providerAuthority" IS NOT OLD."providerAuthority")
  OR (OLD."providerReferenceId" IS NOT NULL AND NEW."providerReferenceId" IS NOT OLD."providerReferenceId")
  OR (OLD."verificationEvidenceHash" IS NOT NULL AND NEW."verificationEvidenceHash" IS NOT OLD."verificationEvidenceHash")
  OR (OLD."verifiedAt" IS NOT NULL AND NEW."verifiedAt" IS NOT OLD."verifiedAt")
  OR (OLD."status" = 'VERIFIED' AND NEW."status" <> 'VERIFIED')
BEGIN
  SELECT RAISE(ABORT, 'PAYMENT_ATTEMPT_PROVIDER_EVIDENCE_IMMUTABLE');
END;

CREATE TRIGGER "PaymentAttempt_active_slot_lifecycle"
BEFORE UPDATE OF "activeInvoiceId" ON "PaymentAttempt"
WHEN
  (OLD."activeInvoiceId" IS NOT NULL AND NEW."activeInvoiceId" IS NULL AND NEW."status" NOT IN ('VERIFIED', 'INITIATION_FAILED', 'CANCELLED', 'EXPIRED'))
  OR (OLD."status" = 'VERIFIED' AND NEW."activeInvoiceId" IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'PAYMENT_ATTEMPT_ACTIVE_SLOT_LIFECYCLE');
END;

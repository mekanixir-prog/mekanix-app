CREATE TYPE "ReceiptPurpose" AS ENUM ('INVOICE_PAYMENT', 'CUSTOMER_ADVANCE');

CREATE TABLE "PaymentReceipt" (
  "id" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "invoiceId" TEXT NOT NULL,
  "gatewayLogId" TEXT,
  "purpose" "ReceiptPurpose" NOT NULL,
  "provider" TEXT NOT NULL,
  "providerReceiptId" TEXT NOT NULL,
  "sourceEventKey" TEXT NOT NULL,
  "amountIrr" BIGINT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'IRR',
  "verificationEvidenceHash" TEXT NOT NULL,
  "verifiedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentReceipt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentReceipt_amountIrr_check" CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  CONSTRAINT "PaymentReceipt_currency_check" CHECK ("currency" = 'IRR'),
  CONSTRAINT "PaymentReceipt_provider_nonempty_check" CHECK (length(btrim("provider")) > 0),
  CONSTRAINT "PaymentReceipt_providerReceiptId_nonempty_check" CHECK (length(btrim("providerReceiptId")) > 0),
  CONSTRAINT "PaymentReceipt_sourceEventKey_nonempty_check" CHECK (length(btrim("sourceEventKey")) > 0),
  CONSTRAINT "PaymentReceipt_verificationEvidenceHash_nonempty_check" CHECK (length(btrim("verificationEvidenceHash")) > 0),
  CONSTRAINT "PaymentReceipt_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PaymentReceipt_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "PaymentReceipt_gatewayLogId_fkey" FOREIGN KEY ("gatewayLogId") REFERENCES "PaymentGatewayLog"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PaymentReceipt_gatewayLogId_key" ON "PaymentReceipt"("gatewayLogId");
CREATE UNIQUE INDEX "PaymentReceipt_sourceEventKey_key" ON "PaymentReceipt"("sourceEventKey");
CREATE UNIQUE INDEX "PaymentReceipt_provider_providerReceiptId_key" ON "PaymentReceipt"("provider", "providerReceiptId");
CREATE INDEX "PaymentReceipt_customerId_createdAt_idx" ON "PaymentReceipt"("customerId", "createdAt");
CREATE INDEX "PaymentReceipt_invoiceId_purpose_createdAt_idx" ON "PaymentReceipt"("invoiceId", "purpose", "createdAt");

CREATE TABLE "CustomerAdvance" (
  "id" TEXT NOT NULL,
  "receiptId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "invoiceId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CustomerAdvance_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CustomerAdvance_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "PaymentReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CustomerAdvance_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CustomerAdvance_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CustomerAdvance_receiptId_key" ON "CustomerAdvance"("receiptId");
CREATE INDEX "CustomerAdvance_customerId_createdAt_idx" ON "CustomerAdvance"("customerId", "createdAt");
CREATE INDEX "CustomerAdvance_invoiceId_createdAt_idx" ON "CustomerAdvance"("invoiceId", "createdAt");

CREATE TABLE "InvoicePaymentApplication" (
  "id" TEXT NOT NULL,
  "receiptId" TEXT NOT NULL,
  "invoiceId" TEXT NOT NULL,
  "amountIrr" BIGINT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InvoicePaymentApplication_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "InvoicePaymentApplication_amountIrr_check" CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  CONSTRAINT "InvoicePaymentApplication_idempotencyKey_nonempty_check" CHECK (length(btrim("idempotencyKey")) > 0),
  CONSTRAINT "InvoicePaymentApplication_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "PaymentReceipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "InvoicePaymentApplication_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "InvoicePaymentApplication_idempotencyKey_key" ON "InvoicePaymentApplication"("idempotencyKey");
CREATE INDEX "InvoicePaymentApplication_receiptId_createdAt_idx" ON "InvoicePaymentApplication"("receiptId", "createdAt");
CREATE INDEX "InvoicePaymentApplication_invoiceId_createdAt_idx" ON "InvoicePaymentApplication"("invoiceId", "createdAt");

CREATE TABLE "AdvanceApplication" (
  "id" TEXT NOT NULL,
  "advanceId" TEXT NOT NULL,
  "invoiceId" TEXT NOT NULL,
  "amountIrr" BIGINT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AdvanceApplication_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AdvanceApplication_amountIrr_check" CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  CONSTRAINT "AdvanceApplication_idempotencyKey_nonempty_check" CHECK (length(btrim("idempotencyKey")) > 0),
  CONSTRAINT "AdvanceApplication_advanceId_fkey" FOREIGN KEY ("advanceId") REFERENCES "CustomerAdvance"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AdvanceApplication_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AdvanceApplication_idempotencyKey_key" ON "AdvanceApplication"("idempotencyKey");
CREATE INDEX "AdvanceApplication_advanceId_createdAt_idx" ON "AdvanceApplication"("advanceId", "createdAt");
CREATE INDEX "AdvanceApplication_invoiceId_createdAt_idx" ON "AdvanceApplication"("invoiceId", "createdAt");

CREATE TABLE "AdvanceRefund" (
  "id" TEXT NOT NULL,
  "advanceId" TEXT NOT NULL,
  "amountIrr" BIGINT NOT NULL,
  "provider" TEXT,
  "providerRefundId" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "confirmationEvidenceHash" TEXT NOT NULL,
  "confirmedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AdvanceRefund_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AdvanceRefund_amountIrr_check" CHECK ("amountIrr" > 0 AND "amountIrr" <= 9007199254740991),
  CONSTRAINT "AdvanceRefund_idempotencyKey_nonempty_check" CHECK (length(btrim("idempotencyKey")) > 0),
  CONSTRAINT "AdvanceRefund_confirmationEvidenceHash_nonempty_check" CHECK (length(btrim("confirmationEvidenceHash")) > 0),
  CONSTRAINT "AdvanceRefund_provider_identity_check" CHECK (("provider" IS NULL AND "providerRefundId" IS NULL) OR ("provider" IS NOT NULL AND length(btrim("provider")) > 0 AND "providerRefundId" IS NOT NULL AND length(btrim("providerRefundId")) > 0)),
  CONSTRAINT "AdvanceRefund_advanceId_fkey" FOREIGN KEY ("advanceId") REFERENCES "CustomerAdvance"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AdvanceRefund_provider_providerRefundId_key" ON "AdvanceRefund"("provider", "providerRefundId");
CREATE UNIQUE INDEX "AdvanceRefund_idempotencyKey_key" ON "AdvanceRefund"("idempotencyKey");
CREATE INDEX "AdvanceRefund_advanceId_confirmedAt_idx" ON "AdvanceRefund"("advanceId", "confirmedAt");

-- PostgreSQL CI-only behavioral tests for BillingCase + receipt/advance persistence.
-- Runs in the ephemeral PostgreSQL CI database and rolls back every fixture.
-- This does not test or access production data.

BEGIN;

INSERT INTO "User" ("id", "name", "updatedAt")
VALUES
  ('fin-core-ci-customer-user', 'Financial Core CI Customer', CURRENT_TIMESTAMP),
  ('fin-core-ci-other-customer-user', 'Financial Core CI Other Customer', CURRENT_TIMESTAMP),
  ('fin-core-ci-technician-user', 'Financial Core CI Technician', CURRENT_TIMESTAMP);

INSERT INTO "Customer" ("id", "userId")
VALUES
  ('fin-core-ci-customer', 'fin-core-ci-customer-user'),
  ('fin-core-ci-other-customer', 'fin-core-ci-other-customer-user');

INSERT INTO "Technician" ("id", "userId", "updatedAt")
VALUES ('fin-core-ci-technician', 'fin-core-ci-technician-user', CURRENT_TIMESTAMP);

INSERT INTO "Vehicle" ("id", "customerId", "type", "make", "model", "year")
VALUES ('fin-core-ci-vehicle', 'fin-core-ci-customer', 'CAR', 'CI', 'Fixture', 2026);

INSERT INTO "ServiceRequest" (
  "id", "code", "customerId", "vehicleId", "category", "title",
  "description", "mediaUrls", "address", "lat", "lng", "updatedAt"
) VALUES (
  'fin-core-ci-request', 'SR-FIN-CORE-CI', 'fin-core-ci-customer',
  'fin-core-ci-vehicle', 'diagnostic', 'Financial core CI fixture',
  'Synthetic PostgreSQL constraint test only', '[]', 'CI fixture address', 35.7, 51.4, CURRENT_TIMESTAMP
);

INSERT INTO "Job" ("id", "code", "requestId", "technicianId", "updatedAt")
VALUES ('fin-core-ci-job', 'JOB-FIN-CORE-CI', 'fin-core-ci-request', 'fin-core-ci-technician', CURRENT_TIMESTAMP);

-- BillingCase is created before the final Invoice exists.
INSERT INTO "BillingCase" ("id", "jobId", "customerId", "status")
VALUES ('fin-core-ci-billing-case', 'fin-core-ci-job', 'fin-core-ci-customer', 'OPEN');

-- A second invoice/case for the same customer proves that cross-case
-- application attempts are rejected even when the customer matches.
INSERT INTO "ServiceRequest" (
  "id", "code", "customerId", "vehicleId", "category", "title",
  "description", "mediaUrls", "address", "lat", "lng", "updatedAt"
) VALUES (
  'fin-core-ci-request-2', 'SR-FIN-CORE-CI-2', 'fin-core-ci-customer',
  'fin-core-ci-vehicle', 'diagnostic', 'Financial core CI second fixture',
  'Synthetic PostgreSQL cross-case constraint test only', '[]', 'CI fixture address', 35.7, 51.4, CURRENT_TIMESTAMP
);
INSERT INTO "Job" ("id", "code", "requestId", "technicianId", "updatedAt")
VALUES ('fin-core-ci-job-2', 'JOB-FIN-CORE-CI-2', 'fin-core-ci-request-2', 'fin-core-ci-technician', CURRENT_TIMESTAMP);
INSERT INTO "BillingCase" ("id", "jobId", "customerId", "status")
VALUES ('fin-core-ci-billing-case-2', 'fin-core-ci-job-2', 'fin-core-ci-customer', 'OPEN');

INSERT INTO "PaymentGatewayLog" ("id", "code", "amount", "purpose")
VALUES
  ('fin-core-ci-gateway-advance', 'PG-FIN-CORE-ADV', 100, 'prepay'),
  ('fin-core-ci-gateway-invoice', 'PG-FIN-CORE-INV', 100, 'invoice');

-- A verified advance receipt is valid without an Invoice row.
INSERT INTO "PaymentReceipt" (
  "id", "customerId", "billingCaseId", "invoiceId", "gatewayLogId", "purpose",
  "provider", "providerReceiptId", "sourceEventKey", "amountIrr",
  "currency", "verificationEvidenceHash", "verifiedAt"
) VALUES (
  'fin-core-ci-receipt-advance', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
  NULL, 'fin-core-ci-gateway-advance', 'CUSTOMER_ADVANCE', 'ci-provider',
  'provider-receipt-advance', 'source-event-advance', 100, 'IRR',
  'sha256:ci-advance-evidence', CURRENT_TIMESTAMP
);

INSERT INTO "CustomerAdvance" (
  "id", "receiptId", "customerId", "billingCaseId"
) VALUES (
  'fin-core-ci-advance', 'fin-core-ci-receipt-advance', 'fin-core-ci-customer',
  'fin-core-ci-billing-case'
);

-- The invoice is issued later and linked to the exact same BillingCase.
INSERT INTO "Invoice" ("id", "code", "jobId", "currency", "updatedAt")
VALUES ('fin-core-ci-invoice', 'INV-FIN-CORE-CI', 'fin-core-ci-job', 'IRR', CURRENT_TIMESTAMP);

UPDATE "BillingCase"
SET "invoiceId" = 'fin-core-ci-invoice', "status" = 'INVOICED', "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'fin-core-ci-billing-case';

INSERT INTO "Invoice" ("id", "code", "jobId", "currency", "updatedAt")
VALUES ('fin-core-ci-invoice-2', 'INV-FIN-CORE-CI-2', 'fin-core-ci-job-2', 'IRR', CURRENT_TIMESTAMP);
UPDATE "BillingCase"
SET "invoiceId" = 'fin-core-ci-invoice-2', "status" = 'INVOICED', "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'fin-core-ci-billing-case-2';

INSERT INTO "PaymentReceipt" (
  "id", "customerId", "billingCaseId", "invoiceId", "gatewayLogId", "purpose",
  "provider", "providerReceiptId", "sourceEventKey", "amountIrr",
  "currency", "verificationEvidenceHash", "verifiedAt"
) VALUES (
  'fin-core-ci-receipt-invoice', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
  'fin-core-ci-invoice', 'fin-core-ci-gateway-invoice', 'INVOICE_PAYMENT',
  'ci-provider', 'provider-receipt-invoice', 'source-event-invoice', 100, 'IRR',
  'sha256:ci-invoice-evidence', CURRENT_TIMESTAMP
);

-- Persist an immutable Zarinpal attempt before provider I/O, then bind the
-- server-verified receipt to that exact attempt.
INSERT INTO "PaymentAttempt" (
  "id", "orderId", "idempotencyKey", "requestFingerprint", "payerUserId",
  "billingCaseId", "invoiceId", "activeInvoiceId", "purpose", "provider", "status", "amountIrr",
  "currency", "financialUnitStatus", "providerAuthority", "expiresAt", "updatedAt"
) VALUES (
  'fin-core-ci-payment-attempt', 'fin-core-order-001', 'fin-core-idem-001',
  concat('sha256:', repeat('a', 64)), 'fin-core-ci-customer-user',
  'fin-core-ci-billing-case', 'fin-core-ci-invoice', 'fin-core-ci-invoice', 'INVOICE_PAYMENT',
  'ZARINPAL', 'REDIRECT_READY', 100, 'IRR', 'VERIFIED_IRR',
  'zarinpal-authority-ci', CURRENT_TIMESTAMP + INTERVAL '30 minutes', CURRENT_TIMESTAMP
);

-- A second active attempt cannot reserve the same invoice, even with a
-- different idempotency key.
DO $active_attempt_lock$
BEGIN
  BEGIN
    INSERT INTO "PaymentAttempt" (
      "id", "orderId", "idempotencyKey", "requestFingerprint", "payerUserId",
      "billingCaseId", "invoiceId", "activeInvoiceId", "purpose", "provider",
      "amountIrr", "expiresAt", "updatedAt"
    ) VALUES (
      'fin-core-ci-duplicate-active-attempt', 'fin-core-order-002', 'fin-core-idem-002',
      concat('sha256:', repeat('d', 64)), 'fin-core-ci-customer-user',
      'fin-core-ci-billing-case', 'fin-core-ci-invoice', 'fin-core-ci-invoice',
      'INVOICE_PAYMENT', 'ZARINPAL', 100, CURRENT_TIMESTAMP + INTERVAL '30 minutes', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected unique active invoice slot to reject duplicate';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END
$active_attempt_lock$;

DO $active_slot_release$
BEGIN
  BEGIN
    UPDATE "PaymentAttempt" SET "activeInvoiceId" = NULL
    WHERE "id" = 'fin-core-ci-payment-attempt';
    RAISE EXCEPTION 'Expected active invoice slot to remain reserved before terminal state';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PAYMENT_ATTEMPT_ACTIVE_SLOT_LIFECYCLE' THEN RAISE; END IF;
  END;
END
$active_slot_release$;

UPDATE "PaymentAttempt"
SET "status" = 'VERIFIED',
    "activeInvoiceId" = NULL,
    "providerReferenceId" = 'zarinpal-ref-ci-001',
    "verificationEvidenceHash" = concat('sha256:', repeat('b', 64)),
    "verifiedAt" = CURRENT_TIMESTAMP,
    "callbackReceivedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'fin-core-ci-payment-attempt';

INSERT INTO "PaymentReceipt" (
  "id", "customerId", "billingCaseId", "invoiceId", "paymentAttemptId", "purpose",
  "provider", "providerReceiptId", "sourceEventKey", "amountIrr", "currency",
  "verificationEvidenceHash", "verifiedAt"
) VALUES (
  'fin-core-ci-zarinpal-receipt', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
  'fin-core-ci-invoice', 'fin-core-ci-payment-attempt', 'INVOICE_PAYMENT',
  'ZARINPAL', 'zarinpal-ref-ci-001', 'zarinpal:zarinpal-ref-ci-001', 100, 'IRR',
  concat('sha256:', repeat('b', 64)), CURRENT_TIMESTAMP
);

INSERT INTO "AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey")
VALUES ('fin-core-ci-advance-application', 'fin-core-ci-advance', 'fin-core-ci-invoice', 50, 'fin-core-ci-advance-apply');

INSERT INTO "InvoicePaymentApplication" ("id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey")
VALUES ('fin-core-ci-invoice-application', 'fin-core-ci-receipt-invoice', 'fin-core-ci-invoice', 50, 'fin-core-ci-invoice-apply');

INSERT INTO "AdvanceRefund" (
  "id", "advanceId", "amountIrr", "provider", "providerRefundId",
  "idempotencyKey", "confirmationEvidenceHash", "confirmedAt"
) VALUES (
  'fin-core-ci-refund', 'fin-core-ci-advance', 10, 'ci-provider',
  'provider-refund-1', 'fin-core-ci-refund-idem', 'sha256:confirmed-refund', CURRENT_TIMESTAMP
);

DO $financial_core$
DECLARE
  v_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_count
  FROM "PaymentReceipt" r
  JOIN "CustomerAdvance" a ON a."receiptId" = r."id"
  JOIN "BillingCase" bc ON bc."id" = r."billingCaseId"
  WHERE r."id" = 'fin-core-ci-receipt-advance'
    AND r."invoiceId" IS NULL
    AND bc."invoiceId" = 'fin-core-ci-invoice';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'BILLING_CASE_PREINVOICE_ADVANCE_LINKAGE_FAILED';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM "PaymentAttempt" a
  JOIN "PaymentReceipt" r ON r."paymentAttemptId" = a."id"
  WHERE a."id" = 'fin-core-ci-payment-attempt'
    AND a."status" = 'VERIFIED'
    AND a."amountIrr" = r."amountIrr"
    AND a."providerReferenceId" = r."providerReceiptId"
    AND r."provider" = 'ZARINPAL'
    AND r."currency" = 'IRR';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'ZARINPAL_PAYMENT_ATTEMPT_RECEIPT_LINK_FAILED';
  END IF;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr", "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-zero', 'fin-core-ci-customer', 'fin-core-ci-billing-case', 'CUSTOMER_ADVANCE',
      'ci-provider', 'receipt-zero', 'event-zero', 0, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected zero amount CHECK to reject row';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr", "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-overflow', 'fin-core-ci-customer', 'fin-core-ci-billing-case', 'CUSTOMER_ADVANCE',
      'ci-provider', 'receipt-overflow', 'event-overflow', 9007199254740992, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected safe integer CHECK to reject row';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr", "currency", "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-currency', 'fin-core-ci-customer', 'fin-core-ci-billing-case', 'CUSTOMER_ADVANCE',
      'ci-provider', 'receipt-usd', 'event-usd', 10, 'USD', 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected IRR currency CHECK to reject row';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr", "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-no-case', 'fin-core-ci-customer', 'missing-billing-case', 'CUSTOMER_ADVANCE',
      'ci-provider', 'receipt-no-case', 'event-no-case', 10, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected BillingCase ownership trigger to reject missing case';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PAYMENT_RECEIPT_BILLING_CASE_MISMATCH' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "gatewayLogId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr", "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-missing-gateway', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
      'missing-gateway-log', 'CUSTOMER_ADVANCE', 'ci-provider',
      'receipt-missing-gateway', 'event-missing-gateway', 10, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentGatewayLog FK to reject row';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr", "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-advance-has-invoice', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
      'fin-core-ci-invoice', 'CUSTOMER_ADVANCE', 'ci-provider',
      'receipt-advance-with-invoice', 'event-advance-with-invoice', 10, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected BillingCase trigger to reject an advance receipt with an invoice';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PAYMENT_RECEIPT_BILLING_CASE_MISMATCH' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr", "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-invoice-missing-invoice', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
      'INVOICE_PAYMENT', 'ci-provider', 'receipt-invoice-no-invoice',
      'event-invoice-no-invoice', 10, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected BillingCase trigger to reject an invoice payment without an invoice';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PAYMENT_RECEIPT_BILLING_CASE_MISMATCH' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr", "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-duplicate-provider', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
      'fin-core-ci-invoice', 'INVOICE_PAYMENT', 'ci-provider',
      'provider-receipt-invoice', 'event-duplicate-provider', 10, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected provider receipt UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr", "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-duplicate-event', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
      'fin-core-ci-invoice', 'INVOICE_PAYMENT', 'ci-provider',
      'provider-receipt-new', 'source-event-invoice', 10, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected source event UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "CustomerAdvance" ("id", "receiptId", "customerId", "billingCaseId")
    VALUES ('fin-core-ci-duplicate-advance', 'fin-core-ci-receipt-advance',
      'fin-core-ci-customer', 'fin-core-ci-billing-case');
    RAISE EXCEPTION 'Expected one advance per receipt UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "BillingCase" ("id", "jobId", "customerId", "status")
    VALUES ('fin-core-ci-wrong-owner-case', 'fin-core-ci-job', 'fin-core-ci-other-customer', 'OPEN');
    RAISE EXCEPTION 'Expected BillingCase owner trigger to reject row';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'BILLING_CASE_JOB_OWNER_MISMATCH' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO "BillingCase" ("id", "jobId", "customerId", "invoiceId", "status")
    VALUES ('fin-core-ci-wrong-invoice-case', 'fin-core-ci-job', 'fin-core-ci-customer',
      'fin-core-ci-invoice-2', 'INVOICED');
    RAISE EXCEPTION 'Expected BillingCase invoice ownership trigger to reject row';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'BILLING_CASE_JOB_OWNER_MISMATCH' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr", "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-wrong-case-receipt', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
      'fin-core-ci-invoice-2', 'INVOICE_PAYMENT', 'ci-provider',
      'receipt-wrong-case', 'event-wrong-case', 10, 'sha256:wrong-case', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected receipt BillingCase/invoice mismatch trigger to reject row';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PAYMENT_RECEIPT_BILLING_CASE_MISMATCH' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr", "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-wrong-owner-receipt', 'fin-core-ci-other-customer', 'fin-core-ci-billing-case',
      'CUSTOMER_ADVANCE', 'ci-provider', 'receipt-wrong-owner',
      'event-wrong-owner', 10, 'sha256:wrong-owner', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected receipt customer/BillingCase mismatch trigger to reject row';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PAYMENT_RECEIPT_BILLING_CASE_MISMATCH' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO "CustomerAdvance" ("id", "receiptId", "customerId", "billingCaseId")
    VALUES ('fin-core-ci-advance-from-invoice', 'fin-core-ci-receipt-invoice',
      'fin-core-ci-customer', 'fin-core-ci-billing-case');
    RAISE EXCEPTION 'Expected CustomerAdvance source-purpose trigger to reject row';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'CUSTOMER_ADVANCE_SOURCE_RECEIPT_MISMATCH' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO "InvoicePaymentApplication" ("id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-invoice-application-from-advance', 'fin-core-ci-receipt-advance',
      'fin-core-ci-invoice', 10, 'fin-core-ci-invoice-application-from-advance');
    RAISE EXCEPTION 'Expected invoice application source-purpose trigger to reject row';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'INVOICE_PAYMENT_APPLICATION_CASE_MISMATCH' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO "AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-cross-case-application', 'fin-core-ci-advance',
      'fin-core-ci-invoice-2', 10, 'fin-core-ci-cross-case-application');
    RAISE EXCEPTION 'Expected cross-case advance application trigger to reject row';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'ADVANCE_APPLICATION_CASE_MISMATCH' THEN RAISE; END IF;
  END;

  BEGIN
    UPDATE "PaymentReceipt" SET "amountIrr" = 200
    WHERE "id" = 'fin-core-ci-receipt-advance';
    RAISE EXCEPTION 'Expected verified receipt immutability trigger to reject update';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PaymentReceipt is immutable' THEN RAISE; END IF;
  END;

  BEGIN
    UPDATE "PaymentAttempt" SET "amountIrr" = 200
    WHERE "id" = 'fin-core-ci-payment-attempt';
    RAISE EXCEPTION 'Expected PaymentAttempt identity trigger to reject amount mutation';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PAYMENT_ATTEMPT_IDENTITY_IMMUTABLE' THEN RAISE; END IF;
  END;

  BEGIN
    UPDATE "PaymentAttempt" SET "providerAuthority" = 'different-authority'
    WHERE "id" = 'fin-core-ci-payment-attempt';
    RAISE EXCEPTION 'Expected PaymentAttempt evidence trigger to reject authority mutation';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PAYMENT_ATTEMPT_IDENTITY_IMMUTABLE' THEN
      IF SQLERRM <> 'PAYMENT_ATTEMPT_PROVIDER_EVIDENCE_IMMUTABLE' THEN RAISE; END IF;
    END IF;
  END;

  BEGIN
    INSERT INTO "PaymentAttempt" (
      "id", "orderId", "idempotencyKey", "requestFingerprint", "payerUserId",
      "billingCaseId", "invoiceId", "purpose", "provider", "amountIrr", "expiresAt", "updatedAt"
    ) VALUES (
      'fin-core-ci-wrong-owner-attempt', 'fin-core-order-wrong-owner', 'fin-core-idem-wrong-owner',
      concat('sha256:', repeat('c', 64)), 'fin-core-ci-other-customer-user',
      'fin-core-ci-billing-case', 'fin-core-ci-invoice', 'INVOICE_PAYMENT',
      'ZARINPAL', 100, CURRENT_TIMESTAMP + INTERVAL '30 minutes', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentAttempt BillingCase owner trigger to reject payer mismatch';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PAYMENT_ATTEMPT_BILLING_CASE_MISMATCH' THEN RAISE; END IF;
  END;

  BEGIN
    UPDATE "BillingCase" SET "invoiceId" = NULL
    WHERE "id" = 'fin-core-ci-billing-case';
    RAISE EXCEPTION 'Expected BillingCase invoice link immutability trigger to reject update';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'BILLING_CASE_INVOICE_LINK_CONFLICT' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO "AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-duplicate-application', 'fin-core-ci-advance',
      'fin-core-ci-invoice', 10, 'fin-core-ci-advance-apply');
    RAISE EXCEPTION 'Expected application idempotency UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "AdvanceRefund" (
      "id", "advanceId", "amountIrr", "provider", "providerRefundId",
      "idempotencyKey", "confirmationEvidenceHash", "confirmedAt"
    ) VALUES (
      'fin-core-ci-duplicate-refund', 'fin-core-ci-advance', 10, 'ci-provider',
      'provider-refund-1', 'fin-core-ci-refund-idem-duplicate', 'sha256:duplicate', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected provider refund identity UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM "BillingCase" WHERE "id" = 'fin-core-ci-billing-case';
    RAISE EXCEPTION 'Expected BillingCase immutable trigger to reject delete';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'BillingCase is immutable' THEN RAISE; END IF;
  END;

  -- Required receipt identity/evidence and idempotency keys must not be blank.
  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-blank-provider', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
      'CUSTOMER_ADVANCE', '   ', 'receipt-blank-provider', 'event-blank-provider',
      10, 'sha256:valid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt provider CHECK to reject blank value';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-blank-provider-receipt', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
      'CUSTOMER_ADVANCE', 'ci-provider', '   ', 'event-blank-provider-receipt',
      10, 'sha256:valid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt providerReceiptId CHECK to reject blank value';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-blank-source-event', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
      'CUSTOMER_ADVANCE', 'ci-provider', 'receipt-blank-source-event', '   ',
      10, 'sha256:valid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt sourceEventKey CHECK to reject blank value';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "billingCaseId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-blank-evidence', 'fin-core-ci-customer', 'fin-core-ci-billing-case',
      'CUSTOMER_ADVANCE', 'ci-provider', 'receipt-blank-evidence', 'event-blank-evidence',
      10, '   ', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt evidence CHECK to reject blank value';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-blank-advance-idem', 'fin-core-ci-advance',
      'fin-core-ci-invoice', 10, '   ');
    RAISE EXCEPTION 'Expected AdvanceApplication idempotency CHECK to reject blank value';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "InvoicePaymentApplication" ("id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-blank-invoice-idem', 'fin-core-ci-receipt-invoice',
      'fin-core-ci-invoice', 10, '   ');
    RAISE EXCEPTION 'Expected InvoicePaymentApplication idempotency CHECK to reject blank value';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "AdvanceRefund" (
      "id", "advanceId", "amountIrr", "idempotencyKey", "confirmationEvidenceHash", "confirmedAt"
    ) VALUES (
      'fin-core-ci-blank-refund-idem', 'fin-core-ci-advance', 10, '   ',
      'sha256:valid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected AdvanceRefund idempotency CHECK to reject blank value';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "AdvanceRefund" (
      "id", "advanceId", "amountIrr", "idempotencyKey", "confirmationEvidenceHash", "confirmedAt"
    ) VALUES (
      'fin-core-ci-blank-refund-evidence', 'fin-core-ci-advance', 10,
      'fin-core-ci-blank-refund-evidence-idem', '   ', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected AdvanceRefund evidence CHECK to reject blank value';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

END
$financial_core$;

ROLLBACK;

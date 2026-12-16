-- PostgreSQL CI-only behavioral tests for BillingCase + receipt/advance persistence.
-- Runs in the ephemeral PostgreSQL CI database and rolls back every fixture.
-- This does not test or access production data.

BEGIN;

INSERT INTO "User" ("id", "name", "updatedAt")
VALUES
  ('fin-core-ci-customer-user', 'Financial Core CI Customer', CURRENT_TIMESTAMP),
  ('fin-core-ci-technician-user', 'Financial Core CI Technician', CURRENT_TIMESTAMP);

INSERT INTO "Customer" ("id", "userId")
VALUES ('fin-core-ci-customer', 'fin-core-ci-customer-user');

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
  "id", "receiptId", "customerId", "billingCaseId", "invoiceId"
) VALUES (
  'fin-core-ci-advance', 'fin-core-ci-receipt-advance', 'fin-core-ci-customer',
  'fin-core-ci-billing-case', NULL
);

-- The invoice is issued later and linked to the exact same BillingCase.
INSERT INTO "Invoice" ("id", "code", "jobId", "currency", "updatedAt")
VALUES ('fin-core-ci-invoice', 'INV-FIN-CORE-CI', 'fin-core-ci-job', 'IRR', CURRENT_TIMESTAMP);

UPDATE "BillingCase"
SET "invoiceId" = 'fin-core-ci-invoice', "status" = 'INVOICED', "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'fin-core-ci-billing-case';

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
    AND a."invoiceId" IS NULL
    AND bc."invoiceId" = 'fin-core-ci-invoice';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'BILLING_CASE_PREINVOICE_ADVANCE_LINKAGE_FAILED';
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
    RAISE EXCEPTION 'Expected BillingCase FK to reject row';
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
    RAISE EXCEPTION 'Expected advance invoice-null CHECK to reject row';
  EXCEPTION WHEN check_violation THEN NULL;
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
    RAISE EXCEPTION 'Expected invoice payment invoice-required CHECK to reject row';
  EXCEPTION WHEN check_violation THEN NULL;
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
END
$financial_core$;

ROLLBACK;

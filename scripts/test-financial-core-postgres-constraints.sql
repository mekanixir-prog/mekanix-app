-- PostgreSQL CI-only negative behavioral tests for the additive receipt/advance migration.
-- Runs inside the ephemeral PostgreSQL CI database and rolls back every fixture.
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

INSERT INTO "Invoice" ("id", "code", "jobId", "currency", "updatedAt")
VALUES ('fin-core-ci-invoice', 'INV-FIN-CORE-CI', 'fin-core-ci-job', 'IRR', CURRENT_TIMESTAMP);

INSERT INTO "PaymentGatewayLog" ("id", "code", "amount", "purpose")
VALUES
  ('fin-core-ci-gateway-advance', 'PG-FIN-CORE-ADV', 100, 'prepay'),
  ('fin-core-ci-gateway-invoice', 'PG-FIN-CORE-INV', 100, 'invoice');

INSERT INTO "PaymentReceipt" (
  "id", "customerId", "invoiceId", "gatewayLogId", "purpose",
  "provider", "providerReceiptId", "sourceEventKey", "amountIrr",
  "currency", "verificationEvidenceHash", "verifiedAt"
) VALUES
  (
    'fin-core-ci-receipt-advance', 'fin-core-ci-customer', 'fin-core-ci-invoice',
    'fin-core-ci-gateway-advance', 'CUSTOMER_ADVANCE', 'ci-provider',
    'provider-receipt-advance', 'source-event-advance', 100, 'IRR',
    'sha256:ci-advance-evidence', CURRENT_TIMESTAMP
  ),
  (
    'fin-core-ci-receipt-invoice', 'fin-core-ci-customer', 'fin-core-ci-invoice',
    'fin-core-ci-gateway-invoice', 'INVOICE_PAYMENT', 'ci-provider',
    'provider-receipt-invoice', 'source-event-invoice', 100, 'IRR',
    'sha256:ci-invoice-evidence', CURRENT_TIMESTAMP
  );

INSERT INTO "CustomerAdvance" ("id", "receiptId", "customerId", "invoiceId")
VALUES (
  'fin-core-ci-advance', 'fin-core-ci-receipt-advance',
  'fin-core-ci-customer', 'fin-core-ci-invoice'
);

DO $financial_core$
BEGIN
  -- PaymentReceipt: positive amount and JavaScript safe-integer ceiling.
  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-invalid-receipt-zero', 'fin-core-ci-customer', 'fin-core-ci-invoice',
      'CUSTOMER_ADVANCE', 'ci-provider', 'receipt-zero', 'event-zero', 0,
      'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt zero-amount CHECK to reject row';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-invalid-receipt-overflow', 'fin-core-ci-customer', 'fin-core-ci-invoice',
      'CUSTOMER_ADVANCE', 'ci-provider', 'receipt-overflow', 'event-overflow', 9007199254740992,
      'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt safe-integer CHECK to reject row';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr", "currency",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-invalid-currency', 'fin-core-ci-customer', 'fin-core-ci-invoice',
      'CUSTOMER_ADVANCE', 'ci-provider', 'receipt-usd', 'event-usd', 10, 'USD',
      'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt currency CHECK to reject row';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-invalid-customer-fk', 'fin-core-ci-missing-customer', 'fin-core-ci-invoice',
      'CUSTOMER_ADVANCE', 'ci-provider', 'receipt-bad-customer', 'event-bad-customer', 10,
      'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt customer FK to reject row';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-invalid-invoice-fk', 'fin-core-ci-customer', 'fin-core-ci-missing-invoice',
      'CUSTOMER_ADVANCE', 'ci-provider', 'receipt-bad-invoice', 'event-bad-invoice', 10,
      'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt invoice FK to reject row';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "gatewayLogId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-invalid-gateway-fk', 'fin-core-ci-customer', 'fin-core-ci-invoice',
      'fin-core-ci-missing-gateway', 'CUSTOMER_ADVANCE', 'ci-provider',
      'receipt-bad-gateway', 'event-bad-gateway', 10, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt gateway FK to reject row';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-invalid-purpose', 'fin-core-ci-customer', 'fin-core-ci-invoice',
      'INVALID_PURPOSE', 'ci-provider', 'receipt-invalid-purpose',
      'event-invalid-purpose', 10, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected ReceiptPurpose enum to reject invalid value';
  EXCEPTION WHEN invalid_text_representation THEN
    NULL;
  END;

  -- Provider identity, source event and gateway attempt are independently unique.
  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-duplicate-provider', 'fin-core-ci-customer', 'fin-core-ci-invoice',
      'CUSTOMER_ADVANCE', 'ci-provider', 'provider-receipt-advance',
      'source-event-duplicate-provider', 10, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected provider receipt identity UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-duplicate-source', 'fin-core-ci-customer', 'fin-core-ci-invoice',
      'CUSTOMER_ADVANCE', 'ci-provider', 'provider-receipt-new',
      'source-event-advance', 10, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected source event UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "gatewayLogId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-duplicate-gateway', 'fin-core-ci-customer', 'fin-core-ci-invoice',
      'fin-core-ci-gateway-advance', 'CUSTOMER_ADVANCE', 'ci-provider',
      'provider-receipt-gateway-duplicate', 'source-event-gateway-duplicate',
      10, 'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected gateway attempt UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- CustomerAdvance receipt linkage is one-to-one.
  BEGIN
    INSERT INTO "CustomerAdvance" ("id", "receiptId", "customerId", "invoiceId")
    VALUES ('fin-core-ci-duplicate-advance', 'fin-core-ci-receipt-advance',
      'fin-core-ci-customer', 'fin-core-ci-invoice');
    RAISE EXCEPTION 'Expected CustomerAdvance receipt UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "CustomerAdvance" ("id", "receiptId", "customerId", "invoiceId")
    VALUES ('fin-core-ci-advance-bad-receipt', 'fin-core-ci-missing-receipt',
      'fin-core-ci-customer', 'fin-core-ci-invoice');
    RAISE EXCEPTION 'Expected CustomerAdvance receipt FK to reject row';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "CustomerAdvance" ("id", "receiptId", "customerId", "invoiceId")
    VALUES ('fin-core-ci-advance-bad-customer', 'fin-core-ci-receipt-invoice',
      'fin-core-ci-missing-customer', 'fin-core-ci-invoice');
    RAISE EXCEPTION 'Expected CustomerAdvance customer FK to reject row';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "CustomerAdvance" ("id", "receiptId", "customerId", "invoiceId")
    VALUES ('fin-core-ci-advance-bad-invoice', 'fin-core-ci-receipt-invoice',
      'fin-core-ci-customer', 'fin-core-ci-missing-invoice');
    RAISE EXCEPTION 'Expected CustomerAdvance invoice FK to reject row';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  -- InvoicePaymentApplication: positive amount, foreign keys and idempotency.
  BEGIN
    INSERT INTO "InvoicePaymentApplication" ("id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-invoice-app-zero', 'fin-core-ci-receipt-invoice',
      'fin-core-ci-invoice', 0, 'invoice-app-zero');
    RAISE EXCEPTION 'Expected InvoicePaymentApplication amount CHECK to reject zero';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "InvoicePaymentApplication" ("id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-invoice-app-fk', 'fin-core-ci-missing-receipt',
      'fin-core-ci-invoice', 10, 'invoice-app-bad-fk');
    RAISE EXCEPTION 'Expected InvoicePaymentApplication receipt FK to reject row';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "InvoicePaymentApplication" ("id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-invoice-app-bad-invoice', 'fin-core-ci-receipt-invoice',
      'fin-core-ci-missing-invoice', 10, 'invoice-app-bad-invoice');
    RAISE EXCEPTION 'Expected InvoicePaymentApplication invoice FK to reject row';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  INSERT INTO "InvoicePaymentApplication" ("id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey")
  VALUES ('fin-core-ci-invoice-app', 'fin-core-ci-receipt-invoice',
    'fin-core-ci-invoice', 50, 'invoice-app-idempotency');
  BEGIN
    INSERT INTO "InvoicePaymentApplication" ("id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-invoice-app-duplicate', 'fin-core-ci-receipt-invoice',
      'fin-core-ci-invoice', 50, 'invoice-app-idempotency');
    RAISE EXCEPTION 'Expected InvoicePaymentApplication idempotency UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- AdvanceApplication: positive amount, foreign keys and idempotency.
  BEGIN
    INSERT INTO "AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-advance-app-zero', 'fin-core-ci-advance',
      'fin-core-ci-invoice', 0, 'advance-app-zero');
    RAISE EXCEPTION 'Expected AdvanceApplication amount CHECK to reject zero';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-advance-app-fk', 'fin-core-ci-missing-advance',
      'fin-core-ci-invoice', 10, 'advance-app-bad-fk');
    RAISE EXCEPTION 'Expected AdvanceApplication advance FK to reject row';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-advance-app-bad-invoice', 'fin-core-ci-advance',
      'fin-core-ci-missing-invoice', 10, 'advance-app-bad-invoice');
    RAISE EXCEPTION 'Expected AdvanceApplication invoice FK to reject row';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  INSERT INTO "AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey")
  VALUES ('fin-core-ci-advance-app', 'fin-core-ci-advance',
    'fin-core-ci-invoice', 25, 'advance-app-idempotency');
  BEGIN
    INSERT INTO "AdvanceApplication" ("id", "advanceId", "invoiceId", "amountIrr", "idempotencyKey")
    VALUES ('fin-core-ci-advance-app-duplicate', 'fin-core-ci-advance',
      'fin-core-ci-invoice', 25, 'advance-app-idempotency');
    RAISE EXCEPTION 'Expected AdvanceApplication idempotency UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- AdvanceRefund: positive amount, foreign key, provider-scoped refund ID and idempotency.
  BEGIN
    INSERT INTO "AdvanceRefund" (
      "id", "advanceId", "amountIrr", "idempotencyKey",
      "confirmationEvidenceHash", "confirmedAt"
    ) VALUES (
      'fin-core-ci-refund-zero', 'fin-core-ci-advance', 0, 'refund-zero',
      'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected AdvanceRefund amount CHECK to reject zero';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "AdvanceRefund" (
      "id", "advanceId", "amountIrr", "idempotencyKey",
      "confirmationEvidenceHash", "confirmedAt"
    ) VALUES (
      'fin-core-ci-refund-fk', 'fin-core-ci-missing-advance', 10, 'refund-bad-fk',
      'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected AdvanceRefund advance FK to reject row';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  INSERT INTO "AdvanceRefund" (
    "id", "advanceId", "amountIrr", "provider", "providerRefundId", "idempotencyKey",
    "confirmationEvidenceHash", "confirmedAt"
  ) VALUES (
    'fin-core-ci-refund', 'fin-core-ci-advance', 10, 'gateway-a', 'provider-refund-id',
    'refund-idempotency', 'sha256:ci-refund-evidence', CURRENT_TIMESTAMP
  );

  BEGIN
    INSERT INTO "AdvanceRefund" (
      "id", "advanceId", "amountIrr", "provider", "providerRefundId", "idempotencyKey",
      "confirmationEvidenceHash", "confirmedAt"
    ) VALUES (
      'fin-core-ci-refund-duplicate-provider', 'fin-core-ci-advance', 10,
      'gateway-a', 'provider-refund-id', 'refund-new-idempotency',
      'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected AdvanceRefund provider refund UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO "AdvanceRefund" (
      "id", "advanceId", "amountIrr", "provider", "providerRefundId", "idempotencyKey",
      "confirmationEvidenceHash", "confirmedAt"
    ) VALUES (
      'fin-core-ci-refund-duplicate-key', 'fin-core-ci-advance', 10,
      'gateway-a', 'provider-refund-new', 'refund-idempotency',
      'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected AdvanceRefund idempotency UNIQUE to reject duplicate';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- A provider may reuse an opaque refund ID in another provider namespace.
  INSERT INTO "AdvanceRefund" (
    "id", "advanceId", "amountIrr", "provider", "providerRefundId", "idempotencyKey",
    "confirmationEvidenceHash", "confirmedAt"
  ) VALUES (
    'fin-core-ci-refund-other-provider', 'fin-core-ci-advance', 10, 'gateway-b',
    'provider-refund-id', 'refund-other-provider-idempotency',
    'sha256:ci-refund-other-provider', CURRENT_TIMESTAMP
  );

  BEGIN
    INSERT INTO "AdvanceRefund" (
      "id", "advanceId", "amountIrr", "provider", "providerRefundId", "idempotencyKey",
      "confirmationEvidenceHash", "confirmedAt"
    ) VALUES (
      'fin-core-ci-refund-provider-missing', 'fin-core-ci-advance', 10, NULL,
      'provider-refund-orphan', 'refund-provider-missing-idempotency',
      'sha256:invalid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected provider refund identity CHECK to require provider and refund ID together';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  -- Required receipt identity/evidence and idempotency keys must not be blank.
  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-blank-provider', 'fin-core-ci-customer', 'fin-core-ci-invoice',
      'INVOICE_PAYMENT', '   ', 'receipt-blank-provider', 'event-blank-provider',
      10, 'sha256:valid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt provider CHECK to reject blank value';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-blank-provider-receipt', 'fin-core-ci-customer', 'fin-core-ci-invoice',
      'INVOICE_PAYMENT', 'ci-provider', '   ', 'event-blank-provider-receipt',
      10, 'sha256:valid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt providerReceiptId CHECK to reject blank value';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-blank-source-event', 'fin-core-ci-customer', 'fin-core-ci-invoice',
      'INVOICE_PAYMENT', 'ci-provider', 'receipt-blank-source-event', '   ',
      10, 'sha256:valid', CURRENT_TIMESTAMP
    );
    RAISE EXCEPTION 'Expected PaymentReceipt sourceEventKey CHECK to reject blank value';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO "PaymentReceipt" (
      "id", "customerId", "invoiceId", "purpose", "provider",
      "providerReceiptId", "sourceEventKey", "amountIrr",
      "verificationEvidenceHash", "verifiedAt"
    ) VALUES (
      'fin-core-ci-blank-evidence', 'fin-core-ci-customer', 'fin-core-ci-invoice',
      'INVOICE_PAYMENT', 'ci-provider', 'receipt-blank-evidence', 'event-blank-evidence',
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

END $financial_core$;

ROLLBACK;

SELECT 'PostgreSQL financial receipt/advance negative constraint tests passed.' AS result;

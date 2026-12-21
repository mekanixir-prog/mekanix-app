-- PostgreSQL CI-only catalog assertions after applying the full migration history.
-- Runs against the ephemeral PostgreSQL service; never a production database.
DO $$
DECLARE
  v_tables INTEGER;
  v_bigint_columns INTEGER;
  v_foreign_keys INTEGER;
  v_check_constraints INTEGER;
  v_unique_indexes INTEGER;
  v_receipt_purpose_values INTEGER;
  v_integrity_triggers INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_tables
  FROM information_schema.tables
  WHERE table_schema = 'public'
    AND table_name IN (
      'BillingCase',
      'PaymentAttempt',
      'PaymentReceipt',
      'CustomerAdvance',
      'InvoicePaymentApplication',
      'AdvanceApplication',
      'AdvanceRefund'
    );
  IF v_tables <> 7 THEN
    RAISE EXCEPTION 'FINANCIAL_SCHEMA_TABLE_COUNT: expected 7, got %', v_tables;
  END IF;

  SELECT COUNT(*) INTO v_bigint_columns
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND column_name = 'amountIrr'
    AND table_name IN (
      'PaymentAttempt',
      'PaymentReceipt',
      'InvoicePaymentApplication',
      'AdvanceApplication',
      'AdvanceRefund'
    )
    AND data_type = 'bigint';
  IF v_bigint_columns <> 5 THEN
    RAISE EXCEPTION 'FINANCIAL_SCHEMA_BIGINT_COLUMNS: expected 5, got %', v_bigint_columns;
  END IF;

  SELECT COUNT(*) INTO v_foreign_keys
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND c.contype = 'f'
    AND t.relname IN (
      'BillingCase',
      'PaymentAttempt',
      'PaymentReceipt',
      'CustomerAdvance',
      'InvoicePaymentApplication',
      'AdvanceApplication',
      'AdvanceRefund'
    );
  IF v_foreign_keys <> 19 THEN
    RAISE EXCEPTION 'FINANCIAL_SCHEMA_FOREIGN_KEYS: expected 19, got %', v_foreign_keys;
  END IF;

  SELECT COUNT(*) INTO v_check_constraints
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND c.contype = 'c'
    AND t.relname IN (
      'PaymentAttempt',
      'PaymentReceipt',
      'InvoicePaymentApplication',
      'AdvanceApplication',
      'AdvanceRefund'
    );
  IF v_check_constraints <> 23 THEN
    RAISE EXCEPTION 'FINANCIAL_SCHEMA_CHECK_CONSTRAINTS: expected 23, got %', v_check_constraints;
  END IF;

  SELECT COUNT(*) INTO v_unique_indexes
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND indexname IN (
      'PaymentAttempt_orderId_key',
      'PaymentAttempt_idempotencyKey_key',
      'PaymentAttempt_providerAuthority_key',
      'PaymentAttempt_provider_providerReferenceId_key',
      'PaymentAttempt_activeInvoiceId_key',
      'PaymentReceipt_paymentAttemptId_key',
      'PaymentReceipt_gatewayLogId_key',
      'PaymentReceipt_sourceEventKey_key',
      'PaymentReceipt_provider_providerReceiptId_key',
      'CustomerAdvance_receiptId_key',
      'InvoicePaymentApplication_idempotencyKey_key',
      'AdvanceApplication_idempotencyKey_key',
      'AdvanceRefund_provider_providerRefundId_key',
      'AdvanceRefund_idempotencyKey_key',
      'BillingCase_jobId_key',
      'BillingCase_invoiceId_key'
    );
  IF v_unique_indexes <> 16 THEN
    RAISE EXCEPTION 'FINANCIAL_SCHEMA_UNIQUE_INDEXES: expected 16, got %', v_unique_indexes;
  END IF;

  SELECT COUNT(*) INTO v_receipt_purpose_values
  FROM pg_enum e
  JOIN pg_type t ON t.oid = e.enumtypid
  JOIN pg_namespace n ON n.oid = t.typnamespace
  WHERE n.nspname = 'public'
    AND t.typname = 'ReceiptPurpose'
    AND e.enumlabel IN ('INVOICE_PAYMENT', 'CUSTOMER_ADVANCE');
  IF v_receipt_purpose_values <> 2 THEN
    RAISE EXCEPTION 'FINANCIAL_SCHEMA_RECEIPT_PURPOSE: expected 2 enum values, got %', v_receipt_purpose_values;
  END IF;

  SELECT COUNT(*) INTO v_integrity_triggers
  FROM pg_trigger tr
  JOIN pg_class t ON t.oid = tr.tgrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND NOT tr.tgisinternal
    AND tr.tgname IN (
      'BillingCase_invoice_link_guard',
      'BillingCase_owner_guard_insert',
      'BillingCase_immutable_delete',
      'PaymentAttempt_case_integrity_insert',
      'PaymentAttempt_identity_immutable',
      'PaymentReceipt_case_integrity_insert',
      'CustomerAdvance_case_integrity_insert',
      'InvoicePaymentApplication_case_integrity_insert',
      'AdvanceApplication_case_integrity_insert',
      'PaymentReceipt_immutable',
      'CustomerAdvance_immutable',
      'InvoicePaymentApplication_immutable',
      'AdvanceApplication_immutable',
      'AdvanceRefund_immutable'
    );
  IF v_integrity_triggers <> 14 THEN
    RAISE EXCEPTION 'FINANCIAL_SCHEMA_INTEGRITY_TRIGGERS: expected 14, got %', v_integrity_triggers;
  END IF;

  RAISE NOTICE 'Financial receipt/advance PostgreSQL schema assertions passed.';
END $$;

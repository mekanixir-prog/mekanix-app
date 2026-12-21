// Test-only Worker for the additive financial schema migration on Wrangler local D1.
// No production bindings, application routes, or remote databases are used.
type D1Result = { success: boolean; results?: Array<Record<string, unknown>> };
type D1Statement = {
  bind(...values: Array<string | number | null>): D1Statement;
  run(): Promise<D1Result>;
  first<T = Record<string, unknown>>(columnName?: string): Promise<T | null>;
};
type D1Database = { prepare(query: string): D1Statement };
type Env = { DB: D1Database };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

async function run(db: D1Database, sql: string, ...values: Array<string | number | null>) {
  return db.prepare(sql).bind(...values).run();
}

async function rejects(db: D1Database, sql: string, ...values: Array<string | number | null>) {
  try {
    await run(db, sql, ...values);
    return false;
  } catch {
    return true;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      const row = await env.DB.prepare(
        'SELECT COUNT(*) AS "count" FROM sqlite_master WHERE type = \'table\' AND name IN (\'PaymentReceipt\',\'CustomerAdvance\',\'InvoicePaymentApplication\',\'AdvanceApplication\',\'AdvanceRefund\')',
      ).first<{ count: number }>();
      return json({ ok: Number(row?.count ?? 0) === 5 });
    }

    if (url.pathname !== "/exercise" || request.method !== "POST") {
      return json({ error: "NOT_FOUND" }, 404);
    }

    const db = env.DB;
    await run(db, 'INSERT INTO "Customer" ("id") VALUES (?)', "finance-test-customer");
    await run(db, 'INSERT INTO "Invoice" ("id") VALUES (?)', "finance-test-invoice");
    await run(db, 'INSERT INTO "PaymentGatewayLog" ("id") VALUES (?)', "finance-test-gateway-log");

    const receiptSql = `INSERT INTO "PaymentReceipt"
      ("id","customerId","invoiceId","gatewayLogId","purpose","provider","providerReceiptId","sourceEventKey","amountIrr","currency","verificationEvidenceHash","verifiedAt")
      VALUES (?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)`;
    await run(
      db, receiptSql,
      "finance-test-advance-receipt", "finance-test-customer", "finance-test-invoice",
      "finance-test-gateway-log", "CUSTOMER_ADVANCE", "test-provider",
      "provider-receipt-advance-1", "source-event-advance-1",
      Number(BigInt("9007199254740991")), "IRR", "sha256:test-verified-receipt",
    );
    await run(
      db,
      'INSERT INTO "CustomerAdvance" ("id","receiptId","customerId","invoiceId") VALUES (?,?,?,?)',
      "finance-test-advance", "finance-test-advance-receipt", "finance-test-customer", "finance-test-invoice",
    );
    await run(
      db,
      'INSERT INTO "AdvanceApplication" ("id","advanceId","invoiceId","amountIrr","idempotencyKey") VALUES (?,?,?,?,?)',
      "finance-test-advance-application", "finance-test-advance", "finance-test-invoice", 2500,
      "finance-test-advance-application-idem",
    );
    await run(
      db,
      'INSERT INTO "AdvanceRefund" ("id","advanceId","amountIrr","provider","providerRefundId","idempotencyKey","confirmationEvidenceHash","confirmedAt") VALUES (?,?,?,?,?,?,?,CURRENT_TIMESTAMP)',
      "finance-test-advance-refund", "finance-test-advance", 500, "test-provider", "provider-refund-1",
      "finance-test-refund-idem", "sha256:test-confirmed-refund",
    );

    await run(
      db, receiptSql,
      "finance-test-payment-receipt", "finance-test-customer", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-payment-1",
      "source-event-payment-1", 3000, "IRR", "sha256:test-invoice-payment",
    );
    await run(
      db,
      'INSERT INTO "InvoicePaymentApplication" ("id","receiptId","invoiceId","amountIrr","idempotencyKey") VALUES (?,?,?,?,?)',
      "finance-test-invoice-payment-application-part-1", "finance-test-payment-receipt",
      "finance-test-invoice", 2000, "finance-test-invoice-payment-idem-part-1",
    );
    await run(
      db,
      'INSERT INTO "InvoicePaymentApplication" ("id","receiptId","invoiceId","amountIrr","idempotencyKey") VALUES (?,?,?,?,?)',
      "finance-test-invoice-payment-application-part-2", "finance-test-payment-receipt",
      "finance-test-invoice", 1000, "finance-test-invoice-payment-idem-part-2",
    );
    await run(
      db, receiptSql,
      "finance-test-payment-receipt-2", "finance-test-customer", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-payment-2",
      "source-event-payment-2", 1500, "IRR", "sha256:test-invoice-payment-2",
    );
    await run(
      db,
      'INSERT INTO "InvoicePaymentApplication" ("id","receiptId","invoiceId","amountIrr","idempotencyKey") VALUES (?,?,?,?,?)',
      "finance-test-invoice-payment-application-2", "finance-test-payment-receipt-2",
      "finance-test-invoice", 1500, "finance-test-invoice-payment-idem-2",
    );

    const stored = await db.prepare(
      'SELECT r."amountIrr", typeof(r."amountIrr") AS "storageType", (SELECT COUNT(*) FROM "AdvanceApplication" WHERE "advanceId"=a."id") AS "applicationCount", (SELECT COUNT(*) FROM "AdvanceRefund" WHERE "advanceId"=a."id") AS "refundCount", (SELECT COUNT(*) FROM "InvoicePaymentApplication" WHERE "invoiceId"=r."invoiceId") AS "paymentApplicationCount", (SELECT COUNT(*) FROM "PaymentReceipt" WHERE "invoiceId"=r."invoiceId" AND "purpose"=\'INVOICE_PAYMENT\') AS "invoicePaymentReceiptCount" FROM "PaymentReceipt" r JOIN "CustomerAdvance" a ON a."receiptId"=r."id" WHERE r."id"=\'finance-test-advance-receipt\'',
    ).first<{ amountIrr: number; storageType: string; applicationCount: number; refundCount: number; paymentApplicationCount: number; invoicePaymentReceiptCount: number }>();

    const duplicateReceiptRejected = await rejects(
      db, receiptSql,
      "finance-test-duplicate-receipt", "finance-test-customer", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-advance-1",
      "source-event-duplicate", 100, "IRR", "sha256:duplicate",
    );
    const duplicateApplicationRejected = await rejects(
      db,
      'INSERT INTO "AdvanceApplication" ("id","advanceId","invoiceId","amountIrr","idempotencyKey") VALUES (?,?,?,?,?)',
      "finance-test-duplicate-application", "finance-test-advance", "finance-test-invoice",
      100, "finance-test-advance-application-idem",
    );
    const duplicateAdvanceRejected = await rejects(
      db,
      'INSERT INTO "CustomerAdvance" ("id","receiptId","customerId","invoiceId") VALUES (?,?,?,?)',
      "finance-test-duplicate-advance", "finance-test-advance-receipt", "finance-test-customer", "finance-test-invoice",
    );
    const duplicateSourceEventRejected = await rejects(
      db, receiptSql,
      "finance-test-duplicate-source-event", "finance-test-customer", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-new",
      "source-event-advance-1", 100, "IRR", "sha256:duplicate-source-event",
    );
    const duplicateGatewayLogRejected = await rejects(
      db, receiptSql,
      "finance-test-duplicate-gateway-log", "finance-test-customer", "finance-test-invoice",
      "finance-test-gateway-log", "INVOICE_PAYMENT", "test-provider", "provider-receipt-new-2",
      "source-event-new-2", 100, "IRR", "sha256:duplicate-gateway-log",
    );
    const duplicateRefundRejected = await rejects(
      db,
      'INSERT INTO "AdvanceRefund" ("id","advanceId","amountIrr","provider","providerRefundId","idempotencyKey","confirmationEvidenceHash","confirmedAt") VALUES (?,?,?,?,?,?,?,CURRENT_TIMESTAMP)',
      "finance-test-duplicate-refund", "finance-test-advance", 100, "test-provider", "provider-refund-1",
      "finance-test-refund-idem-duplicate", "sha256:duplicate-refund",
    );
    await run(
      db,
      'INSERT INTO "AdvanceRefund" ("id","advanceId","amountIrr","provider","providerRefundId","idempotencyKey","confirmationEvidenceHash","confirmedAt") VALUES (?,?,?,?,?,?,?,CURRENT_TIMESTAMP)',
      "finance-test-other-provider-refund", "finance-test-advance", 100, "other-provider", "provider-refund-1",
      "finance-test-other-provider-refund-idem", "sha256:other-provider-refund",
    );
    const refundProviderPairConstraintRejected = await rejects(
      db,
      'INSERT INTO "AdvanceRefund" ("id","advanceId","amountIrr","provider","providerRefundId","idempotencyKey","confirmationEvidenceHash","confirmedAt") VALUES (?,?,?,?,?,?,?,CURRENT_TIMESTAMP)',
      "finance-test-refund-missing-provider", "finance-test-advance", 100, null, "provider-refund-orphan",
      "finance-test-refund-missing-provider-idem", "sha256:missing-provider",
    );
    const duplicateInvoicePaymentApplicationRejected = await rejects(
      db,
      'INSERT INTO "InvoicePaymentApplication" ("id","receiptId","invoiceId","amountIrr","idempotencyKey") VALUES (?,?,?,?,?)',
      "finance-test-duplicate-invoice-application", "finance-test-payment-receipt",
      "finance-test-invoice", 100, "finance-test-invoice-payment-idem-part-1",
    );
    const nonPositiveRejected = await rejects(
      db, receiptSql,
      "finance-test-zero-receipt", "finance-test-customer", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-zero",
      "source-event-zero", 0, "IRR", "sha256:zero",
    );
    const unsafeIntegerRejected = await rejects(
      db, receiptSql,
      "finance-test-unsafe-receipt", "finance-test-customer", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-unsafe",
      "source-event-unsafe", 9007199254740992, "IRR", "sha256:unsafe",
    );
    const wrongCurrencyRejected = await rejects(
      db, receiptSql,
      "finance-test-wrong-currency", "finance-test-customer", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-usd",
      "source-event-usd", 100, "USD", "sha256:wrong-currency",
    );
    const invalidPurposeRejected = await rejects(
      db, receiptSql,
      "finance-test-invalid-purpose", "finance-test-customer", "finance-test-invoice",
      null, "OTHER", "test-provider", "provider-receipt-purpose",
      "source-event-purpose", 100, "IRR", "sha256:invalid-purpose",
    );
    const foreignKeyRejected = await rejects(
      db, receiptSql,
      "finance-test-orphan-receipt", "missing-customer", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-orphan",
      "source-event-orphan", 100, "IRR", "sha256:orphan",
    );

    const blankProviderRejected = await rejects(
      db, receiptSql,
      "finance-test-blank-provider", "finance-test-customer", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "   ", "provider-receipt-blank-provider",
      "source-event-blank-provider", 100, "IRR", "sha256:blank-provider",
    );
    const blankProviderReceiptIdRejected = await rejects(
      db, receiptSql,
      "finance-test-blank-provider-receipt-id", "finance-test-customer", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "   ",
      "source-event-blank-provider-receipt-id", 100, "IRR", "sha256:blank-provider-receipt-id",
    );
    const blankSourceEventKeyRejected = await rejects(
      db, receiptSql,
      "finance-test-blank-source-event", "finance-test-customer", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-blank-source-event",
      "   ", 100, "IRR", "sha256:blank-source-event",
    );
    const blankVerificationEvidenceHashRejected = await rejects(
      db, receiptSql,
      "finance-test-blank-evidence", "finance-test-customer", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-blank-evidence",
      "source-event-blank-evidence", 100, "IRR", "   ",
    );
    const blankAdvanceApplicationIdempotencyRejected = await rejects(
      db,
      'INSERT INTO "AdvanceApplication" ("id","advanceId","invoiceId","amountIrr","idempotencyKey") VALUES (?,?,?,?,?)',
      "finance-test-blank-advance-application-idem", "finance-test-advance", "finance-test-invoice",
      100, "   ",
    );
    const blankInvoicePaymentIdempotencyRejected = await rejects(
      db,
      'INSERT INTO "InvoicePaymentApplication" ("id","receiptId","invoiceId","amountIrr","idempotencyKey") VALUES (?,?,?,?,?)',
      "finance-test-blank-invoice-application-idem", "finance-test-payment-receipt",
      "finance-test-invoice", 100, "   ",
    );
    const blankRefundIdempotencyRejected = await rejects(
      db,
      'INSERT INTO "AdvanceRefund" ("id","advanceId","amountIrr","provider","providerRefundId","idempotencyKey","confirmationEvidenceHash","confirmedAt") VALUES (?,?,?,?,?,?,?,CURRENT_TIMESTAMP)',
      "finance-test-blank-refund-idem", "finance-test-advance", 100, null, null,
      "   ", "sha256:blank-refund-idem",
    );
    const blankRefundEvidenceRejected = await rejects(
      db,
      'INSERT INTO "AdvanceRefund" ("id","advanceId","amountIrr","provider","providerRefundId","idempotencyKey","confirmationEvidenceHash","confirmedAt") VALUES (?,?,?,?,?,?,?,CURRENT_TIMESTAMP)',
      "finance-test-blank-refund-evidence", "finance-test-advance", 100, null, null,
      "finance-test-blank-refund-evidence-idem", "   ",
    );

    const result = {
      ok: Boolean(stored) &&
        String(stored?.amountIrr) === "9007199254740991" &&
        stored?.storageType === "integer" &&
        Number(stored?.applicationCount) === 1 &&
        Number(stored?.refundCount) === 1 &&
        Number(stored?.paymentApplicationCount) === 3 &&
        Number(stored?.invoicePaymentReceiptCount) === 2 &&
        duplicateReceiptRejected && duplicateApplicationRejected && duplicateAdvanceRejected &&
        duplicateSourceEventRejected && duplicateGatewayLogRejected && duplicateRefundRejected &&
        refundProviderPairConstraintRejected &&
        duplicateInvoicePaymentApplicationRejected && nonPositiveRejected && unsafeIntegerRejected && wrongCurrencyRejected &&
        invalidPurposeRejected && foreignKeyRejected &&
        blankProviderRejected && blankProviderReceiptIdRejected && blankSourceEventKeyRejected &&
        blankVerificationEvidenceHashRejected && blankAdvanceApplicationIdempotencyRejected &&
        blankInvoicePaymentIdempotencyRejected && blankRefundIdempotencyRejected && blankRefundEvidenceRejected,
      maximumSafeIrrRoundTrip: String(stored?.amountIrr),
      sqliteStorageType: stored?.storageType,
      invoicePaymentReceiptCount: stored?.invoicePaymentReceiptCount,
      paymentApplicationCount: stored?.paymentApplicationCount,
      duplicateReceiptRejected,
      duplicateApplicationRejected,
      duplicateAdvanceRejected,
      duplicateSourceEventRejected,
      duplicateGatewayLogRejected,
      duplicateRefundRejected,
      refundProviderPairConstraintRejected,
      duplicateInvoicePaymentApplicationRejected,
      nonPositiveRejected,
      unsafeIntegerRejected,
      wrongCurrencyRejected,
      invalidPurposeRejected,
      foreignKeyRejected,
      blankProviderRejected,
      blankProviderReceiptIdRejected,
      blankSourceEventKeyRejected,
      blankVerificationEvidenceHashRejected,
      blankAdvanceApplicationIdempotencyRejected,
      blankInvoicePaymentIdempotencyRejected,
      blankRefundIdempotencyRejected,
      blankRefundEvidenceRejected,
    };
    return json(result, result.ok ? 200 : 500);
  },
};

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
        'SELECT COUNT(*) AS "count" FROM sqlite_master WHERE type = \'table\' AND name IN (\'BillingCase\',\'PaymentReceipt\',\'CustomerAdvance\',\'InvoicePaymentApplication\',\'AdvanceApplication\',\'AdvanceRefund\')',
      ).first<{ count: number }>();
      return json({ ok: Number(row?.count ?? 0) === 6 });
    }

    if (url.pathname !== "/exercise" || request.method !== "POST") {
      return json({ error: "NOT_FOUND" }, 404);
    }

    const db = env.DB;
    await run(db, 'INSERT INTO "Customer" ("id") VALUES (?)', "finance-test-customer");
    await run(db, 'INSERT INTO "ServiceRequest" ("id","customerId") VALUES (?,?)', "finance-test-request", "finance-test-customer");
    await run(db, 'INSERT INTO "Job" ("id","requestId") VALUES (?,?)', "finance-test-job", "finance-test-request");
    await run(db, 'INSERT INTO "BillingCase" ("id","jobId","customerId","status") VALUES (?,?,?,?)',
      "finance-test-billing-case", "finance-test-job", "finance-test-customer", "OPEN");
    await run(db, 'INSERT INTO "Customer" ("id") VALUES (?)', "other-customer");
    // A second Job/Invoice in a different BillingCase exercises cross-case rejection.
    await run(db, 'INSERT INTO "ServiceRequest" ("id","customerId") VALUES (?,?)', "finance-test-request-2", "finance-test-customer");
    await run(db, 'INSERT INTO "Job" ("id","requestId") VALUES (?,?)', "finance-test-job-2", "finance-test-request-2");
    await run(db, 'INSERT INTO "BillingCase" ("id","jobId","customerId","status") VALUES (?,?,?,?)',
      "finance-test-billing-case-2", "finance-test-job-2", "finance-test-customer", "OPEN");
    await run(db, 'INSERT INTO "PaymentGatewayLog" ("id") VALUES (?)', "finance-test-gateway-log");

    const receiptSql = `INSERT INTO "PaymentReceipt"
      ("id","customerId","billingCaseId","invoiceId","gatewayLogId","purpose","provider","providerReceiptId","sourceEventKey","amountIrr","currency","verificationEvidenceHash","verifiedAt")
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)`;
    await run(
      db, receiptSql,
      "finance-test-advance-receipt", "finance-test-customer", "finance-test-billing-case", null,
      "finance-test-gateway-log", "CUSTOMER_ADVANCE", "test-provider",
      "provider-receipt-advance-1", "source-event-advance-1",
      Number(BigInt("9007199254740991")), "IRR", "sha256:test-verified-receipt",
    );
    await run(
      db,
      'INSERT INTO "CustomerAdvance" ("id","receiptId","customerId","billingCaseId") VALUES (?,?,?,?)',
      "finance-test-advance", "finance-test-advance-receipt", "finance-test-customer", "finance-test-billing-case",
    );
    // The advance exists before the final invoice. Link the same BillingCase
    // only after the invoice is actually issued.
    await run(db, 'INSERT INTO "Invoice" ("id","jobId") VALUES (?,?)', "finance-test-invoice", "finance-test-job");
    await run(db, 'UPDATE "BillingCase" SET "invoiceId" = ?, "status" = ? WHERE "id" = ?',
      "finance-test-invoice", "INVOICED", "finance-test-billing-case");
    await run(db, 'INSERT INTO "Invoice" ("id","jobId") VALUES (?,?)', "finance-test-invoice-2", "finance-test-job-2");
    await run(db, 'UPDATE "BillingCase" SET "invoiceId" = ?, "status" = ? WHERE "id" = ?',
      "finance-test-invoice-2", "INVOICED", "finance-test-billing-case-2");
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
      "finance-test-payment-receipt", "finance-test-customer", "finance-test-billing-case", "finance-test-invoice",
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
      "finance-test-payment-receipt-2", "finance-test-customer", "finance-test-billing-case", "finance-test-invoice",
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
      `SELECT r."amountIrr", typeof(r."amountIrr") AS "storageType",
        (SELECT COUNT(*) FROM "AdvanceApplication" WHERE "advanceId"=a."id") AS "applicationCount",
        (SELECT COUNT(*) FROM "AdvanceRefund" WHERE "advanceId"=a."id") AS "refundCount",
        (SELECT COUNT(*) FROM "InvoicePaymentApplication" WHERE "invoiceId"=bc."invoiceId") AS "paymentApplicationCount",
        (SELECT COUNT(*) FROM "PaymentReceipt" WHERE "invoiceId"=bc."invoiceId" AND "purpose"='INVOICE_PAYMENT') AS "invoicePaymentReceiptCount",
        r."invoiceId" AS "receiptInvoiceId", 
        bc."invoiceId" AS "billingCaseInvoiceId"
       FROM "PaymentReceipt" r
       JOIN "CustomerAdvance" a ON a."receiptId"=r."id"
       JOIN "BillingCase" bc ON bc."id"=r."billingCaseId"
       WHERE r."id"='finance-test-advance-receipt'`,
    ).first<{ amountIrr: number; storageType: string; applicationCount: number; refundCount: number; paymentApplicationCount: number; invoicePaymentReceiptCount: number; receiptInvoiceId: string | null; billingCaseInvoiceId: string | null }>();
    const legacyBackfill = await db.prepare(
      `SELECT r."billingCaseId", r."invoiceId", a."billingCaseId" AS "advanceBillingCaseId",
         bc."invoiceId" AS "caseInvoiceId"
       FROM "PaymentReceipt" r
       JOIN "CustomerAdvance" a ON a."receiptId"=r."id"
       JOIN "BillingCase" bc ON bc."id"=r."billingCaseId"
       WHERE r."id"='fin-core-backfill-receipt'`,
    ).first<{ billingCaseId: string; invoiceId: string | null; advanceBillingCaseId: string; caseInvoiceId: string }>();

    const duplicateReceiptRejected = await rejects(
      db, receiptSql,
      "finance-test-duplicate-receipt", "finance-test-customer", "finance-test-billing-case", "finance-test-invoice",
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
      'INSERT INTO "CustomerAdvance" ("id","receiptId","customerId","billingCaseId") VALUES (?,?,?,?)',
      "finance-test-duplicate-advance", "finance-test-advance-receipt", "finance-test-customer", "finance-test-billing-case",
    );
    const duplicateSourceEventRejected = await rejects(
      db, receiptSql,
      "finance-test-duplicate-source-event", "finance-test-customer", "finance-test-billing-case", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-new",
      "source-event-advance-1", 100, "IRR", "sha256:duplicate-source-event",
    );
    const duplicateGatewayLogRejected = await rejects(
      db, receiptSql,
      "finance-test-duplicate-gateway-log", "finance-test-customer", "finance-test-billing-case", "finance-test-invoice",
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
      "finance-test-zero-receipt", "finance-test-customer", "finance-test-billing-case", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-zero",
      "source-event-zero", 0, "IRR", "sha256:zero",
    );
    const unsafeIntegerRejected = await rejects(
      db, receiptSql,
      "finance-test-unsafe-receipt", "finance-test-customer", "finance-test-billing-case", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-unsafe",
      "source-event-unsafe", 9007199254740992, "IRR", "sha256:unsafe",
    );
    const wrongCurrencyRejected = await rejects(
      db, receiptSql,
      "finance-test-wrong-currency", "finance-test-customer", "finance-test-billing-case", "finance-test-invoice",
      null, "INVOICE_PAYMENT", "test-provider", "provider-receipt-usd",
      "source-event-usd", 100, "USD", "sha256:wrong-currency",
    );
    const invalidPurposeRejected = await rejects(
      db, receiptSql,
      "finance-test-invalid-purpose", "finance-test-customer", "finance-test-billing-case", "finance-test-invoice",
      null, "OTHER", "test-provider", "provider-receipt-purpose",
      "source-event-purpose", 100, "IRR", "sha256:invalid-purpose",
    );
    const foreignKeyRejected = await rejects(
      db, receiptSql,
      "finance-test-orphan-receipt", "finance-test-customer", "finance-test-billing-case", null,
      "missing-gateway-log", "CUSTOMER_ADVANCE", "test-provider", "provider-receipt-orphan",
      "source-event-orphan", 100, "IRR", "sha256:orphan",
    );
    const receiptWrongCaseRejected = await rejects(
      db, receiptSql,
      "finance-test-receipt-wrong-case", "finance-test-customer", "finance-test-billing-case",
      "finance-test-invoice-2", null, "INVOICE_PAYMENT", "test-provider",
      "provider-receipt-wrong-case", "source-event-wrong-case", 100, "IRR", "sha256:wrong-case",
    );
    const receiptWrongOwnerRejected = await rejects(
      db, receiptSql,
      "finance-test-receipt-wrong-owner", "other-customer", "finance-test-billing-case", null,
      null, "CUSTOMER_ADVANCE", "test-provider", "provider-receipt-wrong-owner",
      "source-event-wrong-owner", 100, "IRR", "sha256:wrong-owner",
    );
    const billingCaseWrongOwnerRejected = await rejects(
      db,
      'INSERT INTO "BillingCase" ("id","jobId","customerId","status") VALUES (?,?,?,?)',
      "finance-test-wrong-owner-case", "finance-test-job", "other-customer", "OPEN",
    );
    const billingCaseWrongInvoiceRejected = await rejects(
      db,
      'INSERT INTO "BillingCase" ("id","jobId","customerId","invoiceId","status") VALUES (?,?,?,?,?)',
      "finance-test-wrong-invoice-case", "finance-test-job", "finance-test-customer", "finance-test-invoice-2", "INVOICED",
    );
    const billingCaseDeleteRejected = await rejects(
      db,
      'DELETE FROM "BillingCase" WHERE "id" = ?',
      "finance-test-billing-case",
    );
    const advanceFromInvoiceReceiptRejected = await rejects(
      db,
      'INSERT INTO "CustomerAdvance" ("id","receiptId","customerId","billingCaseId") VALUES (?,?,?,?)',
      "finance-test-advance-from-invoice", "finance-test-payment-receipt", "finance-test-customer", "finance-test-billing-case",
    );
    const invoiceApplicationFromAdvanceRejected = await rejects(
      db,
      'INSERT INTO "InvoicePaymentApplication" ("id","receiptId","invoiceId","amountIrr","idempotencyKey") VALUES (?,?,?,?,?)',
      "finance-test-invoice-application-from-advance", "finance-test-advance-receipt",
      "finance-test-invoice", 100, "finance-test-invoice-application-from-advance-idem",
    );
    const advanceApplicationCrossCaseRejected = await rejects(
      db,
      'INSERT INTO "AdvanceApplication" ("id","advanceId","invoiceId","amountIrr","idempotencyKey") VALUES (?,?,?,?,?)',
      "finance-test-advance-cross-case", "finance-test-advance",
      "finance-test-invoice-2", 100, "finance-test-advance-cross-case-idem",
    );
    const receiptImmutableRejected = await rejects(
      db,
      'UPDATE "PaymentReceipt" SET "amountIrr" = 200 WHERE "id" = ?',
      "finance-test-advance-receipt",
    );
    const advanceImmutableRejected = await rejects(
      db,
      'DELETE FROM "CustomerAdvance" WHERE "id" = ?',
      "finance-test-advance",
    );
    const applicationImmutableRejected = await rejects(
      db,
      'UPDATE "AdvanceApplication" SET "amountIrr" = 100 WHERE "id" = ?',
      "finance-test-advance-application",
    );
    const refundImmutableRejected = await rejects(
      db,
      'DELETE FROM "AdvanceRefund" WHERE "id" = ?',
      "finance-test-advance-refund",
    );
    const billingCaseInvoiceImmutableRejected = await rejects(
      db,
      'UPDATE "BillingCase" SET "invoiceId" = NULL WHERE "id" = ?',
      "finance-test-billing-case",
    );

    const blankProviderRejected = await rejects(
      db, receiptSql,
      "finance-test-blank-provider", "finance-test-customer", "finance-test-billing-case", null,
      null, "CUSTOMER_ADVANCE", "   ", "provider-receipt-blank-provider",
      "source-event-blank-provider", 100, "IRR", "sha256:blank-provider",
    );
    const blankProviderReceiptIdRejected = await rejects(
      db, receiptSql,
      "finance-test-blank-provider-receipt-id", "finance-test-customer", "finance-test-billing-case", null,
      null, "CUSTOMER_ADVANCE", "test-provider", "   ",
      "source-event-blank-provider-receipt-id", 100, "IRR", "sha256:blank-provider-receipt-id",
    );
    const blankSourceEventKeyRejected = await rejects(
      db, receiptSql,
      "finance-test-blank-source-event", "finance-test-customer", "finance-test-billing-case", null,
      null, "CUSTOMER_ADVANCE", "test-provider", "provider-receipt-blank-source-event",
      "   ", 100, "IRR", "sha256:blank-source-event",
    );
    const blankVerificationEvidenceHashRejected = await rejects(
      db, receiptSql,
      "finance-test-blank-evidence", "finance-test-customer", "finance-test-billing-case", null,
      null, "CUSTOMER_ADVANCE", "test-provider", "provider-receipt-blank-evidence",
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
        stored?.receiptInvoiceId === null &&
        stored?.billingCaseInvoiceId === "finance-test-invoice" &&
        Boolean(legacyBackfill) &&
        legacyBackfill?.billingCaseId === legacyBackfill?.advanceBillingCaseId &&
        legacyBackfill?.invoiceId === null &&
        legacyBackfill?.caseInvoiceId === "fin-core-backfill-invoice" &&
        duplicateReceiptRejected && duplicateApplicationRejected && duplicateAdvanceRejected &&
        duplicateSourceEventRejected && duplicateGatewayLogRejected && duplicateRefundRejected &&
        refundProviderPairConstraintRejected &&
        duplicateInvoicePaymentApplicationRejected && nonPositiveRejected && unsafeIntegerRejected && wrongCurrencyRejected &&
        invalidPurposeRejected && foreignKeyRejected &&
        receiptWrongCaseRejected && receiptWrongOwnerRejected && billingCaseWrongOwnerRejected &&
        billingCaseWrongInvoiceRejected && billingCaseDeleteRejected && advanceFromInvoiceReceiptRejected && invoiceApplicationFromAdvanceRejected &&
        advanceApplicationCrossCaseRejected && receiptImmutableRejected &&
        advanceImmutableRejected && applicationImmutableRejected && refundImmutableRejected && billingCaseInvoiceImmutableRejected &&
        blankProviderRejected && blankProviderReceiptIdRejected && blankSourceEventKeyRejected &&
        blankVerificationEvidenceHashRejected && blankAdvanceApplicationIdempotencyRejected &&
        blankInvoicePaymentIdempotencyRejected && blankRefundIdempotencyRejected && blankRefundEvidenceRejected,
      maximumSafeIrrRoundTrip: String(stored?.amountIrr),
      sqliteStorageType: stored?.storageType,
      invoicePaymentReceiptCount: stored?.invoicePaymentReceiptCount,
      receiptInvoiceId: stored?.receiptInvoiceId ?? "UNDEFINED",
      billingCaseInvoiceId: stored?.billingCaseInvoiceId ?? "UNDEFINED",
      preInvoiceAdvanceStored: stored?.receiptInvoiceId === null,
      legacyBackfill: legacyBackfill ?? null,
      legacyBackfillPreserved: Boolean(legacyBackfill) && legacyBackfill?.caseInvoiceId === "fin-core-backfill-invoice",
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
      receiptWrongCaseRejected,
      receiptWrongOwnerRejected,
      billingCaseWrongOwnerRejected,
      billingCaseWrongInvoiceRejected,
      billingCaseDeleteRejected,
      advanceFromInvoiceReceiptRejected,
      invoiceApplicationFromAdvanceRejected,
      advanceApplicationCrossCaseRejected,
      receiptImmutableRejected,
      advanceImmutableRejected,
      applicationImmutableRejected,
      refundImmutableRejected,
      billingCaseInvoiceImmutableRejected,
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

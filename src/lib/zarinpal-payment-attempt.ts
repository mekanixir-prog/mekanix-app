import type { PrismaClient } from "@prisma/client";
import { getD1Binding } from "@/lib/idempotency";

type VerifiedReceiptInput = {
  orderId: string;
  authority: string;
  amountIrr: number;
  providerReferenceId: string;
  verificationEvidenceHash: string;
  verifiedAt: Date;
};

function assertVerifiedInput(input: VerifiedReceiptInput): void {
  if (
    !input.orderId.trim() ||
    !input.authority.trim() ||
    !input.providerReferenceId.trim() ||
    !/^sha256:[a-f0-9]{64}$/.test(input.verificationEvidenceHash) ||
    !Number.isSafeInteger(input.amountIrr) ||
    input.amountIrr <= 0
  ) {
    throw new Error("Invalid verified Zarinpal receipt input");
  }
}

async function ensureVerifiedReceiptClassification(
  tx: any,
  attempt: any,
  receipt: any,
  providerReferenceId: string,
  amountIrr: number,
  verificationEvidenceHash: string,
  createdAt: Date,
): Promise<void> {
  const expectedVerifiedAt = attempt.verifiedAt ?? createdAt;
  if (
    receipt.paymentAttemptId !== attempt.id ||
    receipt.purpose !== attempt.purpose ||
    receipt.provider !== "ZARINPAL" ||
    receipt.providerReceiptId !== providerReferenceId ||
    receipt.sourceEventKey !== "zarinpal:" + providerReferenceId ||
    receipt.verificationEvidenceHash !== verificationEvidenceHash ||
    Number(receipt.amountIrr) !== amountIrr ||
    receipt.currency !== "IRR" ||
    receipt.customerId !== attempt.billingCase.customerId ||
    receipt.billingCaseId !== attempt.billingCaseId ||
    receipt.invoiceId !== attempt.invoiceId ||
    !(receipt.verifiedAt instanceof Date) ||
    receipt.verifiedAt.getTime() !== expectedVerifiedAt.getTime()
  ) {
    throw new Error("Verified receipt classification identity does not match its source attempt");
  }

  if (attempt.purpose === "CUSTOMER_ADVANCE") {
    if (attempt.invoiceId !== null || receipt.invoiceId !== null) {
      throw new Error("A customer advance receipt must remain pre-invoice and belong only to its BillingCase");
    }
    const advance = await tx.customerAdvance.upsert({
      where: { receiptId: receipt.id },
      create: {
        receiptId: receipt.id,
        customerId: receipt.customerId,
        billingCaseId: receipt.billingCaseId,
        createdAt,
      },
      update: {},
    });
    if (
      advance.receiptId !== receipt.id ||
      advance.customerId !== receipt.customerId ||
      advance.billingCaseId !== receipt.billingCaseId
    ) {
      throw new Error("Customer advance already exists with conflicting ownership");
    }
    return;
  }

  if (attempt.purpose === "INVOICE_PAYMENT") {
    if (
      !attempt.invoiceId ||
      attempt.billingCase.invoiceId !== attempt.invoiceId ||
      receipt.invoiceId !== attempt.invoiceId
    ) {
      throw new Error("An invoice-payment receipt must reference the invoice in its BillingCase");
    }
    const idempotencyKey = `zarinpal:${providerReferenceId}:invoice-payment:v1`;
    const application = await tx.invoicePaymentApplication.upsert({
      where: { idempotencyKey },
      create: {
        receiptId: receipt.id,
        invoiceId: attempt.invoiceId,
        amountIrr: BigInt(amountIrr),
        idempotencyKey,
        createdAt,
      },
      update: {},
    });
    if (
      application.receiptId !== receipt.id ||
      application.invoiceId !== attempt.invoiceId ||
      application.amountIrr !== BigInt(amountIrr)
    ) {
      throw new Error("Invoice payment application already exists with conflicting identity or amount");
    }
    return;
  }

  throw new Error("Unsupported verified receipt purpose");
}

/**
 * Atomically transitions the persisted attempt and ingests its normalized
 * provider-verified receipt. This intentionally does not mark the invoice
 * paid, apply customer advance, activate VIP, or credit a wallet.
 *
 * D1 uses a transactional batch; PostgreSQL/SQLite Prisma uses a transaction.
 * Repeated callbacks return the existing receipt only when all identities match.
 */
export async function recordZarinpalVerifiedReceiptAtomically(
  db: PrismaClient,
  input: VerifiedReceiptInput,
): Promise<{ receiptId: string; alreadyRecorded: boolean }> {
  assertVerifiedInput(input);

  const d1 = await getD1Binding();
  if (d1) {
    const now = input.verifiedAt.toISOString();
    const lockBillingCase = d1.prepare(
      'UPDATE "BillingCase" SET "updatedAt" = ? WHERE "id" = (' +
      'SELECT "billingCaseId" FROM "PaymentAttempt" WHERE "orderId" = ? AND "provider" = \'ZARINPAL\' ' +
      'AND "providerAuthority" = ? AND "amountIrr" = ? AND "currency" = \'IRR\' AND "financialUnitStatus" = \'VERIFIED_IRR\' ' +
      'AND ("status" IN (\'REDIRECT_READY\',\'CALLBACK_RECEIVED\',\'VERIFYING\',\'REVIEW_REQUIRED\') ' +
      'OR ("status" = \'VERIFIED\' AND "providerReferenceId" = ?)))'
    ).bind(now, input.orderId, input.authority, input.amountIrr, input.providerReferenceId);
    const assertBillingCaseLock = d1.prepare(
      'SELECT CASE WHEN changes() = 1 THEN 1 ELSE json_extract(\'not-json\', \'$\') END'
    );

    const updateAttempt = d1.prepare(
      'UPDATE "PaymentAttempt" SET "status" = \'VERIFIED\', "activeInvoiceId" = NULL, "providerReferenceId" = ?, "verificationEvidenceHash" = ?, "verifiedAt" = COALESCE("verifiedAt", ?), "callbackReceivedAt" = COALESCE("callbackReceivedAt", ?), "updatedAt" = ? ' +
      'WHERE "orderId" = ? AND "provider" = \'ZARINPAL\' AND "providerAuthority" = ? AND "amountIrr" = ? AND "currency" = \'IRR\' AND "financialUnitStatus" = \'VERIFIED_IRR\' ' +
      'AND ("status" IN (\'REDIRECT_READY\', \'CALLBACK_RECEIVED\', \'VERIFYING\', \'REVIEW_REQUIRED\') OR ("status" = \'VERIFIED\' AND "providerReferenceId" = ?))'
    ).bind(
      input.providerReferenceId, input.verificationEvidenceHash, now, now, now,
      input.orderId, input.authority, input.amountIrr, input.providerReferenceId,
    );

    const insertReceipt = d1.prepare(
      'INSERT INTO "PaymentReceipt" ("id", "customerId", "billingCaseId", "invoiceId", "gatewayLogId", "paymentAttemptId", "purpose", "provider", "providerReceiptId", "sourceEventKey", "amountIrr", "currency", "verificationEvidenceHash", "verifiedAt", "createdAt") ' +
      'SELECT ?, bc."customerId", a."billingCaseId", a."invoiceId", NULL, a."id", a."purpose", a."provider", ?, ?, a."amountIrr", \'IRR\', ?, ?, ? ' +
      'FROM "PaymentAttempt" a JOIN "BillingCase" bc ON bc."id" = a."billingCaseId" ' +
      'WHERE a."orderId" = ? AND a."provider" = \'ZARINPAL\' AND a."providerAuthority" = ? AND a."status" = \'VERIFIED\' AND a."providerReferenceId" = ? AND a."amountIrr" = ? ' +
      'ON CONFLICT("paymentAttemptId") DO NOTHING'
    ).bind(
      crypto.randomUUID(), input.providerReferenceId, `zarinpal:${input.providerReferenceId}`,
      input.verificationEvidenceHash, now, now, input.orderId, input.authority,
      input.providerReferenceId, input.amountIrr,
    );

    const assertReceipt = d1.prepare(
      'SELECT CASE WHEN EXISTS (' +
      'SELECT 1 FROM "PaymentAttempt" a JOIN "BillingCase" bc ON bc."id" = a."billingCaseId" ' +
      'JOIN "Customer" c ON c."id" = bc."customerId" ' +
      'JOIN "PaymentReceipt" r ON r."paymentAttemptId" = a."id" ' +
      'WHERE a."orderId" = ? AND a."provider" = \'ZARINPAL\' AND a."providerAuthority" = ? AND a."status" = \'VERIFIED\' ' +
      'AND a."providerReferenceId" = ? AND a."amountIrr" = ? AND r."provider" = \'ZARINPAL\' AND r."providerReceiptId" = ? ' +
      'AND r."paymentAttemptId" = a."id" AND r."purpose" = a."purpose" AND r."invoiceId" IS a."invoiceId" ' +
      'AND r."billingCaseId" = a."billingCaseId" AND r."customerId" = bc."customerId" ' +
      'AND a."payerUserId" = c."userId" ' +
      'AND (a."purpose" <> \'INVOICE_PAYMENT\' OR bc."invoiceId" = a."invoiceId") ' +
      'AND r."sourceEventKey" = \'zarinpal:\' || r."providerReceiptId" ' +
      'AND r."amountIrr" = a."amountIrr" AND r."currency" = \'IRR\' AND r."verificationEvidenceHash" = ? ' +
      'AND a."verificationEvidenceHash" = ? AND r."verifiedAt" = a."verifiedAt"' +
      ') THEN 1 ELSE json_extract(\'not-json\', \'$\') END'
    ).bind(
      input.orderId, input.authority, input.providerReferenceId, input.amountIrr,
      input.providerReferenceId, input.verificationEvidenceHash, input.verificationEvidenceHash,
    );

    const invoiceApplicationKey = `zarinpal:${input.providerReferenceId}:invoice-payment:v1`;
    const insertCustomerAdvance = d1.prepare(
      'INSERT INTO "CustomerAdvance" ("id", "receiptId", "customerId", "billingCaseId", "createdAt") ' +
      'SELECT ?, r."id", r."customerId", r."billingCaseId", ? FROM "PaymentReceipt" r ' +
      'JOIN "PaymentAttempt" a ON a."id" = r."paymentAttemptId" ' +
      'WHERE a."orderId" = ? AND a."purpose" = \'CUSTOMER_ADVANCE\' AND a."invoiceId" IS NULL ' +
      'AND r."purpose" = \'CUSTOMER_ADVANCE\' AND r."invoiceId" IS NULL ' +
      'ON CONFLICT("receiptId") DO NOTHING'
    ).bind(crypto.randomUUID(), now, input.orderId);
    const insertInvoicePaymentApplication = d1.prepare(
      'INSERT INTO "InvoicePaymentApplication" ("id", "receiptId", "invoiceId", "amountIrr", "idempotencyKey", "createdAt") ' +
      'SELECT ?, r."id", r."invoiceId", r."amountIrr", ?, ? FROM "PaymentReceipt" r ' +
      'JOIN "PaymentAttempt" a ON a."id" = r."paymentAttemptId" ' +
      'WHERE a."orderId" = ? AND a."purpose" = \'INVOICE_PAYMENT\' AND r."purpose" = \'INVOICE_PAYMENT\' ' +
      'AND r."invoiceId" IS NOT NULL AND r."invoiceId" = a."invoiceId" ' +
      'AND EXISTS (SELECT 1 FROM "BillingCase" bc WHERE bc."id" = a."billingCaseId" AND bc."invoiceId" = a."invoiceId") ' +
      'ON CONFLICT("idempotencyKey") DO NOTHING'
    ).bind(crypto.randomUUID(), invoiceApplicationKey, now, input.orderId);
    const assertClassification = d1.prepare(
      'SELECT CASE WHEN EXISTS (' +
      'SELECT 1 FROM "PaymentAttempt" a JOIN "PaymentReceipt" r ON r."paymentAttemptId" = a."id" ' +
      'WHERE a."orderId" = ? AND (' +
      '(a."purpose" = \'CUSTOMER_ADVANCE\' AND a."invoiceId" IS NULL AND r."invoiceId" IS NULL AND r."purpose" = \'CUSTOMER_ADVANCE\' AND EXISTS (' +
      'SELECT 1 FROM "CustomerAdvance" ca WHERE ca."receiptId" = r."id" AND ca."customerId" = r."customerId" AND ca."billingCaseId" = r."billingCaseId")) ' +
      'OR (a."purpose" = \'INVOICE_PAYMENT\' AND r."purpose" = \'INVOICE_PAYMENT\' AND r."invoiceId" IS NOT NULL AND r."invoiceId" = a."invoiceId" ' +
      'AND EXISTS (SELECT 1 FROM "BillingCase" bc WHERE bc."id" = a."billingCaseId" AND bc."invoiceId" = a."invoiceId") AND EXISTS (' +
      'SELECT 1 FROM "InvoicePaymentApplication" ipa WHERE ipa."receiptId" = r."id" AND ipa."invoiceId" = r."invoiceId" ' +
      'AND ipa."amountIrr" = r."amountIrr" AND ipa."idempotencyKey" = ?)))' +
      ') THEN 1 ELSE json_extract(\'not-json\', \'$\') END'
    ).bind(input.orderId, invoiceApplicationKey);

    const insertPostingTask = d1.prepare(
      'INSERT INTO "FinancialPostingTask" ("id", "sourceEventKey", "sourceType", "sourceId", "eventType", "billingCaseId", "invoiceId", "amountIrr", "state", "attemptCount", "nextAttemptAt", "createdAt", "updatedAt") ' +
      'SELECT ?, \'mekanix:verified-receipt:\' || r."id" || \':v1\', \'PaymentReceipt\', r."id", ' +
      'CASE WHEN r."purpose" = \'INVOICE_PAYMENT\' THEN \'ZARINPAL_INVOICE_RECEIPT\' ELSE \'ZARINPAL_CUSTOMER_ADVANCE_RECEIPT\' END, ' +
      'r."billingCaseId", r."invoiceId", r."amountIrr", \'PENDING\', 0, ?, ?, ? ' +
      'FROM "PaymentReceipt" r JOIN "PaymentAttempt" a ON a."id" = r."paymentAttemptId" ' +
      'WHERE a."orderId" = ? AND a."provider" = \'ZARINPAL\' AND a."status" = \'VERIFIED\' ' +
      'AND a."providerAuthority" = ? AND a."providerReferenceId" = ? AND a."amountIrr" = ? ' +
      'ON CONFLICT("sourceEventKey") DO UPDATE SET "updatedAt" = excluded."updatedAt"'
    ).bind(
      crypto.randomUUID(), now, now, now, input.orderId, input.authority,
      input.providerReferenceId, input.amountIrr,
    );
    const assertPostingTask = d1.prepare(
      'SELECT CASE WHEN EXISTS (' +
      'SELECT 1 FROM "FinancialPostingTask" t JOIN "PaymentReceipt" r ON t."sourceId" = r."id" ' +
      'JOIN "PaymentAttempt" a ON a."id" = r."paymentAttemptId" ' +
      'WHERE a."orderId" = ? AND a."providerAuthority" = ? AND a."providerReferenceId" = ? ' +
      'AND t."sourceEventKey" = \'mekanix:verified-receipt:\' || r."id" || \':v1\' ' +
      'AND t."sourceType" = \'PaymentReceipt\' AND t."sourceId" = r."id" ' +
      'AND t."eventType" = CASE WHEN r."purpose" = \'INVOICE_PAYMENT\' THEN \'ZARINPAL_INVOICE_RECEIPT\' ELSE \'ZARINPAL_CUSTOMER_ADVANCE_RECEIPT\' END ' +
      'AND t."billingCaseId" = r."billingCaseId" AND t."invoiceId" IS r."invoiceId" ' +
      'AND t."amountIrr" = r."amountIrr") THEN 1 ELSE json_extract(\'not-json\', \'$\') END'
    ).bind(input.orderId, input.authority, input.providerReferenceId);

    const batchResults = await d1.batch([
      lockBillingCase, assertBillingCaseLock,
      updateAttempt, insertReceipt, assertReceipt,
      insertCustomerAdvance, insertInvoicePaymentApplication, assertClassification,
      insertPostingTask, assertPostingTask,
    ]);
    const receiptInsertChanges = batchResults[3]?.meta?.changes;
    if (typeof receiptInsertChanges !== "number") {
      throw new Error("Unable to determine whether the Zarinpal receipt was newly inserted or replayed");
    }
    const receipt = await d1.prepare(
      'SELECT "id" FROM "PaymentReceipt" WHERE "paymentAttemptId" = (SELECT "id" FROM "PaymentAttempt" WHERE "orderId" = ?)'
    ).bind(input.orderId).first<{ id: string }>();
    if (!receipt?.id) throw new Error("Verified Zarinpal receipt was not persisted");
    return { receiptId: receipt.id, alreadyRecorded: receiptInsertChanges === 0 };
  }

  return db.$transaction(async (tx) => {
    const attempt = await tx.paymentAttempt.findUnique({
      where: { orderId: input.orderId },
      include: {
        billingCase: {
          select: { customerId: true, invoiceId: true, customer: { select: { userId: true } } },
        },
        receipt: true,
      },
    });
    if (
      !attempt ||
      attempt.provider !== "ZARINPAL" ||
      attempt.providerAuthority !== input.authority ||
      Number(attempt.amountIrr) !== input.amountIrr ||
      attempt.currency !== "IRR" ||
      attempt.financialUnitStatus !== "VERIFIED_IRR" ||
      attempt.payerUserId !== attempt.billingCase.customer.userId ||
      (attempt.status === "VERIFIED" && attempt.verificationEvidenceHash !== input.verificationEvidenceHash)
    ) {
      throw new Error("Persisted payment attempt does not match verified Zarinpal response");
    }

    const billingCaseLock = await tx.billingCase.updateMany({
      where: {
        id: attempt.billingCaseId,
        customerId: attempt.billingCase.customerId,
      },
      data: { updatedAt: input.verifiedAt },
    });
    if (billingCaseLock.count !== 1) {
      throw new Error("Unable to acquire the BillingCase financial fence for verified receipt ingestion");
    }

    if (attempt.status === "VERIFIED" && attempt.receipt) {
      const existing = attempt.receipt;
      if (
        attempt.providerReferenceId !== input.providerReferenceId ||
        existing.provider !== "ZARINPAL" ||
        existing.providerReceiptId !== input.providerReferenceId ||
        Number(existing.amountIrr) !== input.amountIrr ||
        existing.verificationEvidenceHash !== input.verificationEvidenceHash
      ) {
        throw new Error("Duplicate Zarinpal callback conflicts with the recorded receipt");
      }
      await ensureVerifiedReceiptClassification(tx, attempt, existing, input.providerReferenceId, input.amountIrr, input.verificationEvidenceHash, input.verifiedAt);
      const eventType = attempt.purpose === "INVOICE_PAYMENT"
        ? "ZARINPAL_INVOICE_RECEIPT"
        : "ZARINPAL_CUSTOMER_ADVANCE_RECEIPT";
      const sourceEventKey = "mekanix:verified-receipt:" + existing.id + ":v1";
      await tx.financialPostingTask.upsert({
        where: { sourceEventKey },
        create: {
          sourceEventKey,
          sourceType: "PaymentReceipt",
          sourceId: existing.id,
          eventType,
          billingCaseId: attempt.billingCaseId,
          invoiceId: attempt.invoiceId,
          amountIrr: BigInt(input.amountIrr),
          state: "PENDING",
          nextAttemptAt: input.verifiedAt,
        },
        update: { updatedAt: input.verifiedAt },
      });
      return { receiptId: existing.id, alreadyRecorded: true };
    }

    const transition = await tx.paymentAttempt.updateMany({
      where: {
        id: attempt.id,
        provider: "ZARINPAL",
        providerAuthority: input.authority,
        amountIrr: BigInt(input.amountIrr),
        currency: "IRR",
        financialUnitStatus: "VERIFIED_IRR",
        status: { in: ["REDIRECT_READY", "CALLBACK_RECEIVED", "VERIFYING", "REVIEW_REQUIRED"] },
      },
      data: {
        status: "VERIFIED",
        activeInvoiceId: null,
        providerReferenceId: input.providerReferenceId,
        verificationEvidenceHash: input.verificationEvidenceHash,
        verifiedAt: input.verifiedAt,
        callbackReceivedAt: attempt.callbackReceivedAt ?? input.verifiedAt,
      },
    });
    if (transition.count !== 1) {
      throw new Error("Payment attempt is not in a verifiable state");
    }

    const receipt = await tx.paymentReceipt.create({
      data: {
        customerId: attempt.billingCase.customerId,
        billingCaseId: attempt.billingCaseId,
        invoiceId: attempt.invoiceId,
        paymentAttemptId: attempt.id,
        purpose: attempt.purpose,
        provider: "ZARINPAL",
        providerReceiptId: input.providerReferenceId,
        sourceEventKey: `zarinpal:${input.providerReferenceId}`,
        amountIrr: BigInt(input.amountIrr),
        currency: "IRR",
        verificationEvidenceHash: input.verificationEvidenceHash,
        verifiedAt: input.verifiedAt,
      },
    });
    await ensureVerifiedReceiptClassification(tx, attempt, receipt, input.providerReferenceId, input.amountIrr, input.verificationEvidenceHash, input.verifiedAt);
    const eventType = attempt.purpose === "INVOICE_PAYMENT"
      ? "ZARINPAL_INVOICE_RECEIPT"
      : "ZARINPAL_CUSTOMER_ADVANCE_RECEIPT";
    const sourceEventKey = "mekanix:verified-receipt:" + receipt.id + ":v1";
    await tx.financialPostingTask.upsert({
      where: { sourceEventKey },
      create: {
        sourceEventKey,
        sourceType: "PaymentReceipt",
        sourceId: receipt.id,
        eventType,
        billingCaseId: attempt.billingCaseId,
        invoiceId: attempt.invoiceId,
        amountIrr: BigInt(input.amountIrr),
        state: "PENDING",
        nextAttemptAt: input.verifiedAt,
      },
      update: { updatedAt: input.verifiedAt },
    });
    return { receiptId: receipt.id, alreadyRecorded: false };
  }, { isolationLevel: "Serializable" });
}

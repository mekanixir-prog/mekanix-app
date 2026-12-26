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
      'SELECT 1 FROM "PaymentAttempt" a JOIN "PaymentReceipt" r ON r."paymentAttemptId" = a."id" ' +
      'WHERE a."orderId" = ? AND a."provider" = \'ZARINPAL\' AND a."providerAuthority" = ? AND a."status" = \'VERIFIED\' ' +
      'AND a."providerReferenceId" = ? AND a."amountIrr" = ? AND r."provider" = \'ZARINPAL\' AND r."providerReceiptId" = ? ' +
      'AND r."amountIrr" = a."amountIrr" AND r."currency" = \'IRR\' AND r."verificationEvidenceHash" = ?' +
      ') THEN 1 ELSE json_extract(\'not-json\', \'$\') END'
    ).bind(
      input.orderId, input.authority, input.providerReferenceId, input.amountIrr,
      input.providerReferenceId, input.verificationEvidenceHash,
    );

    const batchResults = await d1.batch([updateAttempt, insertReceipt, assertReceipt]);
    const receiptInsertChanges = batchResults[1]?.meta?.changes;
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
      include: { billingCase: { select: { customerId: true, invoiceId: true } }, receipt: true },
    });
    if (
      !attempt ||
      attempt.provider !== "ZARINPAL" ||
      attempt.providerAuthority !== input.authority ||
      Number(attempt.amountIrr) !== input.amountIrr ||
      attempt.currency !== "IRR" ||
      attempt.financialUnitStatus !== "VERIFIED_IRR"
    ) {
      throw new Error("Persisted payment attempt does not match verified Zarinpal response");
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
    return { receiptId: receipt.id, alreadyRecorded: false };
  });
}

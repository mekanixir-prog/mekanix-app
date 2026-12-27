import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";
import { getInvoiceAmountDueSnapshot } from "@/lib/finance/invoice-amount-due";
import { getD1Binding, requestFingerprint } from "@/lib/idempotency";
import { inspectLegacyPrepayEvidence } from "@/lib/prepay-reconciliation";

export class InvoicePaymentReservationError extends Error {
  constructor(
    public readonly code:
      | "INVOICE_NOT_FOUND"
      | "BILLING_CASE_MISMATCH"
      | "INVOICE_NOT_PAYABLE"
      | "INVOICE_BALANCE_ALREADY_COVERED"
      | "CUSTOMER_ADVANCE_APPLICATION_REQUIRED"
      | "LEGACY_PREPAY_RECONCILIATION_REQUIRED"
      | "ACTIVE_PAYMENT_ATTEMPT_EXISTS"
      | "IDEMPOTENCY_CONFLICT"
      | "INVOICE_BALANCE_CHANGED"
      | "PAYMENT_RESERVATION_RETRY_REQUIRED",
  ) {
    super(code);
    this.name = "InvoicePaymentReservationError";
  }
}

export type ReserveInvoicePaymentInput = {
  invoiceId: string;
  payerUserId: string;
  customerId: string;
  idempotencyKey: string;
  expiresAt: Date;
};

export type ReservedInvoicePayment = {
  status: "RESERVED" | "REUSED";
  amountIrr: number;
  attempt: {
    id: string;
    orderId: string;
    payerUserId: string;
    invoiceId: string | null;
    billingCaseId: string;
    requestFingerprint: string;
    amountIrr: bigint | number;
    status: string;
    providerAuthority: string | null;
    expiresAt: Date;
  };
};

const PAYABLE_STATUSES = ["SENT", "APPROVED", "OVERDUE"] as const;
const ACTIVE_PAYMENT_ATTEMPT_STATUSES = [
  "INITIATION_PENDING", "REDIRECT_READY", "CALLBACK_RECEIVED", "VERIFYING", "REVIEW_REQUIRED",
] as const;

function sameRequest(
  attempt: any,
  input: ReserveInvoicePaymentInput,
  fingerprint?: string,
): boolean {
  return attempt?.payerUserId === input.payerUserId &&
    attempt?.invoiceId === input.invoiceId &&
    attempt?.billingCase?.customerId === input.customerId &&
    (!fingerprint || attempt?.requestFingerprint === fingerprint);
}

function asReserved(attempt: any, status: "RESERVED" | "REUSED"): ReservedInvoicePayment {
  const amount = Number(attempt.amountIrr);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new InvoicePaymentReservationError("INVOICE_BALANCE_CHANGED");
  }
  return { status, amountIrr: amount, attempt };
}

async function assertInvoiceIdentity(
  db: Pick<PrismaClient, "invoice">,
  input: ReserveInvoicePaymentInput,
) {
  const invoice = await db.invoice.findUnique({
    where: { id: input.invoiceId },
    select: {
      id: true,
      status: true,
      currency: true,
      financialUnitStatus: true,
      billingCase: { select: { id: true, customerId: true, invoiceId: true } },
      job: { select: { id: true, prepayPaid: true } },
    },
  }) as any;
  if (!invoice) throw new InvoicePaymentReservationError("INVOICE_NOT_FOUND");
  if (
    !invoice.billingCase ||
    !invoice.job ||
    invoice.billingCase.invoiceId !== invoice.id ||
    invoice.billingCase.customerId !== input.customerId
  ) {
    throw new InvoicePaymentReservationError("BILLING_CASE_MISMATCH");
  }
  if (!PAYABLE_STATUSES.includes(invoice.status)) {
    throw new InvoicePaymentReservationError("INVOICE_NOT_PAYABLE");
  }
  if (invoice.currency !== "IRR" || invoice.financialUnitStatus !== "VERIFIED_IRR") {
    throw new InvoicePaymentReservationError("INVOICE_BALANCE_CHANGED");
  }
  return invoice;
}

async function reserveWithPrisma(
  db: PrismaClient,
  input: ReserveInvoicePaymentInput,
): Promise<ReservedInvoicePayment> {
  for (let retry = 0; retry < 3; retry += 1) {
    try {
      return await db.$transaction(async (tx) => {
        const existing = await tx.paymentAttempt.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
          include: { billingCase: { select: { customerId: true } } },
        });
        if (existing) {
          if (!sameRequest(existing, input)) {
            throw new InvoicePaymentReservationError("IDEMPOTENCY_CONFLICT");
          }
          return asReserved(existing, "REUSED");
        }

        const identity = await assertInvoiceIdentity(tx, input);
        const lock = await tx.billingCase.updateMany({
          where: { id: identity.billingCase.id },
          data: { updatedAt: new Date() },
        });
        if (lock.count !== 1) {
          throw new InvoicePaymentReservationError("BILLING_CASE_MISMATCH");
        }

        // Recheck the payable state after taking the shared fence.
        const lockedIdentity = await assertInvoiceIdentity(tx, input);
        if (lockedIdentity.billingCase.id !== identity.billingCase.id) {
          throw new InvoicePaymentReservationError("BILLING_CASE_MISMATCH");
        }
        const legacyPrepay = await inspectLegacyPrepayEvidence(
          tx,
          lockedIdentity.job.id,
          lockedIdentity.job.prepayPaid === true,
        );
        if (legacyPrepay.required) {
          throw new InvoicePaymentReservationError("LEGACY_PREPAY_RECONCILIATION_REQUIRED");
        }

        // Re-read after the shared BillingCase write fence. Advance application
        // uses the same fence before inserting any application rows.
        const snapshot = await getInvoiceAmountDueSnapshot(tx, input.invoiceId);
        if (
          snapshot.billingCaseId !== identity.billingCase.id ||
          snapshot.customerId !== input.customerId
        ) {
          throw new InvoicePaymentReservationError("BILLING_CASE_MISMATCH");
        }
        if (snapshot.amountDueIrr <= 0) {
          throw new InvoicePaymentReservationError("INVOICE_BALANCE_ALREADY_COVERED");
        }
        if (snapshot.unappliedAdvanceIrr > 0) {
          throw new InvoicePaymentReservationError("CUSTOMER_ADVANCE_APPLICATION_REQUIRED");
        }

        const activeAttempt = await tx.paymentAttempt.findFirst({
          where: {
            billingCaseId: snapshot.billingCaseId,
            OR: [
              { status: { in: [...ACTIVE_PAYMENT_ATTEMPT_STATUSES] } },
              { activeInvoiceId: input.invoiceId },
            ],
          },
          select: { orderId: true, status: true },
        });
        if (activeAttempt) {
          throw new InvoicePaymentReservationError("ACTIVE_PAYMENT_ATTEMPT_EXISTS");
        }

        const fingerprint = await requestFingerprint({
          invoiceId: input.invoiceId,
          payerUserId: input.payerUserId,
          billingCaseId: snapshot.billingCaseId,
          purpose: "INVOICE_PAYMENT",
          amountIrr: snapshot.amountDueIrr,
          currency: "IRR",
        });
        const attempt = await tx.paymentAttempt.create({
          data: {
            id: crypto.randomUUID(),
            orderId: crypto.randomUUID(),
            idempotencyKey: input.idempotencyKey,
            requestFingerprint: fingerprint,
            payerUserId: input.payerUserId,
            billingCaseId: snapshot.billingCaseId,
            invoiceId: input.invoiceId,
            activeInvoiceId: input.invoiceId,
            purpose: "INVOICE_PAYMENT",
            provider: "ZARINPAL",
            status: "INITIATION_PENDING",
            amountIrr: BigInt(snapshot.amountDueIrr),
            currency: "IRR",
            financialUnitStatus: "VERIFIED_IRR",
            expiresAt: input.expiresAt,
          },
        });
        return asReserved(attempt, "RESERVED");
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof InvoicePaymentReservationError) throw error;
      const code = error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
      const retryable = code === "P2034" || code === "P2002" ||
        /serialization failure|database is locked|SQLITE_BUSY/i.test(String(error));
      if (retryable && retry < 2) continue;
      if (code === "P2002") {
        const winner = await db.paymentAttempt.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
          include: { billingCase: { select: { customerId: true } } },
        });
        if (winner && sameRequest(winner, input)) return asReserved(winner, "REUSED");
        const identity = await assertInvoiceIdentity(db, input);
        const active = await db.paymentAttempt.findFirst({
          where: {
            billingCaseId: identity.billingCase.id,
            OR: [
              { status: { in: [...ACTIVE_PAYMENT_ATTEMPT_STATUSES] } },
              { activeInvoiceId: input.invoiceId },
            ],
          },
          select: { orderId: true, status: true },
        });
        if (active) throw new InvoicePaymentReservationError("ACTIVE_PAYMENT_ATTEMPT_EXISTS");
        throw new InvoicePaymentReservationError("IDEMPOTENCY_CONFLICT");
      }
      if (retryable) throw new InvoicePaymentReservationError("PAYMENT_RESERVATION_RETRY_REQUIRED");
      throw error;
    }
  }
  throw new InvoicePaymentReservationError("PAYMENT_RESERVATION_RETRY_REQUIRED");
}

async function reserveWithD1(
  db: PrismaClient,
  input: ReserveInvoicePaymentInput,
  d1: NonNullable<Awaited<ReturnType<typeof getD1Binding>>>,
): Promise<ReservedInvoicePayment> {
  const existing = await db.paymentAttempt.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
    include: { billingCase: { select: { customerId: true } } },
  });
  if (existing) {
    if (!sameRequest(existing, input)) {
      throw new InvoicePaymentReservationError("IDEMPOTENCY_CONFLICT");
    }
    return asReserved(existing, "REUSED");
  }

  const identity = await assertInvoiceIdentity(db, input);
  const legacyPrepay = await inspectLegacyPrepayEvidence(
    db,
    identity.job.id,
    identity.job.prepayPaid === true,
  );
  if (legacyPrepay.required) {
    throw new InvoicePaymentReservationError("LEGACY_PREPAY_RECONCILIATION_REQUIRED");
  }
  const snapshot = await getInvoiceAmountDueSnapshot(db, input.invoiceId);
  if (
    snapshot.billingCaseId !== identity.billingCase.id ||
    snapshot.customerId !== input.customerId
  ) {
    throw new InvoicePaymentReservationError("BILLING_CASE_MISMATCH");
  }
  if (snapshot.amountDueIrr <= 0) {
    throw new InvoicePaymentReservationError("INVOICE_BALANCE_ALREADY_COVERED");
  }
  if (snapshot.unappliedAdvanceIrr > 0) {
    throw new InvoicePaymentReservationError("CUSTOMER_ADVANCE_APPLICATION_REQUIRED");
  }

  const activeAttempt = await db.paymentAttempt.findFirst({
    where: {
      billingCaseId: snapshot.billingCaseId,
      OR: [
        { status: { in: [...ACTIVE_PAYMENT_ATTEMPT_STATUSES] } },
        { activeInvoiceId: input.invoiceId },
      ],
    },
    select: { orderId: true, status: true },
  });
  if (activeAttempt) {
    throw new InvoicePaymentReservationError("ACTIVE_PAYMENT_ATTEMPT_EXISTS");
  }

  const fingerprint = await requestFingerprint({
    invoiceId: input.invoiceId,
    payerUserId: input.payerUserId,
    billingCaseId: snapshot.billingCaseId,
    purpose: "INVOICE_PAYMENT",
    amountIrr: snapshot.amountDueIrr,
    currency: "IRR",
  });
  const id = crypto.randomUUID();
  const orderId = crypto.randomUUID();
  const now = new Date().toISOString();
  const expiresAt = input.expiresAt.toISOString();

  const lockBillingCase = d1.prepare(
    'UPDATE "BillingCase" SET "updatedAt" = ? WHERE "id" = ?'
  ).bind(now, snapshot.billingCaseId);
  const assertBillingCaseLock = d1.prepare(
    'SELECT CASE WHEN changes() = 1 THEN 1 ELSE json_extract(\'not-json\', \'$\') END'
  );
  const insertAttempt = d1.prepare(
    'INSERT INTO "PaymentAttempt" ("id","orderId","idempotencyKey","requestFingerprint","payerUserId","billingCaseId","invoiceId","activeInvoiceId","purpose","provider","status","amountIrr","currency","financialUnitStatus","expiresAt","createdAt","updatedAt") ' +
    'SELECT ?,?,?,?,?,bc."id",i."id",i."id",\'INVOICE_PAYMENT\',\'ZARINPAL\',\'INITIATION_PENDING\',?,\'IRR\',\'VERIFIED_IRR\',?,?,? ' +
    'FROM "Invoice" i JOIN "BillingCase" bc ON bc."invoiceId" = i."id" JOIN "Job" j ON j."id" = i."jobId" ' +
    'WHERE i."id" = ? AND bc."id" = ? AND bc."customerId" = ? ' +
    'AND i."status" IN (\'SENT\',\'APPROVED\',\'OVERDUE\') ' +
    'AND i."currency" = \'IRR\' AND i."financialUnitStatus" = \'VERIFIED_IRR\' AND j."prepayPaid" = 0 ' +
    'AND NOT EXISTS (SELECT 1 FROM "WalletTransaction" wt WHERE wt."idempotencyKey" IN (\'prepay:\' || j."id" || \':PREPAY\',\'prepay:\' || j."id" || \':COMMISSION\')) ' +
    'AND NOT EXISTS (SELECT 1 FROM "WalletLedger" wl WHERE wl."idempotencyKey" IN (\'prepay:\' || j."id" || \':LEDGER_HOLD\',\'prepay:\' || j."id" || \':LEDGER_COMMISSION\')) ' +
    'AND CAST(i."total" AS NUMERIC) - COALESCE((SELECT SUM(ipa."amountIrr") FROM "InvoicePaymentApplication" ipa WHERE ipa."invoiceId" = i."id"),0) ' +
    '- COALESCE((SELECT SUM(aa."amountIrr") FROM "AdvanceApplication" aa WHERE aa."invoiceId" = i."id"),0) = ? ' +
    'AND NOT EXISTS (SELECT 1 FROM "PaymentAttempt" pa WHERE pa."billingCaseId" = bc."id" ' +
    'AND (pa."status" IN (\'INITIATION_PENDING\',\'REDIRECT_READY\',\'CALLBACK_RECEIVED\',\'VERIFYING\',\'REVIEW_REQUIRED\') OR pa."activeInvoiceId" = i."id")) ' +
    'AND NOT EXISTS (SELECT 1 FROM "CustomerAdvance" ca JOIN "PaymentReceipt" r ON r."id" = ca."receiptId" ' +
    'WHERE ca."billingCaseId" = bc."id" AND r."purpose" = \'CUSTOMER_ADVANCE\' AND r."invoiceId" IS NULL ' +
    'AND r."currency" = \'IRR\' AND r."verifiedAt" IS NOT NULL ' +
    'AND r."amountIrr" - COALESCE((SELECT SUM(ax."amountIrr") FROM "AdvanceApplication" ax WHERE ax."advanceId" = ca."id"),0) ' +
    '- COALESCE((SELECT SUM(ar."amountIrr") FROM "AdvanceRefund" ar WHERE ar."advanceId" = ca."id"),0) > 0) ' +
    'AND NOT EXISTS (SELECT 1 FROM "PaymentReceipt" r WHERE r."invoiceId" = i."id" AND r."purpose" = \'INVOICE_PAYMENT\' ' +
    'AND COALESCE((SELECT SUM(ipa."amountIrr") FROM "InvoicePaymentApplication" ipa WHERE ipa."receiptId" = r."id"),0) <> r."amountIrr") ' +
    'ON CONFLICT("idempotencyKey") DO NOTHING'
  ).bind(
    id, orderId, input.idempotencyKey, fingerprint, input.payerUserId,
    snapshot.amountDueIrr, expiresAt, now, now,
    input.invoiceId, snapshot.billingCaseId, input.customerId, snapshot.amountDueIrr,
  );
  const assertAttempt = d1.prepare(
    'SELECT CASE WHEN EXISTS (' +
    'SELECT 1 FROM "PaymentAttempt" pa JOIN "BillingCase" bc ON bc."id" = pa."billingCaseId" ' +
    'WHERE pa."idempotencyKey" = ? AND pa."requestFingerprint" = ? AND pa."payerUserId" = ? ' +
    'AND pa."invoiceId" = ? AND pa."billingCaseId" = ? AND pa."amountIrr" = ? ' +
    'AND pa."activeInvoiceId" = pa."invoiceId" AND bc."customerId" = ?' +
    ') THEN 1 ELSE json_extract(\'not-json\', \'$\') END'
  ).bind(
    input.idempotencyKey, fingerprint, input.payerUserId, input.invoiceId,
    snapshot.billingCaseId, snapshot.amountDueIrr, input.customerId,
  );

  try {
    await d1.batch([lockBillingCase, assertBillingCaseLock, insertAttempt, assertAttempt]);
  } catch (error) {
    const winner = await db.paymentAttempt.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: { billingCase: { select: { customerId: true } } },
    });
    if (winner && sameRequest(winner, input, fingerprint)) return asReserved(winner, "REUSED");
    const active = await db.paymentAttempt.findFirst({
      where: {
        billingCaseId: snapshot.billingCaseId,
        OR: [
          { status: { in: [...ACTIVE_PAYMENT_ATTEMPT_STATUSES] } },
          { activeInvoiceId: input.invoiceId },
        ],
      },
      select: { orderId: true, status: true },
    });
    if (active) throw new InvoicePaymentReservationError("ACTIVE_PAYMENT_ATTEMPT_EXISTS");
    throw new InvoicePaymentReservationError("INVOICE_BALANCE_CHANGED");
  }

  const attempt = await db.paymentAttempt.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
    include: { billingCase: { select: { customerId: true } } },
  });
  if (!attempt || !sameRequest(attempt, input, fingerprint)) {
    throw new InvoicePaymentReservationError("INVOICE_BALANCE_CHANGED");
  }
  return asReserved(attempt, "RESERVED");
}

/**
 * Reserves the active invoice payment slot and amount under the same
 * BillingCase write fence used by advance application. Provider network calls
 * happen only after this atomic reservation commits.
 */
export async function reserveZarinpalInvoicePaymentAttempt(
  db: PrismaClient,
  input: ReserveInvoicePaymentInput,
): Promise<ReservedInvoicePayment> {
  if (
    !input.invoiceId?.trim() ||
    !input.payerUserId?.trim() ||
    !input.customerId?.trim() ||
    !input.idempotencyKey?.trim() ||
    !(input.expiresAt instanceof Date) ||
    Number.isNaN(input.expiresAt.getTime())
  ) {
    throw new InvoicePaymentReservationError("INVOICE_BALANCE_CHANGED");
  }
  const d1 = await getD1Binding();
  if (d1) return reserveWithD1(db, input, d1);
  return reserveWithPrisma(db, input);
}

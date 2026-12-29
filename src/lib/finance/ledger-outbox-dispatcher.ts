import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { deriveOutboxEventKeyV2, derivePostingKeyV2 } from "@/lib/finance/posting-envelope-v2";

const CONSUMER_NAME = "ledger-integrity-v1";
const BATCH_SIZE = 25;
const MAX_ATTEMPTS = 8;
const LEASE_MS = 5 * 60 * 1000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;

type FinancialOutboxPayload = {
  sourceType: "Invoice" | "PaymentReceipt" | "AdvanceApplication";
  sourceId: string;
  sourceEventKey: string;
  billingCaseId: string;
  invoiceId: string | null;
  amountIrr: string;
  currency: "IRR";
  accountingEffect:
    | "GROSS_INVOICE_RECEIVABLE_RECOGNIZED"
    | "INVOICE_RECEIVABLE_REDUCED_BY_VERIFIED_PAYMENT"
    | "CUSTOMER_ADVANCE_LIABILITY_CREDIT"
    | "INVOICE_RECEIVABLE_REDUCED_BY_SAME_CASE_ADVANCE"
    | "FULL_GROSS_INVOICE_MOVED_TO_SETTLEMENT_CLEARING";
};

const EVENT_TYPE_BY_EFFECT: Record<FinancialOutboxPayload["accountingEffect"], string> = {
  GROSS_INVOICE_RECEIVABLE_RECOGNIZED: "INVOICE_ISSUED_GROSS",
  INVOICE_RECEIVABLE_REDUCED_BY_VERIFIED_PAYMENT: "ZARINPAL_INVOICE_RECEIPT",
  CUSTOMER_ADVANCE_LIABILITY_CREDIT: "ZARINPAL_CUSTOMER_ADVANCE_RECEIPT",
  INVOICE_RECEIVABLE_REDUCED_BY_SAME_CASE_ADVANCE: "CUSTOMER_ADVANCE_APPLIED",
  FULL_GROSS_INVOICE_MOVED_TO_SETTLEMENT_CLEARING: "INVOICE_GROSS_SETTLED",
};

class OutboxDispatchError extends Error {
  constructor(
    public readonly code: string,
    public readonly permanent = false,
  ) {
    super(code);
    this.name = "OutboxDispatchError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safePositiveIrr(value: unknown): string | null {
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) return null;
  try {
    const amount = BigInt(value);
    return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? amount.toString() : null;
  } catch {
    return null;
  }
}

export function parseFinancialOutboxPayload(raw: string): FinancialOutboxPayload {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new OutboxDispatchError("INVALID_FINANCIAL_OUTBOX_PAYLOAD", true);
  }
  if (!isRecord(value)) throw new OutboxDispatchError("INVALID_FINANCIAL_OUTBOX_PAYLOAD", true);

  const sourceType = value.sourceType;
  const accountingEffect = value.accountingEffect;
  const allowedEffects = Object.keys(EVENT_TYPE_BY_EFFECT);
  if (
    (sourceType !== "Invoice" && sourceType !== "PaymentReceipt" && sourceType !== "AdvanceApplication") ||
    typeof value.sourceId !== "string" || !value.sourceId ||
    typeof value.sourceEventKey !== "string" || !value.sourceEventKey ||
    typeof value.billingCaseId !== "string" || !value.billingCaseId ||
    !(value.invoiceId === null || (typeof value.invoiceId === "string" && value.invoiceId.length > 0)) ||
    !safePositiveIrr(value.amountIrr) ||
    value.currency !== "IRR" ||
    typeof accountingEffect !== "string" || !allowedEffects.includes(accountingEffect)
  ) {
    throw new OutboxDispatchError("INVALID_FINANCIAL_OUTBOX_PAYLOAD", true);
  }

  if (
    (sourceType === "Invoice" && value.invoiceId !== value.sourceId) ||
    (sourceType === "AdvanceApplication" && !value.invoiceId) ||
    (sourceType === "PaymentReceipt" && accountingEffect === "INVOICE_RECEIVABLE_REDUCED_BY_VERIFIED_PAYMENT" && !value.invoiceId) ||
    (sourceType === "PaymentReceipt" && accountingEffect === "CUSTOMER_ADVANCE_LIABILITY_CREDIT" && value.invoiceId !== null) ||
    (sourceType === "PaymentReceipt" && accountingEffect === "INVOICE_RECEIVABLE_REDUCED_BY_SAME_CASE_ADVANCE")
  ) {
    throw new OutboxDispatchError("FINANCIAL_OUTBOX_SOURCE_BINDING_MISMATCH", true);
  }
  return value as FinancialOutboxPayload;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function expectedAttemptEventType(payload: FinancialOutboxPayload): string {
  return EVENT_TYPE_BY_EFFECT[payload.accountingEffect];
}

function stableErrorCode(error: unknown): string {
  const raw = error instanceof OutboxDispatchError
    ? error.code
    : error instanceof Error ? error.message : "";
  return /^[A-Z][A-Z0-9_]{0,79}$/.test(raw) ? raw : "OUTBOX_DISPATCH_FAILED";
}

function retryDelayMs(attemptCount: number): number {
  return Math.min(BASE_BACKOFF_MS * (2 ** Math.max(0, attemptCount - 1)), MAX_BACKOFF_MS);
}

async function claimOne(db: PrismaClient, now: Date) {
  const eligible = {
    OR: [
      { state: "PENDING", nextAttemptAt: { lte: now } },
      { state: "LEASED", leaseUntil: { lte: now } },
    ],
  };
  const candidate = await db.ledgerOutboxEvent.findFirst({
    where: eligible,
    orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }],
    select: { id: true },
  });
  if (!candidate) return null;

  const leaseToken = randomUUID();
  const leaseUntil = new Date(now.getTime() + LEASE_MS);
  const claimed = await db.ledgerOutboxEvent.updateMany({
    where: { id: candidate.id, ...eligible },
    data: {
      state: "LEASED",
      leaseToken,
      leaseUntil,
      attemptCount: { increment: 1 },
      updatedAt: now,
    },
  });
  if (claimed.count !== 1) return null;

  return db.ledgerOutboxEvent.findUnique({
    where: { id: candidate.id },
    include: { journal: true },
  }).then((event) => {
    if (!event || event.state !== "LEASED" || event.leaseToken !== leaseToken) return null;
    return { event, leaseToken };
  });
}

async function consumeLedgerJournalPosted(
  db: PrismaClient,
  event: any,
  leaseToken: string,
  now: Date,
): Promise<void> {
  if (
    event.eventType !== "LEDGER_JOURNAL_POSTED" ||
    event.eventSchemaVersion !== 1 ||
    event.aggregateType !== "BillingCase" ||
    event.state !== "LEASED" ||
    event.leaseToken !== leaseToken
  ) {
    throw new OutboxDispatchError("UNSUPPORTED_FINANCIAL_OUTBOX_EVENT", true);
  }

  const digest = sha256(event.payloadCanonical);
  if (digest !== event.payloadDigest) {
    throw new OutboxDispatchError("FINANCIAL_OUTBOX_PAYLOAD_DIGEST_MISMATCH", true);
  }
  const payload = parseFinancialOutboxPayload(event.payloadCanonical);
  const journal = event.journal;
  const amountIrr = safePositiveIrr(payload.amountIrr);
  const journalDebit = journal ? String(journal.debitTotalIrr) : "";
  const journalCredit = journal ? String(journal.creditTotalIrr) : "";
  const expectedEventKey = journal
    ? deriveOutboxEventKeyV2(journal.postingKey, event.eventOrdinal, event.eventType, event.eventSchemaVersion)
    : null;

  if (
    !journal ||
    event.journalId !== journal.id ||
    event.eventKey !== expectedEventKey ||
    journal.status !== "POSTED" ||
    journal.eventType !== expectedAttemptEventType(payload) ||
    journal.sourceType !== payload.sourceType ||
    journal.sourceId !== payload.sourceId ||
    journal.sourceEventKey !== payload.sourceEventKey ||
    journal.postingKey !== derivePostingKeyV2(payload.sourceEventKey) ||
    journal.currency !== "IRR" ||
    journal.financialUnitStatus !== "VERIFIED_IRR" ||
    journalDebit !== amountIrr ||
    journalCredit !== amountIrr ||
    event.aggregateId !== payload.billingCaseId
  ) {
    throw new OutboxDispatchError("FINANCIAL_OUTBOX_JOURNAL_IDENTITY_MISMATCH", true);
  }

  const existing = await db.financialOutboxConsumerReceipt.findUnique({
    where: {
      eventKey_consumerName: {
        eventKey: event.eventKey,
        consumerName: CONSUMER_NAME,
      },
    },
  });
  if (existing) {
    if (existing.payloadDigest !== digest) {
      throw new OutboxDispatchError("FINANCIAL_OUTBOX_CONSUMER_DIGEST_CONFLICT", true);
    }
  } else {
    try {
      await db.financialOutboxConsumerReceipt.create({
        data: {
          eventKey: event.eventKey,
          consumerName: CONSUMER_NAME,
          payloadDigest: digest,
          processedAt: now,
        },
      });
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
      if (code !== "P2002" && code !== "SQLITE_CONSTRAINT_UNIQUE") throw error;
      const raced = await db.financialOutboxConsumerReceipt.findUnique({
        where: {
          eventKey_consumerName: {
            eventKey: event.eventKey,
            consumerName: CONSUMER_NAME,
          },
        },
      });
      if (!raced || raced.payloadDigest !== digest) {
        throw new OutboxDispatchError("FINANCIAL_OUTBOX_CONSUMER_DIGEST_CONFLICT", true);
      }
    }
  }

  const delivered = await db.ledgerOutboxEvent.updateMany({
    where: { id: event.id, state: "LEASED", leaseToken },
    data: {
      state: "DELIVERED",
      deliveredAt: now,
      leaseToken: null,
      leaseUntil: null,
      lastError: null,
      updatedAt: now,
    },
  });
  if (delivered.count !== 1) throw new OutboxDispatchError("FINANCIAL_OUTBOX_LEASE_LOST");
}

async function recordFailure(
  db: PrismaClient,
  event: any,
  leaseToken: string,
  now: Date,
  error: unknown,
) {
  const code = stableErrorCode(error);
  const permanent = error instanceof OutboxDispatchError && error.permanent;
  const dead = permanent || event.attemptCount >= MAX_ATTEMPTS;
  const nextAttemptAt = new Date(now.getTime() + retryDelayMs(event.attemptCount));
  await db.ledgerOutboxEvent.updateMany({
    where: { id: event.id, state: "LEASED", leaseToken },
    data: {
      state: dead ? "DEAD" : "PENDING",
      nextAttemptAt,
      leaseToken: null,
      leaseUntil: null,
      lastError: code,
      updatedAt: now,
    },
  });
  return { dead, code };
}

export type LedgerOutboxDispatchSummary = {
  claimed: number;
  delivered: number;
  retried: number;
  dead: number;
  idle: boolean;
};

export async function dispatchLedgerOutboxBatch(
  db: PrismaClient,
  options: { now?: Date; limit?: number } = {},
): Promise<LedgerOutboxDispatchSummary> {
  const now = options.now ?? new Date();
  const limit = options.limit ?? BATCH_SIZE;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new TypeError("OUTBOX_BATCH_LIMIT_INVALID");
  }

  const summary: LedgerOutboxDispatchSummary = {
    claimed: 0,
    delivered: 0,
    retried: 0,
    dead: 0,
    idle: false,
  };

  for (let index = 0; index < limit; index += 1) {
    const claimed = await claimOne(db, now);
    if (!claimed) {
      summary.idle = true;
      break;
    }
    summary.claimed += 1;
    try {
      await consumeLedgerJournalPosted(db, claimed.event, claimed.leaseToken, now);
      summary.delivered += 1;
    } catch (error) {
      const failure = await recordFailure(db, claimed.event, claimed.leaseToken, now, error);
      if (failure.dead) summary.dead += 1;
      else summary.retried += 1;
    }
  }
  return summary;
}

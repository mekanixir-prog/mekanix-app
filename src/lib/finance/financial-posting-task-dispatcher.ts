import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import {
  postCustomerAdvanceApplicationToLedger,
  postInvoiceGrossSettlementToLedger,
  postInvoiceIssuedToLedger,
  postVerifiedZarinpalReceiptToLedger,
} from "@/lib/finance/financial-source-posting";

const LEASE_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const MAX_RETRY_DELAY_MS = 6 * 60 * 60 * 1000;
const NOT_READY_DELAY_MS = 15 * 60 * 1000;

type TaskOutcome = "posted" | "retried" | "dead" | "waiting" | "lease_lost";

type TaskRecord = {
  id: string;
  sourceEventKey: string;
  sourceType: string;
  sourceId: string;
  eventType: string;
  billingCaseId: string;
  invoiceId: string | null;
  amountIrr: bigint;
  state: string;
  attemptCount: number;
  nextAttemptAt: Date;
  leaseToken: string | null;
  leaseUntil: Date | null;
  postedJournalId: string | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type FinancialPostingTaskDispatchSummary = {
  claimed: number;
  posted: number;
  retried: number;
  dead: number;
  waiting: number;
  leaseLost: number;
  idle: boolean;
};

function retryDelayMs(attemptCount: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attemptCount - 1), MAX_RETRY_DELAY_MS);
}

function expectedTaskIdentity(task: TaskRecord): boolean {
  if (
    !task.sourceEventKey ||
    !task.sourceId ||
    !task.billingCaseId ||
    task.amountIrr <= BigInt(0) ||
    task.amountIrr > BigInt(Number.MAX_SAFE_INTEGER) ||
    !Number.isSafeInteger(task.attemptCount) ||
    task.attemptCount < 1
  ) return false;

  if (task.sourceType === "Invoice" && task.invoiceId === task.sourceId) {
    if (task.eventType === "INVOICE_ISSUED_GROSS") {
      return task.sourceEventKey === "mekanix:invoice-issued:" + task.sourceId + ":v1";
    }
    if (task.eventType === "INVOICE_GROSS_SETTLED") {
      return task.sourceEventKey === "mekanix:invoice-gross-settled:" + task.sourceId + ":v1";
    }
  }

  if (task.sourceType === "PaymentReceipt") {
    const expectedEvent = task.invoiceId
      ? "ZARINPAL_INVOICE_RECEIPT"
      : "ZARINPAL_CUSTOMER_ADVANCE_RECEIPT";
    return task.eventType === expectedEvent &&
      task.sourceEventKey === "mekanix:verified-receipt:" + task.sourceId + ":v1";
  }

  if (task.sourceType === "AdvanceApplication" && task.invoiceId) {
    return task.eventType === "CUSTOMER_ADVANCE_APPLIED" &&
      task.sourceEventKey === "mekanix:advance-application:" + task.sourceId + ":v1";
  }

  return false;
}

async function claimOne(
  db: PrismaClient,
  now: Date,
  leaseMs: number,
): Promise<TaskRecord | null> {
  const eligible = {
    OR: [
      { state: "PENDING", nextAttemptAt: { lte: now } },
      { state: "LEASED", leaseUntil: { lte: now } },
    ],
  };
  const candidate = await db.financialPostingTask.findFirst({
    where: eligible,
    orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }],
    select: { id: true },
  });
  if (!candidate) return null;

  const leaseToken = randomUUID();
  const claimed = await db.financialPostingTask.updateMany({
    where: { id: candidate.id, ...eligible },
    data: {
      state: "LEASED",
      leaseToken,
      leaseUntil: new Date(now.getTime() + leaseMs),
      attemptCount: { increment: 1 },
      lastError: null,
    },
  });
  if (claimed.count !== 1) return null;

  return await db.financialPostingTask.findUnique({
    where: { id: candidate.id },
  }) as TaskRecord | null;
}

async function updateLeasedTask(
  db: PrismaClient,
  task: TaskRecord,
  data: Prisma.FinancialPostingTaskUncheckedUpdateManyInput,
): Promise<boolean> {
  if (!task.leaseToken) return false;
  const result = await db.financialPostingTask.updateMany({
    where: { id: task.id, state: "LEASED", leaseToken: task.leaseToken },
    data,
  });
  return result.count === 1;
}

async function recordFailure(
  db: PrismaClient,
  task: TaskRecord,
  now: Date,
  code: string,
  permanent = false,
): Promise<TaskOutcome> {
  const dead = permanent || task.attemptCount >= MAX_ATTEMPTS;
  const delay = retryDelayMs(task.attemptCount);
  const updated = await updateLeasedTask(db, task, {
    state: dead ? "DEAD" : "PENDING",
    nextAttemptAt: new Date(now.getTime() + delay),
    leaseToken: null,
    leaseUntil: null,
    lastError: code.slice(0, 120),
  });
  return updated ? (dead ? "dead" : "retried") : "lease_lost";
}

async function deferNotReady(
  db: PrismaClient,
  task: TaskRecord,
  now: Date,
  reason = "INVOICE_GROSS_SETTLEMENT_NOT_READY",
): Promise<TaskOutcome> {
  const updated = await updateLeasedTask(db, task, {
    state: "PENDING",
    attemptCount: { decrement: 1 },
    nextAttemptAt: new Date(now.getTime() + NOT_READY_DELAY_MS),
    leaseToken: null,
    leaseUntil: null,
    lastError: reason.slice(0, 120),
  });
  return updated ? "waiting" : "lease_lost";
}

async function processTask(
  db: PrismaClient,
  task: TaskRecord,
  now: Date,
): Promise<TaskOutcome> {
  if (!expectedTaskIdentity(task)) {
    return recordFailure(db, task, now, "FINANCIAL_POSTING_TASK_IDENTITY_MISMATCH", true);
  }

  let result:
    | Awaited<ReturnType<typeof postInvoiceIssuedToLedger>>
    | Awaited<ReturnType<typeof postVerifiedZarinpalReceiptToLedger>>
    | Awaited<ReturnType<typeof postCustomerAdvanceApplicationToLedger>>
    | Awaited<ReturnType<typeof postInvoiceGrossSettlementToLedger>>;

  try {
    switch (task.eventType) {
      case "INVOICE_ISSUED_GROSS":
        result = await postInvoiceIssuedToLedger(db, task.sourceId);
        break;
      case "ZARINPAL_INVOICE_RECEIPT":
      case "ZARINPAL_CUSTOMER_ADVANCE_RECEIPT":
        result = await postVerifiedZarinpalReceiptToLedger(db, task.sourceId);
        break;
      case "CUSTOMER_ADVANCE_APPLIED":
        result = await postCustomerAdvanceApplicationToLedger(db, task.sourceId);
        break;
      case "INVOICE_GROSS_SETTLED":
        result = await postInvoiceGrossSettlementToLedger(db, task.sourceId);
        break;
      default:
        return recordFailure(db, task, now, "UNSUPPORTED_FINANCIAL_POSTING_TASK", true);
    }
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code)
      : "FINANCIAL_POSTING_TASK_RETRY";
    return recordFailure(db, task, now, code);
  }

  if (!result.ok) {
    if (
      task.eventType === "INVOICE_GROSS_SETTLED" &&
      (result.code === "INVOICE_ISSUANCE_POSTING_PENDING" ||
        result.code === "INVOICE_SOURCE_POSTINGS_PENDING")
    ) {
      return deferNotReady(db, task, now, result.code);
    }
    return recordFailure(db, task, now, result.code);
  }
  if ("status" in result && result.status === "NOT_READY") {
    return deferNotReady(db, task, now);
  }

  const journal = await db.ledgerJournal.findUnique({
    where: { sourceEventKey: task.sourceEventKey },
    select: {
      id: true,
      status: true,
      sourceType: true,
      sourceId: true,
      eventType: true,
      currency: true,
      debitTotalIrr: true,
      creditTotalIrr: true,
    },
  });
  if (
    !journal ||
    journal.status !== "POSTED" ||
    journal.sourceType !== task.sourceType ||
    journal.sourceId !== task.sourceId ||
    journal.eventType !== task.eventType ||
    journal.currency !== "IRR" ||
    journal.debitTotalIrr !== task.amountIrr ||
    journal.creditTotalIrr !== task.amountIrr
  ) {
    return recordFailure(db, task, now, "FINANCIAL_POSTING_TASK_JOURNAL_MISMATCH");
  }

  const updated = await updateLeasedTask(db, task, {
    state: "POSTED",
    postedJournalId: journal.id,
    leaseToken: null,
    leaseUntil: null,
    lastError: null,
  });
  return updated ? "posted" : "lease_lost";
}

export async function dispatchFinancialPostingTasks(
  db: PrismaClient,
  options: { now?: Date; limit?: number; leaseMs?: number } = {},
): Promise<FinancialPostingTaskDispatchSummary> {
  const now = options.now ?? new Date();
  const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 25)));
  const leaseMs = Math.max(30_000, Math.trunc(options.leaseMs ?? LEASE_MS));
  const summary: FinancialPostingTaskDispatchSummary = {
    claimed: 0,
    posted: 0,
    retried: 0,
    dead: 0,
    waiting: 0,
    leaseLost: 0,
    idle: false,
  };

  for (let index = 0; index < limit; index += 1) {
    const task = await claimOne(db, now, leaseMs);
    if (!task) {
      summary.idle = true;
      break;
    }
    summary.claimed += 1;
    let outcome: TaskOutcome;
    try {
      outcome = await processTask(db, task, now);
    } catch {
      outcome = await recordFailure(db, task, now, "FINANCIAL_POSTING_TASK_DISPATCH_ERROR");
    }
    if (outcome === "posted") summary.posted += 1;
    else if (outcome === "retried") summary.retried += 1;
    else if (outcome === "dead") summary.dead += 1;
    else if (outcome === "waiting") summary.waiting += 1;
    else summary.leaseLost += 1;
  }

  return summary;
}

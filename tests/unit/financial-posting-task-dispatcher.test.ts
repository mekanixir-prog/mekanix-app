import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

vi.mock("@/lib/finance/financial-source-posting", () => ({
  postCustomerAdvanceApplicationToLedger: vi.fn(),
  postInvoiceGrossSettlementToLedger: vi.fn(),
  postInvoiceIssuedToLedger: vi.fn(),
  postVerifiedZarinpalReceiptToLedger: vi.fn(),
}));

import {
  postCustomerAdvanceApplicationToLedger,
  postInvoiceGrossSettlementToLedger,
  postInvoiceIssuedToLedger,
  postVerifiedZarinpalReceiptToLedger,
} from "@/lib/finance/financial-source-posting";
import { dispatchFinancialPostingTasks } from "@/lib/finance/financial-posting-task-dispatcher";

const now = new Date("2026-12-29T06:00:00.000Z");

type TaskFixture = {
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

function makeTask(overrides: Partial<TaskFixture> = {}): TaskFixture {
  return {
    id: "task-1",
    sourceEventKey: "mekanix:invoice-issued:invoice-1:v1",
    sourceType: "Invoice",
    sourceId: "invoice-1",
    eventType: "INVOICE_ISSUED_GROSS",
    billingCaseId: "billing-case-1",
    invoiceId: "invoice-1",
    amountIrr: BigInt(210000),
    state: "PENDING",
    attemptCount: 0,
    nextAttemptAt: new Date(now.getTime() - 1000),
    leaseToken: null,
    leaseUntil: null,
    postedJournalId: null,
    lastError: null,
    createdAt: new Date(now.getTime() - 60_000),
    updatedAt: new Date(now.getTime() - 60_000),
    ...overrides,
  };
}

function makeJournal(overrides: Record<string, unknown> = {}) {
  return {
    id: "journal-1",
    status: "POSTED",
    sourceType: "Invoice",
    sourceId: "invoice-1",
    eventType: "INVOICE_ISSUED_GROSS",
    currency: "IRR",
    debitTotalIrr: BigInt(210000),
    creditTotalIrr: BigInt(210000),
    ...overrides,
  };
}

function makeDb(options: {
  task?: TaskFixture;
  journal?: ReturnType<typeof makeJournal> | null;
} = {}) {
  let current: TaskFixture = options.task ?? makeTask();
  const journal = options.journal === undefined ? makeJournal() : options.journal;

  const findFirst = vi.fn(async () => {
    const pending = current.state === "PENDING" && current.nextAttemptAt <= now;
    const expired = current.state === "LEASED" && current.leaseUntil !== null && current.leaseUntil <= now;
    return pending || expired ? { id: current.id } : null;
  });
  const updateMany = vi.fn(async ({ where, data }: any) => {
    const eligible = where.OR
      ? where.OR.some((condition: any) => {
          if (condition.state !== current.state) return false;
          if (condition.nextAttemptAt?.lte) return current.nextAttemptAt <= condition.nextAttemptAt.lte;
          if (condition.leaseUntil?.lte) return current.leaseUntil !== null && current.leaseUntil <= condition.leaseUntil.lte;
          return false;
        })
      : current.state === where.state;
    if (
      current.id !== where.id ||
      !eligible ||
      (where.leaseToken && current.leaseToken !== where.leaseToken)
    ) return { count: 0 };

    const next = { ...current, ...data } as any;
    if (data.attemptCount?.increment) next.attemptCount = current.attemptCount + data.attemptCount.increment;
    if (data.attemptCount?.decrement) next.attemptCount = current.attemptCount - data.attemptCount.decrement;
    current = next;
    return { count: 1 };
  });
  const findUnique = vi.fn(async () => current);
  const journalFindUnique = vi.fn(async () => journal);

  return {
    db: {
      financialPostingTask: { findFirst, updateMany, findUnique },
      ledgerJournal: { findUnique: journalFindUnique },
    } as unknown as PrismaClient,
    getTask: () => current,
    findFirst,
    updateMany,
    journalFindUnique,
  };
}

describe("financial posting task dispatcher", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("posts invoice issuance and acknowledges only a matching balanced IRR journal", async () => {
    vi.mocked(postInvoiceIssuedToLedger).mockResolvedValue({
      ok: true,
      status: "POSTED",
      journalId: "journal-1",
    });
    const { db, getTask } = makeDb();

    const summary = await dispatchFinancialPostingTasks(db, { now, limit: 1 });

    expect(postInvoiceIssuedToLedger).toHaveBeenCalledWith(db, "invoice-1");
    expect(summary).toMatchObject({ claimed: 1, posted: 1, retried: 0, dead: 0 });
    expect(getTask()).toMatchObject({
      state: "POSTED",
      postedJournalId: "journal-1",
      leaseToken: null,
      leaseUntil: null,
    });
  });

  it("keeps gross settlement waiting without consuming a retry attempt while the invoice is not fully covered", async () => {
    vi.mocked(postInvoiceGrossSettlementToLedger).mockResolvedValue({
      ok: true,
      status: "NOT_READY",
    });
    const task = makeTask({
      sourceEventKey: "mekanix:invoice-gross-settled:invoice-1:v1",
      eventType: "INVOICE_GROSS_SETTLED",
    });
    const { db, getTask } = makeDb({ task });

    const summary = await dispatchFinancialPostingTasks(db, { now, limit: 1 });

    expect(postInvoiceGrossSettlementToLedger).toHaveBeenCalledWith(db, "invoice-1");
    expect(summary.waiting).toBe(1);
    expect(getTask().state).toBe("PENDING");
    expect(getTask().attemptCount).toBe(0);
    expect(getTask().lastError).toBe("INVOICE_GROSS_SETTLEMENT_NOT_READY");
    expect(getTask().nextAttemptAt.getTime()).toBe(now.getTime() + 15 * 60_000);
  });

  it.each([
    "INVOICE_ISSUANCE_POSTING_PENDING",
    "INVOICE_SOURCE_POSTINGS_PENDING",
  ])("defers gross settlement while prerequisite source journals are pending (%s)", async (code) => {
    vi.mocked(postInvoiceGrossSettlementToLedger).mockResolvedValue({
      ok: false,
      code,
    });
    const task = makeTask({
      sourceEventKey: "mekanix:invoice-gross-settled:invoice-1:v1",
      eventType: "INVOICE_GROSS_SETTLED",
    });
    const { db, getTask } = makeDb({ task });

    const summary = await dispatchFinancialPostingTasks(db, { now, limit: 1 });

    expect(summary.waiting).toBe(1);
    expect(getTask().state).toBe("PENDING");
    expect(getTask().attemptCount).toBe(0);
    expect(getTask().lastError).toBe(code);
    expect(getTask().nextAttemptAt.getTime()).toBe(now.getTime() + 15 * 60_000);
  });

  it("retries a source builder failure with a bounded delay", async () => {
    vi.mocked(postInvoiceIssuedToLedger).mockResolvedValue({
      ok: false,
      code: "SOURCE_SNAPSHOT_MISMATCH",
    });
    const { db, getTask } = makeDb();

    const summary = await dispatchFinancialPostingTasks(db, { now, limit: 1 });

    expect(summary.retried).toBe(1);
    expect(getTask().state).toBe("PENDING");
    expect(getTask().attemptCount).toBe(1);
    expect(getTask().lastError).toBe("SOURCE_SNAPSHOT_MISMATCH");
    expect(getTask().nextAttemptAt.getTime()).toBe(now.getTime() + 30_000);
  });

  it("dead-letters a task after the maximum retry count", async () => {
    vi.mocked(postInvoiceIssuedToLedger).mockResolvedValue({
      ok: false,
      code: "SOURCE_SNAPSHOT_MISMATCH",
    });
    const { db, getTask } = makeDb({ task: makeTask({ attemptCount: 7 }) });

    const summary = await dispatchFinancialPostingTasks(db, { now, limit: 1 });

    expect(summary.dead).toBe(1);
    expect(getTask().attemptCount).toBe(8);
    expect(getTask().state).toBe("DEAD");
  });

  it("dead-letters a task with a forged source key before calling a posting builder", async () => {
    const { db, getTask } = makeDb({
      task: makeTask({ sourceEventKey: "forged-source-key" }),
    });

    const summary = await dispatchFinancialPostingTasks(db, { now, limit: 1 });

    expect(summary.dead).toBe(1);
    expect(getTask().state).toBe("DEAD");
    expect(getTask().lastError).toBe("FINANCIAL_POSTING_TASK_IDENTITY_MISMATCH");
    expect(postInvoiceIssuedToLedger).not.toHaveBeenCalled();
  });

  it("reclaims an expired lease and replays an invoice receipt idempotently", async () => {
    vi.mocked(postVerifiedZarinpalReceiptToLedger).mockResolvedValue({
      ok: true,
      status: "REPLAYED",
      journalId: "journal-1",
    });
    const task = makeTask({
      sourceEventKey: "mekanix:verified-receipt:receipt-1:v1",
      sourceType: "PaymentReceipt",
      sourceId: "receipt-1",
      eventType: "ZARINPAL_INVOICE_RECEIPT",
      invoiceId: "invoice-1",
      state: "LEASED",
      leaseToken: "expired-token",
      leaseUntil: new Date(now.getTime() - 1000),
    });
    const journal = makeJournal({
      sourceType: "PaymentReceipt",
      sourceId: "receipt-1",
      eventType: "ZARINPAL_INVOICE_RECEIPT",
    });
    const { db, getTask } = makeDb({ task, journal });

    const summary = await dispatchFinancialPostingTasks(db, { now, limit: 1 });

    expect(postVerifiedZarinpalReceiptToLedger).toHaveBeenCalledWith(db, "receipt-1");
    expect(summary.posted).toBe(1);
    expect(getTask().state).toBe("POSTED");
  });

  it("routes customer advance receipt tasks without an invoice to the receipt builder", async () => {
    vi.mocked(postVerifiedZarinpalReceiptToLedger).mockResolvedValue({
      ok: true,
      status: "POSTED",
      journalId: "journal-advance-receipt",
    });
    const task = makeTask({
      sourceEventKey: "mekanix:verified-receipt:receipt-advance-1:v1",
      sourceType: "PaymentReceipt",
      sourceId: "receipt-advance-1",
      eventType: "ZARINPAL_CUSTOMER_ADVANCE_RECEIPT",
      invoiceId: null,
    });
    const journal = makeJournal({
      id: "journal-advance-receipt",
      sourceType: "PaymentReceipt",
      sourceId: "receipt-advance-1",
      eventType: "ZARINPAL_CUSTOMER_ADVANCE_RECEIPT",
    });
    const { db, getTask } = makeDb({ task, journal });

    const summary = await dispatchFinancialPostingTasks(db, { now, limit: 1 });

    expect(postVerifiedZarinpalReceiptToLedger).toHaveBeenCalledWith(db, "receipt-advance-1");
    expect(summary.posted).toBe(1);
    expect(getTask().state).toBe("POSTED");
  });

  it("routes same-case advance application tasks to the matching ledger builder", async () => {
    vi.mocked(postCustomerAdvanceApplicationToLedger).mockResolvedValue({
      ok: true,
      status: "POSTED",
      journalId: "journal-1",
    });
    const task = makeTask({
      sourceEventKey: "mekanix:advance-application:application-1:v1",
      sourceType: "AdvanceApplication",
      sourceId: "application-1",
      eventType: "CUSTOMER_ADVANCE_APPLIED",
    });
    const journal = makeJournal({
      sourceType: "AdvanceApplication",
      sourceId: "application-1",
      eventType: "CUSTOMER_ADVANCE_APPLIED",
    });
    const { db, getTask } = makeDb({ task, journal });

    const summary = await dispatchFinancialPostingTasks(db, { now, limit: 1 });

    expect(postCustomerAdvanceApplicationToLedger).toHaveBeenCalledWith(db, "application-1");
    expect(summary.posted).toBe(1);
    expect(getTask().state).toBe("POSTED");
  });

  it("retries rather than acknowledging when the resulting journal does not match the task amount", async () => {
    vi.mocked(postInvoiceIssuedToLedger).mockResolvedValue({
      ok: true,
      status: "POSTED",
      journalId: "journal-1",
    });
    const { db, getTask } = makeDb({
      journal: makeJournal({ creditTotalIrr: BigInt(209999) }),
    });

    const summary = await dispatchFinancialPostingTasks(db, { now, limit: 1 });

    expect(summary.retried).toBe(1);
    expect(getTask().state).toBe("PENDING");
    expect(getTask().lastError).toBe("FINANCIAL_POSTING_TASK_JOURNAL_MISMATCH");
  });
});

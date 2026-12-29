import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  dispatchLedgerOutboxBatch,
  parseFinancialOutboxPayload,
} from "@/lib/finance/ledger-outbox-dispatcher";
import { deriveOutboxEventKeyV2, derivePostingKeyV2 } from "@/lib/finance/posting-envelope-v2";

const now = new Date("2026-12-29T06:00:00.000Z");

function makeEvent(overrides: Record<string, unknown> = {}) {
  const payload = {
    sourceType: "Invoice",
    sourceId: "invoice-1",
    sourceEventKey: "mekanix:invoice-issued:invoice-1:v1",
    billingCaseId: "billing-case-1",
    invoiceId: "invoice-1",
    amountIrr: "210000",
    currency: "IRR",
    accountingEffect: "GROSS_INVOICE_RECEIVABLE_RECOGNIZED",
  };
  const payloadCanonical = JSON.stringify(payload);
  const payloadDigest = createHash("sha256").update(payloadCanonical, "utf8").digest("hex");
  const postingKey = derivePostingKeyV2(payload.sourceEventKey);
  const eventType = "LEDGER_JOURNAL_POSTED";
  const eventSchemaVersion = 1;
  return {
    id: "outbox-1",
    eventKey: deriveOutboxEventKeyV2(postingKey, 0, eventType, eventSchemaVersion),
    journalId: "journal-1",
    eventOrdinal: 0,
    eventType,
    eventSchemaVersion,
    aggregateType: "BillingCase",
    aggregateId: "billing-case-1",
    payloadCanonical,
    payloadDigest,
    state: "PENDING",
    attemptCount: 0,
    nextAttemptAt: new Date(now.getTime() - 1000),
    leaseToken: null,
    leaseUntil: null,
    deliveredAt: null,
    lastError: null,
    createdAt: new Date(now.getTime() - 5000),
    updatedAt: new Date(now.getTime() - 5000),
    journal: {
      id: "journal-1",
      status: "POSTED",
      eventType: "INVOICE_ISSUED_GROSS",
      sourceType: "Invoice",
      sourceId: "invoice-1",
      sourceEventKey: "mekanix:invoice-issued:invoice-1:v1",
      postingKey,
      currency: "IRR",
      financialUnitStatus: "VERIFIED_IRR",
      debitTotalIrr: BigInt(210000),
      creditTotalIrr: BigInt(210000),
    },
    ...overrides,
  };
}

function makeDb(options: {
  event?: any;
  failDeliveryUpdate?: boolean;
  existingReceipt?: any;
} = {}) {
  let event = options.event ?? makeEvent();
  const receipts = new Map<string, any>();
  if (options.existingReceipt) {
    receipts.set(event.eventKey + ":ledger-integrity-v1", options.existingReceipt);
  }

  const db: any = {
    ledgerOutboxEvent: {
      findFirst: vi.fn(async () => {
        if (event.state === "PENDING" && event.nextAttemptAt <= now) return { id: event.id };
        if (event.state === "LEASED" && event.leaseUntil && event.leaseUntil <= now) return { id: event.id };
        return null;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (data.state === "LEASED") {
          const eligible =
            (event.state === "PENDING" && event.nextAttemptAt <= now) ||
            (event.state === "LEASED" && event.leaseUntil && event.leaseUntil <= now);
          if (event.id !== where.id || !eligible) return { count: 0 };
          event = {
            ...event,
            ...data,
            attemptCount: event.attemptCount + 1,
          };
          return { count: 1 };
        }
        if (data.state === "DELIVERED" && options.failDeliveryUpdate) {
          throw new Error("temporary database failure");
        }
        if (event.id !== where.id || event.state !== "LEASED" || event.leaseToken !== where.leaseToken) {
          return { count: 0 };
        }
        event = { ...event, ...data };
        return { count: 1 };
      }),
      findUnique: vi.fn(async () => event),
    },
    financialOutboxConsumerReceipt: {
      findUnique: vi.fn(async ({ where }: any) => receipts.get(
        where.eventKey_consumerName.eventKey + ":" + where.eventKey_consumerName.consumerName,
      ) ?? null),
      create: vi.fn(async ({ data }: any) => {
        const key = data.eventKey + ":" + data.consumerName;
        if (receipts.has(key)) throw new Error("unique conflict");
        const row = { id: "consumer-receipt-1", ...data };
        receipts.set(key, row);
        return row;
      }),
    },
  };
  return {
    db,
    getEvent: () => event,
    receipts,
  };
}

describe("financial ledger outbox dispatcher", () => {
  it("validates the canonical IRR payload", () => {
    const event = makeEvent();
    expect(parseFinancialOutboxPayload(event.payloadCanonical)).toMatchObject({
      sourceType: "Invoice",
      sourceId: "invoice-1",
      amountIrr: "210000",
      currency: "IRR",
    });
  });

  it("leases, verifies and idempotently acknowledges a posted journal event", async () => {
    const { db, getEvent, receipts } = makeDb();

    const summary = await dispatchLedgerOutboxBatch(db, { now, limit: 1 });

    expect(summary).toEqual({ claimed: 1, delivered: 1, retried: 0, dead: 0, idle: false });
    expect(getEvent().state).toBe("DELIVERED");
    expect(getEvent().deliveredAt).toEqual(now);
    expect(getEvent().leaseToken).toBeNull();
    expect(receipts.size).toBe(1);
    expect(db.financialOutboxConsumerReceipt.create).toHaveBeenCalledTimes(1);
  });

  it("replays an existing consumer receipt without creating a duplicate", async () => {
    const event = makeEvent();
    const existingReceipt = {
      id: "consumer-receipt-existing",
      eventKey: event.eventKey,
      consumerName: "ledger-integrity-v1",
      payloadDigest: event.payloadDigest,
      processedAt: now,
    };
    const { db, getEvent } = makeDb({ event, existingReceipt });

    const summary = await dispatchLedgerOutboxBatch(db, { now, limit: 1 });

    expect(summary.delivered).toBe(1);
    expect(getEvent().state).toBe("DELIVERED");
    expect(db.financialOutboxConsumerReceipt.create).not.toHaveBeenCalled();
  });

  it("dead-letters a payload digest mismatch without retrying corrupt evidence", async () => {
    const { db, getEvent } = makeDb({ event: makeEvent({ payloadDigest: "0".repeat(64) }) });

    const summary = await dispatchLedgerOutboxBatch(db, { now, limit: 1 });

    expect(summary.dead).toBe(1);
    expect(getEvent().state).toBe("DEAD");
    expect(getEvent().lastError).toBe("FINANCIAL_OUTBOX_PAYLOAD_DIGEST_MISMATCH");
  });

  it("dead-letters a journal whose source identity or balanced IRR total disagrees with the event", async () => {
    const badEvent = makeEvent({
      journal: {
        ...makeEvent().journal,
        debitTotalIrr: BigInt(210000),
        creditTotalIrr: BigInt(209999),
      },
    });
    const { db, getEvent } = makeDb({ event: badEvent });

    const summary = await dispatchLedgerOutboxBatch(db, { now, limit: 1 });

    expect(summary.dead).toBe(1);
    expect(getEvent().state).toBe("DEAD");
    expect(getEvent().lastError).toBe("FINANCIAL_OUTBOX_JOURNAL_IDENTITY_MISMATCH");
    expect(db.financialOutboxConsumerReceipt.create).not.toHaveBeenCalled();
  });

  it("dead-letters an Outbox key that is not derived from its journal posting identity", async () => {
    const { db, getEvent } = makeDb({
      event: makeEvent({ eventKey: "forged-outbox-event-key" }),
    });

    const summary = await dispatchLedgerOutboxBatch(db, { now, limit: 1 });

    expect(summary.dead).toBe(1);
    expect(getEvent().state).toBe("DEAD");
    expect(getEvent().lastError).toBe("FINANCIAL_OUTBOX_JOURNAL_IDENTITY_MISMATCH");
  });

  it("rejects a receipt payload bound to the wrong invoice identity", () => {
    const event = makeEvent();
    const payload = JSON.parse(event.payloadCanonical);
    payload.invoiceId = "invoice-other";
    expect(() => parseFinancialOutboxPayload(JSON.stringify(payload))).toThrow(
      "FINANCIAL_OUTBOX_SOURCE_BINDING_MISMATCH",
    );
  });

  it("dead-letters a transient failure after the configured attempt ceiling", async () => {
    const badJournal = {
      ...makeEvent().journal,
      debitTotalIrr: BigInt(210000),
      creditTotalIrr: BigInt(209999),
    };
    const { db, getEvent } = makeDb({
      event: makeEvent({ attemptCount: 7, journal: badJournal }),
    });

    const summary = await dispatchLedgerOutboxBatch(db, { now, limit: 1 });

    expect(summary.dead).toBe(1);
    expect(getEvent().attemptCount).toBe(8);
    expect(getEvent().state).toBe("DEAD");
  });

  it("releases a transiently failed delivery for bounded retry", async () => {
    const { db, getEvent } = makeDb({ failDeliveryUpdate: true });

    const summary = await dispatchLedgerOutboxBatch(db, { now, limit: 1 });

    expect(summary.retried).toBe(1);
    expect(getEvent().state).toBe("PENDING");
    expect(getEvent().attemptCount).toBe(1);
    expect(getEvent().nextAttemptAt.getTime()).toBeGreaterThan(now.getTime());
    expect(getEvent().lastError).toBe("OUTBOX_DISPATCH_FAILED");
    expect(getEvent().leaseToken).toBeNull();
  });

  it("reclaims an expired lease using compare-and-set", async () => {
    const { db, getEvent } = makeDb({
      event: makeEvent({
        state: "LEASED",
        leaseToken: "expired-token",
        leaseUntil: new Date(now.getTime() - 1000),
      }),
    });

    const summary = await dispatchLedgerOutboxBatch(db, { now, limit: 1 });

    expect(summary.delivered).toBe(1);
    expect(getEvent().state).toBe("DELIVERED");
    expect(getEvent().attemptCount).toBe(1);
  });
});

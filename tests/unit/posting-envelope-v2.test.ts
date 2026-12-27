import { describe, expect, it } from "vitest";
import {
  canonicalizePostingEnvelopeV2,
  deriveOutboxEventKeyV2,
  validatePostingEnvelopeV2,
  type PostingEnvelopeV2,
} from "@/lib/finance/posting-envelope-v2";

function validEnvelope(overrides: Partial<PostingEnvelopeV2> = {}): PostingEnvelopeV2 {
  const postingKey = "invoice:invoice-001:settlement";
  const firstType = "SETTLEMENT_POSTED";
  const secondType = "TECHNICIAN_ALLOCATION_READY";
  return {
    envelopeVersion: 2,
    canonicalSchemaVersion: 2,
    posting: {
      postingKey,
      sourceEventKey: "invoice-snapshot:snapshot-001:settle",
      eventType: "INVOICE_SETTLEMENT",
      source: {
        type: "InvoiceSnapshot",
        id: "invoice-001",
        versionOrSnapshotId: "snapshot-001-v1",
      },
      currency: "IRR",
      financialUnitStatus: "VERIFIED_IRR",
      policy: {
        policyId: "settlement-policy",
        policyVersionId: "settlement-policy-v3",
        policyContentDigest: "sha256:approved-policy-digest",
      },
      reversalOfJournalId: null,
    },
    journal: {
      lines: [
        {
          lineNumber: 1,
          accountCode: "GATEWAY_CLEARING",
          side: "DEBIT",
          amountIrr: "125000",
          sourceRecordType: "PaymentReceipt",
          sourceRecordId: "receipt-001",
        },
        {
          lineNumber: 2,
          accountCode: "INVOICE_SETTLEMENT_CLEARING",
          side: "CREDIT",
          amountIrr: "125000",
          sourceRecordType: "PaymentReceipt",
          sourceRecordId: "receipt-001",
        },
      ],
    },
    outbox: [
      {
        eventKey: deriveOutboxEventKeyV2(postingKey, 0, firstType, 1),
        eventType: firstType,
        eventSchemaVersion: 1,
        aggregateType: "Invoice",
        aggregateId: "invoice-001",
        payload: { journalRef: "journal-ref-001", amountIrr: "125000" },
      },
      {
        eventKey: deriveOutboxEventKeyV2(postingKey, 1, secondType, 1),
        eventType: secondType,
        eventSchemaVersion: 1,
        aggregateType: "Settlement",
        aggregateId: "settlement-001",
        payload: { allocationRef: "allocation-001" },
      },
    ],
    ...overrides,
  };
}

function canonical(envelope: PostingEnvelopeV2): string {
  const result = canonicalizePostingEnvelopeV2(envelope);
  if (!result.ok) throw new Error(result.code);
  return result.canonical;
}

describe("Posting Envelope V2 validation", () => {
  it("accepts a balanced IRR envelope with immutable policy and outbox descriptors", () => {
    expect(validatePostingEnvelopeV2(validEnvelope())).toEqual({
      ok: true,
      debitTotalIrr: "125000",
      creditTotalIrr: "125000",
      lineCount: 2,
      outboxCount: 2,
    });
  });

  it("allows an explicitly policy-neutral event without inventing a policy version", () => {
    const envelope = validEnvelope();
    envelope.posting.policy = null;
    expect(validatePostingEnvelopeV2(envelope).ok).toBe(true);
  });

  it.each([
    { envelopeVersion: 1 },
    { canonicalSchemaVersion: 1 },
  ])("rejects an unsupported canonical contract version", (override) => {
    expect(validatePostingEnvelopeV2({
      ...validEnvelope(),
      ...override,
    })).toEqual({ ok: false, code: "UNSUPPORTED_VERSION" });
  });

  it("requires source snapshot identity and verified IRR provenance", () => {
    const missingSnapshot = validEnvelope();
    missingSnapshot.posting.source.versionOrSnapshotId = "";
    expect(validatePostingEnvelopeV2(missingSnapshot)).toMatchObject({
      ok: false,
      code: "INVALID_POSTING",
    });

    const unverified = validEnvelope();
    (unverified.posting as { financialUnitStatus: string }).financialUnitStatus = "UNVERIFIED";
    expect(validatePostingEnvelopeV2(unverified)).toMatchObject({
      ok: false,
      code: "INVALID_POSTING",
    });
  });

  it("validates a supplied policy reference without imposing a default policy", () => {
    const envelope = validEnvelope();
    envelope.posting.policy = {
      policyId: "policy",
      policyVersionId: "",
      policyContentDigest: "digest",
    };
    expect(validatePostingEnvelopeV2(envelope)).toMatchObject({
      ok: false,
      code: "INVALID_POLICY",
    });
  });

  it.each(["0", "-1", "+1", "01", "1.0", "1e3", "9007199254740992", " 12"])(
    "rejects non-canonical or out-of-range IRR amount %s",
    (amountIrr) => {
      const envelope = validEnvelope();
      envelope.journal.lines[0].amountIrr = amountIrr;
      expect(validatePostingEnvelopeV2(envelope)).toMatchObject({
        ok: false,
        code: "INVALID_AMOUNT",
      });
    },
  );

  it("uses exact integer totals and rejects aggregate overflow", () => {
    const envelope = validEnvelope();
    envelope.journal.lines = [
      { ...envelope.journal.lines[0], amountIrr: "9007199254740991" },
      { ...envelope.journal.lines[1], lineNumber: 2, amountIrr: "9007199254740991" },
      {
        ...envelope.journal.lines[0],
        lineNumber: 3,
        side: "DEBIT",
        amountIrr: "1",
      },
      {
        ...envelope.journal.lines[1],
        lineNumber: 4,
        side: "CREDIT",
        amountIrr: "1",
      },
    ];
    expect(validatePostingEnvelopeV2(envelope)).toMatchObject({
      ok: false,
      code: "TOTAL_OUT_OF_RANGE",
    });
  });

  it("requires contiguous one-based line numbers and balanced debit/credit totals", () => {
    const gap = validEnvelope();
    gap.journal.lines[1].lineNumber = 3;
    expect(validatePostingEnvelopeV2(gap)).toMatchObject({
      ok: false,
      code: "INVALID_LINE_ORDER",
    });

    const unbalanced = validEnvelope();
    unbalanced.journal.lines[1].amountIrr = "125001";
    expect(validatePostingEnvelopeV2(unbalanced)).toMatchObject({
      ok: false,
      code: "UNBALANCED",
    });
  });

  it("requires stable event keys derived from posting identity, order, type and schema", () => {
    const envelope = validEnvelope();
    envelope.outbox[0].eventKey = "client-selected-event-key";
    expect(validatePostingEnvelopeV2(envelope)).toMatchObject({
      ok: false,
      code: "INVALID_OUTBOX_KEY",
    });
  });

  it("rejects duplicate event keys and malformed outbox descriptors", () => {
    const duplicate = validEnvelope();
    duplicate.outbox[1].eventKey = duplicate.outbox[0].eventKey;
    expect(validatePostingEnvelopeV2(duplicate)).toMatchObject({
      ok: false,
      code: "INVALID_OUTBOX_KEY",
    });

    const malformed = validEnvelope();
    malformed.outbox[0].eventSchemaVersion = 0;
    expect(validatePostingEnvelopeV2(malformed)).toMatchObject({
      ok: false,
      code: "INVALID_OUTBOX_EVENT",
    });
  });

  it("rejects values that are not representable as canonical JSON", () => {
    const withUndefined = validEnvelope();
    withUndefined.outbox[0].payload = { value: undefined } as never;
    expect(validatePostingEnvelopeV2(withUndefined)).toMatchObject({
      ok: false,
      code: "INVALID_JSON_PAYLOAD",
    });

    const withInfinity = validEnvelope();
    withInfinity.outbox[0].payload = { value: Infinity };
    expect(validatePostingEnvelopeV2(withInfinity)).toMatchObject({
      ok: false,
      code: "INVALID_JSON_PAYLOAD",
    });

    const fractional = validEnvelope();
    fractional.outbox[0].payload = { value: 1.25 };
    expect(validatePostingEnvelopeV2(fractional)).toMatchObject({
      ok: false,
      code: "INVALID_JSON_PAYLOAD",
    });

    const unsafeInteger = validEnvelope();
    unsafeInteger.outbox[0].payload = { value: Number.MAX_SAFE_INTEGER + 1 };
    expect(validatePostingEnvelopeV2(unsafeInteger)).toMatchObject({
      ok: false,
      code: "INVALID_JSON_PAYLOAD",
    });

    const cyclic = validEnvelope();
    const payload: Record<string, unknown> = {};
    payload.self = payload;
    cyclic.outbox[0].payload = payload as never;
    expect(validatePostingEnvelopeV2(cyclic)).toMatchObject({
      ok: false,
      code: "INVALID_JSON_PAYLOAD",
    });
  });

  it("does not mutate the supplied envelope", () => {
    const envelope = validEnvelope();
    const before = structuredClone(envelope);
    validatePostingEnvelopeV2(envelope);
    canonicalizePostingEnvelopeV2(envelope);
    expect(envelope).toEqual(before);
  });
});

describe("Posting Envelope V2 canonicalization", () => {
  it("is deterministic when nested payload object keys are inserted in different orders", () => {
    const first = validEnvelope();
    first.outbox[0].payload = { z: 1, nested: { b: true, a: "x" }, a: 2 };

    const second = validEnvelope();
    second.outbox[0].payload = { a: 2, nested: { a: "x", b: true }, z: 1 };

    expect(canonical(first)).toBe(canonical(second));
  });

  it("includes source, policy, journal and outbox facts in canonical bytes", () => {
    const base = validEnvelope();
    const baseCanonical = canonical(base);

    const changedSource = structuredClone(base);
    changedSource.posting.source.versionOrSnapshotId = "snapshot-001-v2";
    expect(canonical(changedSource)).not.toBe(baseCanonical);

    const changedPolicy = structuredClone(base);
    changedPolicy.posting.policy!.policyContentDigest = "sha256:changed";
    expect(canonical(changedPolicy)).not.toBe(baseCanonical);

    const changedLine = structuredClone(base);
    changedLine.journal.lines[0].accountCode = "OTHER_CLEARING";
    expect(canonical(changedLine)).not.toBe(baseCanonical);

    const changedOutbox = structuredClone(base);
    changedOutbox.outbox[0].payload = { journalRef: "different-journal" };
    expect(canonical(changedOutbox)).not.toBe(baseCanonical);
  });

  it("preserves line and outbox order", () => {
    const base = validEnvelope();
    const reorderedLines = structuredClone(base);
    reorderedLines.journal.lines.reverse();
    reorderedLines.journal.lines.forEach((line, index) => {
      line.lineNumber = index + 1;
    });
    expect(canonical(reorderedLines)).not.toBe(canonical(base));

    const reorderedEvents = structuredClone(base);
    reorderedEvents.outbox.reverse();
    reorderedEvents.outbox.forEach((event, index) => {
      event.eventKey = deriveOutboxEventKeyV2(
        reorderedEvents.posting.postingKey,
        index,
        event.eventType,
        event.eventSchemaVersion,
      );
    });
    expect(canonical(reorderedEvents)).not.toBe(canonical(base));
  });

  it("excludes unknown operational fields from the canonical projection", () => {
    const base = validEnvelope();
    const withOperationalFields = {
      ...base,
      journalId: "generated-journal-id",
      postingAttemptToken: "attempt-token",
      createdAt: "2099-01-01T00:00:00.000Z",
      outbox: base.outbox.map((event) => ({
        ...event,
        deliveryAttemptId: "delivery-attempt",
        attemptCount: 9,
      })),
    };
    expect(canonical(withOperationalFields as PostingEnvelopeV2)).toBe(canonical(base));
  });

  it("normalizes negative zero in JSON payloads to zero", () => {
    const envelope = validEnvelope();
    envelope.outbox[0].payload = { value: -0 };
    expect(canonical(envelope)).toContain('"value":0');
  });
});

describe("Outbox V2 event identity", () => {
  it("derives stable, distinct keys for different ordinals and event descriptors", () => {
    const key0 = deriveOutboxEventKeyV2("posting:1", 0, "EVENT_A", 1);
    const key1 = deriveOutboxEventKeyV2("posting:1", 1, "EVENT_A", 1);
    const key2 = deriveOutboxEventKeyV2("posting:1", 0, "EVENT_B", 1);
    expect(key0).not.toBe(key1);
    expect(key0).not.toBe(key2);
    expect(key0).toBe(deriveOutboxEventKeyV2("posting:1", 0, "EVENT_A", 1));
  });

  it("rejects invalid identity inputs rather than silently normalizing them", () => {
    expect(() => deriveOutboxEventKeyV2(" ", 0, "EVENT_A", 1)).toThrow();
    expect(() => deriveOutboxEventKeyV2("posting:1", -1, "EVENT_A", 1)).toThrow();
  });
});


describe("Posting Envelope V2 canonical field coverage", () => {
  it("changes canonical bytes for every source and policy identity field", () => {
    const base = validEnvelope();
    const baseline = canonical(base);
    const mutations: Array<(value: PostingEnvelopeV2) => void> = [
      (value) => { value.posting.postingKey = "invoice:invoice-002:settlement"; value.outbox.forEach((event, index) => {
        event.eventKey = deriveOutboxEventKeyV2(value.posting.postingKey, index, event.eventType, event.eventSchemaVersion);
      }); },
      (value) => { value.posting.sourceEventKey = "invoice-snapshot:snapshot-002:settle"; },
      (value) => { value.posting.eventType = "INVOICE_ADJUSTMENT"; },
      (value) => { value.posting.source.type = "CreditNoteSnapshot"; },
      (value) => { value.posting.source.id = "invoice-002"; },
      (value) => { value.posting.source.versionOrSnapshotId = "snapshot-001-v2"; },
      (value) => { value.posting.policy!.policyId = "other-policy"; },
      (value) => { value.posting.policy!.policyVersionId = "settlement-policy-v4"; },
      (value) => { value.posting.policy!.policyContentDigest = "sha256:other-digest"; },
      (value) => { value.posting.reversalOfJournalId = "journal-original"; },
    ];

    for (const mutate of mutations) {
      const changed = structuredClone(base);
      mutate(changed);
      expect(validatePostingEnvelopeV2(changed).ok).toBe(true);
      expect(canonical(changed)).not.toBe(baseline);
    }
  });

  it("changes canonical bytes for every journal-line accounting field", () => {
    const base = validEnvelope();
    const baseline = canonical(base);
    const mutations: Array<(value: PostingEnvelopeV2) => void> = [
      (value) => { value.journal.lines[0].accountCode = "OTHER_CLEARING"; },
      (value) => {
        value.journal.lines[0].side = "CREDIT";
        value.journal.lines[1].side = "DEBIT";
      },
      (value) => {
        value.journal.lines[0].amountIrr = "125001";
        value.journal.lines[1].amountIrr = "125001";
      },
      (value) => { value.journal.lines[0].sourceRecordType = "InvoiceSnapshot"; },
      (value) => { value.journal.lines[0].sourceRecordId = "snapshot-001-v2"; },
      (value) => {
        value.journal.lines.reverse();
        value.journal.lines.forEach((line, index) => { line.lineNumber = index + 1; });
      },
    ];

    for (const mutate of mutations) {
      const changed = structuredClone(base);
      mutate(changed);
      expect(validatePostingEnvelopeV2(changed).ok).toBe(true);
      expect(canonical(changed)).not.toBe(baseline);
    }
  });

  it("changes canonical bytes for every outbox publication field", () => {
    const base = validEnvelope();
    const baseline = canonical(base);
    const mutations: Array<(value: PostingEnvelopeV2) => void> = [
      (value) => {
        value.outbox[0].eventType = "SETTLEMENT_RECONCILED";
        value.outbox[0].eventKey = deriveOutboxEventKeyV2(
          value.posting.postingKey, 0, value.outbox[0].eventType, value.outbox[0].eventSchemaVersion,
        );
      },
      (value) => {
        value.outbox[0].eventSchemaVersion = 2;
        value.outbox[0].eventKey = deriveOutboxEventKeyV2(
          value.posting.postingKey, 0, value.outbox[0].eventType, value.outbox[0].eventSchemaVersion,
        );
      },
      (value) => { value.outbox[0].aggregateType = "Settlement"; },
      (value) => { value.outbox[0].aggregateId = "settlement-002"; },
      (value) => { value.outbox[0].payload = { journalRef: "journal-ref-002" }; },
      (value) => {
        value.outbox[0].eventKey = deriveOutboxEventKeyV2(
          value.posting.postingKey, 0, value.outbox[0].eventType, value.outbox[0].eventSchemaVersion,
        ) + ":changed";
      },
    ];

    for (const mutate of mutations) {
      const changed = structuredClone(base);
      mutate(changed);
      if (validatePostingEnvelopeV2(changed).ok) {
        expect(canonical(changed)).not.toBe(baseline);
      } else {
        expect(canonicalizePostingEnvelopeV2(changed).ok).toBe(false);
      }
    }
  });

  it("rejects non-IRR and unverified financial provenance as hard accounting invariants", () => {
    const wrongCurrency = validEnvelope();
    (wrongCurrency.posting as { currency: string }).currency = "USD";
    expect(validatePostingEnvelopeV2(wrongCurrency)).toMatchObject({
      ok: false,
      code: "INVALID_POSTING",
    });

    const wrongProvenance = validEnvelope();
    (wrongProvenance.posting as { financialUnitStatus: string }).financialUnitStatus = "UNVERIFIED";
    expect(validatePostingEnvelopeV2(wrongProvenance)).toMatchObject({
      ok: false,
      code: "INVALID_POSTING",
    });
  });
});

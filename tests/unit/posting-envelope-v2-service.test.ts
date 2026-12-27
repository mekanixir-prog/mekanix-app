import { describe, expect, it, vi } from "vitest";
import {
  deriveOutboxEventKeyV2,
  derivePostingKeyV2,
  type PostingEnvelopeV2,
} from "@/lib/finance/posting-envelope-v2";
import {
  postPostingEnvelopeV2,
  type PostingEnvelopeV2Guards,
  type PostingEnvelopeV2Adapter,
  type PostingGuardResult,
} from "@/lib/finance/posting-envelope-v2-service";

function validEnvelope(): PostingEnvelopeV2 {
  const sourceEventKey = "invoice-snapshot:snapshot-001:settle";
  const postingKey = derivePostingKeyV2(sourceEventKey);
  const firstType = "SETTLEMENT_POSTED";
  const secondType = "TECHNICIAN_ALLOCATION_READY";
  return {
    envelopeVersion: 2,
    canonicalSchemaVersion: 2,
    posting: {
      postingKey,
      sourceEventKey,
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
  };
}

function allowed(
  kind: "EVENT_TYPE" | "POLICY" | "SOURCE_SNAPSHOT" | "REVERSAL_TARGET" | "ACCOUNT" | "OUTBOX_EVENT",
  subjectKey: string,
): PostingGuardResult {
  return { ok: true, proof: { kind, subjectKey, revision: "registry-revision-1" } };
}

function makeGuards(
  overrides: Partial<PostingEnvelopeV2Guards> = {},
): PostingEnvelopeV2Guards {
  return {
    validateEventType: vi.fn(async ({ eventType, sourceType }) => allowed("EVENT_TYPE", eventType + ":" + sourceType)),
    validatePolicy: vi.fn(async ({ eventType, policy }) => allowed(
      "POLICY",
      policy ? policy.policyId + ":" + policy.policyVersionId + ":" + policy.policyContentDigest : eventType + ":policy-neutral",
    )),
    verifySourceSnapshot: vi.fn(async ({ sourceType, sourceId, versionOrSnapshotId, sourceEventKey }) => allowed(
      "SOURCE_SNAPSHOT",
      sourceType + ":" + sourceId + ":" + versionOrSnapshotId + ":" + sourceEventKey,
    )),
    validateAccountCode: vi.fn(async ({ line }) => allowed(
      "ACCOUNT",
      line.lineNumber + ":" + line.accountCode + ":" + line.sourceRecordType + ":" + line.sourceRecordId,
    )),
    validateOutboxEvent: vi.fn(async ({ event }) => allowed("OUTBOX_EVENT", event.eventKey)),
    validateReversalTarget: vi.fn(async ({ reversalOfJournalId }) => allowed(
      "REVERSAL_TARGET",
      reversalOfJournalId,
    )),
    ...overrides,
  };
}

function makeAdapter(
  result: Awaited<ReturnType<PostingEnvelopeV2Adapter["post"]>> = {
    status: "POSTED",
    journalId: "journal-001",
  },
): PostingEnvelopeV2Adapter {
  return { post: vi.fn(async () => result) };
}

describe("Posting Envelope V2 application boundary", () => {
  it("runs trusted guards in order before a single atomic adapter call", async () => {
    const order: string[] = [];
    const guards = makeGuards({
      validateEventType: vi.fn(async () => {
        order.push("event");
        return allowed("EVENT_TYPE", "INVOICE_SETTLEMENT:InvoiceSnapshot");
      }),
      validatePolicy: vi.fn(async () => {
        order.push("policy");
        return allowed("POLICY", "settlement-policy:settlement-policy-v3:sha256:approved-policy-digest");
      }),
      verifySourceSnapshot: vi.fn(async () => {
        order.push("source");
        return allowed("SOURCE_SNAPSHOT", "InvoiceSnapshot:invoice-001:snapshot-001-v1:invoice-snapshot:snapshot-001:settle");
      }),
      validateAccountCode: vi.fn(async ({ line, lineOrdinal }) => {
        order.push("account:" + lineOrdinal);
        const accountCode = lineOrdinal === 0 ? "GATEWAY_CLEARING" : "INVOICE_SETTLEMENT_CLEARING";
        return allowed(
          "ACCOUNT",
          line.lineNumber + ":" + accountCode + ":" + line.sourceRecordType + ":" + line.sourceRecordId,
        );
      }),
      validateOutboxEvent: vi.fn(async ({ event, eventOrdinal }) => {
        order.push("outbox:" + eventOrdinal);
        return allowed("OUTBOX_EVENT", event.eventKey);
      }),
    });
    const adapter = makeAdapter();

    const result = await postPostingEnvelopeV2(validEnvelope(), { guards, adapter });

    expect(result).toEqual({
      ok: true,
      status: "POSTED",
      journalId: "journal-001",
    });
    expect(order).toEqual([
      "event",
      "policy",
      "source",
      "account:0",
      "account:1",
      "outbox:0",
      "outbox:1",
    ]);
    expect(adapter.post).toHaveBeenCalledTimes(1);
    expect(adapter.post).toHaveBeenCalledWith(expect.objectContaining({
      postingKey: derivePostingKeyV2("invoice-snapshot:snapshot-001:settle"),
      sourceEventKey: "invoice-snapshot:snapshot-001:settle",
    }));
  });

  it("rejects a client-selected posting key that is not derived from the source event", async () => {
    const envelope = validEnvelope();
    envelope.posting.postingKey = "client-selected-posting-key";
    envelope.outbox = envelope.outbox.map((event, eventOrdinal) => ({
      ...event,
      eventKey: deriveOutboxEventKeyV2(
        envelope.posting.postingKey,
        eventOrdinal,
        event.eventType,
        event.eventSchemaVersion,
      ),
    }));
    const guards = makeGuards();
    const adapter = makeAdapter();

    const result = await postPostingEnvelopeV2(envelope, { guards, adapter });

    expect(result).toEqual({ ok: false, code: "INVALID_POSTING_KEY" });
    expect(guards.validateEventType).not.toHaveBeenCalled();
    expect(adapter.post).not.toHaveBeenCalled();
  });

  it("rejects malformed envelopes before calling any guard or adapter", async () => {
    const envelope = validEnvelope();
    envelope.journal.lines[1].amountIrr = "125001";
    const guards = makeGuards();
    const adapter = makeAdapter();

    const result = await postPostingEnvelopeV2(envelope, { guards, adapter });

    expect(result).toEqual({ ok: false, code: "UNBALANCED" });
    expect(guards.validateEventType).not.toHaveBeenCalled();
    expect(adapter.post).not.toHaveBeenCalled();
  });

  it.each([
    ["event type", "validateEventType", "EVENT_TYPE_NOT_ALLOWED"],
    ["policy", "validatePolicy", "POLICY_REQUIRED"],
    ["source snapshot", "verifySourceSnapshot", "SOURCE_SNAPSHOT_MISMATCH"],
    ["account", "validateAccountCode", "ACCOUNT_NOT_ALLOWED"],
    ["outbox event", "validateOutboxEvent", "OUTBOX_EVENT_NOT_ALLOWED"],
  ] as const)(
    "fails closed when the %s guard rejects",
    async (_label, guardName, code) => {
      const guards = makeGuards({
        [guardName]: vi.fn(async () => ({ ok: false, code })),
      });
      const adapter = makeAdapter();

      const result = await postPostingEnvelopeV2(validEnvelope(), {
        guards,
        adapter,
      });

      expect(result).toEqual({ ok: false, code });
      expect(adapter.post).not.toHaveBeenCalled();
    },
  );

  it("rejects malformed or mismatched guard proofs before persistence", async () => {
    const guards = makeGuards({
      validatePolicy: vi.fn(async () => ({
        ok: true as const,
        proof: {
          kind: "SOURCE_SNAPSHOT" as const,
          subjectKey: "",
          revision: "",
        },
      })),
    });
    const adapter = makeAdapter();

    const result = await postPostingEnvelopeV2(validEnvelope(), {
      guards,
      adapter,
    });

    expect(result).toEqual({ ok: false, code: "INVALID_GUARD_PROOF" });
    expect(adapter.post).not.toHaveBeenCalled();
  });

  it("checks a reversal target only when the envelope requests a reversal", async () => {
    const envelope = validEnvelope();
    envelope.posting.reversalOfJournalId = "journal-original";
    const guards = makeGuards();
    const adapter = makeAdapter();

    await postPostingEnvelopeV2(envelope, { guards, adapter });

    expect(guards.validateReversalTarget).toHaveBeenCalledWith({
      reversalOfJournalId: "journal-original",
      postingKey: envelope.posting.postingKey,
    });
  });

  it("does not invent a policy when an event is explicitly policy-neutral", async () => {
    const envelope = validEnvelope();
    envelope.posting.policy = null;
    const guards = makeGuards();
    const adapter = makeAdapter();

    const result = await postPostingEnvelopeV2(envelope, { guards, adapter });

    expect(result.ok).toBe(true);
    expect(guards.validatePolicy).toHaveBeenCalledWith({
      eventType: envelope.posting.eventType,
      policy: null,
    });
  });

  it.each([
    [{ status: "REPLAYED", journalId: "journal-existing" }, {
      ok: true,
      status: "REPLAYED",
      journalId: "journal-existing",
    }],
    [{ status: "IDEMPOTENCY_CONFLICT" }, {
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
    }],
    [{ status: "INCOMPLETE_EXISTING" }, {
      ok: false,
      code: "INCOMPLETE_EXISTING",
    }],
    [{ status: "RETRYABLE_FAILURE" }, {
      ok: false,
      code: "STORAGE_RETRYABLE",
      retryable: true,
    }],
    [{ status: "REJECTED", code: "PERSISTED_INVARIANT_VIOLATION" }, {
      ok: false,
      code: "PERSISTED_INVARIANT_VIOLATION",
    }],
    [{ status: "REJECTED", code: "GUARD_PROOF_STALE" }, {
      ok: false,
      code: "GUARD_PROOF_STALE",
    }],
  ] as const)("maps adapter outcome %j to a stable service result", async (adapterResult, expected) => {
    const result = await postPostingEnvelopeV2(validEnvelope(), {
      guards: makeGuards(),
      adapter: makeAdapter(adapterResult),
    });
    expect(result).toEqual(expected);
  });

  it("rejects a proof for a different subject even when its kind is correct", async () => {
    const guards = makeGuards({
      validateEventType: vi.fn(async () => allowed("EVENT_TYPE", "UNRELATED_EVENT:InvoiceSnapshot")),
    });
    const adapter = makeAdapter();

    const result = await postPostingEnvelopeV2(validEnvelope(), { guards, adapter });

    expect(result).toEqual({ ok: false, code: "INVALID_GUARD_PROOF" });
    expect(adapter.post).not.toHaveBeenCalled();
  });

  it("passes every versioned guard proof to the adapter for in-transaction revalidation", async () => {
    const adapter = makeAdapter();
    await postPostingEnvelopeV2(validEnvelope(), {
      guards: makeGuards(),
      adapter,
    });

    const postedInput = vi.mocked(adapter.post).mock.calls[0][0];
    expect(postedInput.guardProofs.map((proof) => proof.kind)).toEqual([
      "EVENT_TYPE",
      "POLICY",
      "SOURCE_SNAPSHOT",
      "ACCOUNT",
      "ACCOUNT",
      "OUTBOX_EVENT",
      "OUTBOX_EVENT",
    ]);
    expect(postedInput.guardProofs.every((proof) =>
      proof.subjectKey.length > 0 && proof.revision.length > 0
    )).toBe(true);
  });

  it("passes the exact canonical identity, not a lossy numeric projection", async () => {
    const envelope = validEnvelope();
    envelope.journal.lines[0].amountIrr = "9007199254740991";
    envelope.journal.lines[1].amountIrr = "9007199254740991";
    const adapter = makeAdapter();

    await postPostingEnvelopeV2(envelope, {
      guards: makeGuards(),
      adapter,
    });

    const postedInput = vi.mocked(adapter.post).mock.calls[0][0];
    expect(postedInput.canonicalIdentity).toContain('"amountIrr":"9007199254740991"');
    expect(postedInput.envelope.journal.lines[0].amountIrr).toBe("9007199254740991");
  });

  it("does not invoke the adapter when the trusted source guard throws", async () => {
    const guards = makeGuards({
      verifySourceSnapshot: vi.fn(async () => {
        throw new Error("source registry unavailable");
      }),
    });
    const adapter = makeAdapter();

    await expect(postPostingEnvelopeV2(validEnvelope(), { guards, adapter }))
      .rejects.toThrow("source registry unavailable");
    expect(adapter.post).not.toHaveBeenCalled();
  });
});

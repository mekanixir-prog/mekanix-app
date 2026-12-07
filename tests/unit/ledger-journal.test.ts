import { describe, expect, it } from "vitest";
import { canonicalizeJournalDraft, validateBalancedJournal, type JournalDraftInput } from "@/lib/finance/ledger-journal";

function validDraft(overrides: Partial<JournalDraftInput> = {}): JournalDraftInput {
  return {
    journalId: "journal-001",
    eventType: "ADVANCE_RECEIVED",
    sourceType: "PaymentReceipt",
    sourceId: "receipt-001",
    idempotencyKey: "receipt:receipt-001:ADVANCE",
    currency: "IRR",
    financialUnitStatus: "VERIFIED_IRR",
    lines: [
      {
        accountId: "gateway-clearing",
        side: "DEBIT",
        amountIrr: 125_000,
        sourceRecordType: "PaymentReceipt",
        sourceRecordId: "receipt-001",
      },
      {
        accountId: "customer-advance-liability",
        side: "CREDIT",
        amountIrr: 125_000,
        sourceRecordType: "PaymentReceipt",
        sourceRecordId: "receipt-001",
      },
    ],
    ...overrides,
  };
}

describe("double-entry journal draft validation", () => {
  it("accepts a balanced, verified integer-IRR journal", () => {
    expect(validateBalancedJournal(validDraft())).toEqual({
      ok: true,
      debitTotalIrr: 125_000,
      creditTotalIrr: 125_000,
      lineCount: 2,
    });
  });

  it("requires a real header and non-blank idempotency/source identity", () => {
    expect(validateBalancedJournal(null)).toEqual({ ok: false, code: "INVALID_HEADER" });
    expect(validateBalancedJournal(validDraft({ idempotencyKey: "  " })))
      .toEqual({ ok: false, code: "INVALID_HEADER" });
    expect(validateBalancedJournal(validDraft({ sourceId: "" })))
      .toEqual({ ok: false, code: "INVALID_HEADER" });
  });

  it("accepts only IRR and explicit verified provenance", () => {
    expect(validateBalancedJournal(validDraft({ currency: "USD" })))
      .toEqual({ ok: false, code: "INVALID_CURRENCY" });
    expect(validateBalancedJournal(validDraft({ financialUnitStatus: "UNVERIFIED" })))
      .toEqual({ ok: false, code: "UNVERIFIED_PROVENANCE" });
  });

  it("requires at least two lines", () => {
    expect(validateBalancedJournal(validDraft({ lines: [] })))
      .toEqual({ ok: false, code: "INSUFFICIENT_LINES" });
    expect(validateBalancedJournal(validDraft({ lines: [validDraft().lines[0]] })))
      .toEqual({ ok: false, code: "INSUFFICIENT_LINES" });
  });

  it("rejects malformed lines and missing account/source references", () => {
    expect(validateBalancedJournal(validDraft({ lines: [null, validDraft().lines[1]] as never })))
      .toEqual({ ok: false, code: "INVALID_LINE" });
    expect(validateBalancedJournal(validDraft({
      lines: [{ ...validDraft().lines[0], accountId: " " }, validDraft().lines[1]],
    }))).toEqual({ ok: false, code: "INVALID_LINE" });
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity])(
    "rejects invalid line amount %s",
    (amountIrr) => {
      const lines = [...validDraft().lines];
      lines[0] = { ...lines[0], amountIrr };
      expect(validateBalancedJournal(validDraft({ lines })))
        .toEqual({ ok: false, code: "INVALID_AMOUNT" });
    },
  );

  it("rejects a signed amount rather than interpreting its sign as the side", () => {
    const lines = [...validDraft().lines];
    lines[0] = { ...lines[0], amountIrr: -125_000 };
    expect(validateBalancedJournal(validDraft({ lines })))
      .toEqual({ ok: false, code: "INVALID_AMOUNT" });
  });

  it("requires at least one debit and one credit", () => {
    const lines = validDraft().lines.map((line) => ({ ...line, side: "DEBIT" as const }));
    expect(validateBalancedJournal(validDraft({ lines })))
      .toEqual({ ok: false, code: "MISSING_SIDE" });
  });

  it("rejects an unbalanced journal", () => {
    const lines = [...validDraft().lines];
    lines[1] = { ...lines[1], amountIrr: 125_001 };
    expect(validateBalancedJournal(validDraft({ lines })))
      .toEqual({ ok: false, code: "UNBALANCED" });
  });

  it("uses exact integer accumulation and rejects a total above the safe IRR range", () => {
    const amount = Number.MAX_SAFE_INTEGER;
    const lines = [
      { ...validDraft().lines[0], amountIrr: amount },
      { ...validDraft().lines[0], amountIrr: 1 },
      { ...validDraft().lines[1], amountIrr: amount },
      { ...validDraft().lines[1], amountIrr: 1 },
    ];
    expect(validateBalancedJournal(validDraft({ lines })))
      .toEqual({ ok: false, code: "TOTAL_OUT_OF_RANGE" });
  });

  it("rejects a reversal pointing to itself or a blank original", () => {
    expect(validateBalancedJournal(validDraft({ reversalOfJournalId: "journal-001" })))
      .toEqual({ ok: false, code: "INVALID_REVERSAL" });
    expect(validateBalancedJournal(validDraft({ reversalOfJournalId: " " })))
      .toEqual({ ok: false, code: "INVALID_REVERSAL" });
  });

  it("does not mutate the supplied draft or its lines", () => {
    const draft = validDraft();
    const before = structuredClone(draft);
    validateBalancedJournal(draft);
    expect(draft).toEqual(before);
  });
});


describe("journal draft canonicalization", () => {
  it("creates deterministic canonical JSON and encodes IRR as a decimal string", () => {
    const result = canonicalizeJournalDraft(validDraft());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const parsed = JSON.parse(result.canonical);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.lines[0].amountIrr).toBe("125000");
    expect(typeof parsed.lines[0].amountIrr).toBe("string");
    expect(parsed).not.toHaveProperty("journalId");
    expect(parsed).not.toHaveProperty("idempotencyKey");
  });

  it("does not fingerprint generated IDs, idempotency keys or display-only memo text", () => {
    const base = validDraft();
    const first = canonicalizeJournalDraft(base);
    const changed = canonicalizeJournalDraft({
      ...base,
      journalId: "journal-retry-002",
      idempotencyKey: "retry-key-002",
      lines: base.lines.map((line) => ({ ...line, memo: "different display memo" })),
    });
    expect(first.ok).toBe(true);
    expect(changed).toEqual(first);
  });

  it("preserves line order because line order is part of the posting fingerprint", () => {
    const base = validDraft();
    const normal = canonicalizeJournalDraft(base);
    const reversed = canonicalizeJournalDraft({ ...base, lines: [...base.lines].reverse() });
    expect(normal.ok).toBe(true);
    expect(reversed.ok).toBe(true);
    if (!normal.ok || !reversed.ok) return;
    expect(reversed.canonical).not.toBe(normal.canonical);
  });

  it("includes the reversal link and normalizes an absent link to null", () => {
    const normal = canonicalizeJournalDraft(validDraft());
    const reversal = canonicalizeJournalDraft(validDraft({ reversalOfJournalId: "journal-original" }));
    expect(normal.ok).toBe(true);
    expect(reversal.ok).toBe(true);
    if (!normal.ok || !reversal.ok) return;
    expect(JSON.parse(normal.canonical).reversalOfJournalId).toBeNull();
    expect(JSON.parse(reversal.canonical).reversalOfJournalId).toBe("journal-original");
    expect(reversal.canonical).not.toBe(normal.canonical);
  });

  it("returns the validator's error without canonicalizing invalid drafts", () => {
    expect(canonicalizeJournalDraft(validDraft({ currency: "USD" })))
      .toEqual({ ok: false, code: "INVALID_CURRENCY" });
  });
});

/**
 * Pure, policy-neutral validation for a proposed double-entry journal.
 *
 * This module performs no persistence, account lookup, posting, wallet credit,
 * provider I/O, or money movement. It is intentionally safe to use in unit
 * tests before a database schema or posting service exists.
 */

export type JournalSide = "DEBIT" | "CREDIT";

export type JournalLineInput = {
  accountId: string;
  side: JournalSide;
  amountIrr: number;
  sourceRecordType: string;
  sourceRecordId: string;
  memo?: string | null;
};

export type JournalDraftInput = {
  journalId: string;
  eventType: string;
  sourceType: string;
  sourceId: string;
  idempotencyKey: string;
  currency: string;
  financialUnitStatus: string;
  lines: readonly JournalLineInput[];
  reversalOfJournalId?: string | null;
};

export type JournalValidationCode =
  | "INVALID_HEADER"
  | "INVALID_CURRENCY"
  | "UNVERIFIED_PROVENANCE"
  | "INVALID_LINES"
  | "INSUFFICIENT_LINES"
  | "INVALID_LINE"
  | "INVALID_AMOUNT"
  | "MISSING_SIDE"
  | "UNBALANCED"
  | "TOTAL_OUT_OF_RANGE"
  | "INVALID_REVERSAL";

export type JournalValidationResult =
  | {
      ok: true;
      debitTotalIrr: number;
      creditTotalIrr: number;
      lineCount: number;
    }
  | {
      ok: false;
      code: JournalValidationCode;
    };

const MAX_SAFE_IRR = BigInt(Number.MAX_SAFE_INTEGER);

function isNonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Validates a proposed journal without writing it.
 *
 * Every line must contain a strictly positive safe-integer IRR amount.
 * Debit and credit are separate sides; signed amounts are never accepted.
 * Totals are accumulated with BigInt to prevent intermediate overflow.
 */
export function validateBalancedJournal(
  input: unknown,
): JournalValidationResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, code: "INVALID_HEADER" };
  }

  const draft = input as Record<string, unknown>;
  if (
    !isNonBlank(draft.journalId) ||
    !isNonBlank(draft.eventType) ||
    !isNonBlank(draft.sourceType) ||
    !isNonBlank(draft.sourceId) ||
    !isNonBlank(draft.idempotencyKey)
  ) {
    return { ok: false, code: "INVALID_HEADER" };
  }

  if (draft.currency !== "IRR") {
    return { ok: false, code: "INVALID_CURRENCY" };
  }

  if (draft.financialUnitStatus !== "VERIFIED_IRR") {
    return { ok: false, code: "UNVERIFIED_PROVENANCE" };
  }

  if (
    draft.reversalOfJournalId !== undefined &&
    draft.reversalOfJournalId !== null &&
    (!isNonBlank(draft.reversalOfJournalId) ||
      draft.reversalOfJournalId === draft.journalId)
  ) {
    return { ok: false, code: "INVALID_REVERSAL" };
  }

  if (!Array.isArray(draft.lines)) {
    return { ok: false, code: "INVALID_LINES" };
  }

  if (draft.lines.length < 2) {
    return { ok: false, code: "INSUFFICIENT_LINES" };
  }

  let debitTotal = BigInt(0);
  let creditTotal = BigInt(0);
  let hasDebit = false;
  let hasCredit = false;

  for (const rawLine of draft.lines) {
    if (typeof rawLine !== "object" || rawLine === null || Array.isArray(rawLine)) {
      return { ok: false, code: "INVALID_LINE" };
    }

    const line = rawLine as Record<string, unknown>;
    if (
      !isNonBlank(line.accountId) ||
      !isNonBlank(line.sourceRecordType) ||
      !isNonBlank(line.sourceRecordId)
    ) {
      return { ok: false, code: "INVALID_LINE" };
    }

    if (
      typeof line.amountIrr !== "number" ||
      !Number.isSafeInteger(line.amountIrr) ||
      line.amountIrr <= 0
    ) {
      return { ok: false, code: "INVALID_AMOUNT" };
    }

    if (line.side === "DEBIT") {
      hasDebit = true;
      debitTotal += BigInt(line.amountIrr);
    } else if (line.side === "CREDIT") {
      hasCredit = true;
      creditTotal += BigInt(line.amountIrr);
    } else {
      return { ok: false, code: "MISSING_SIDE" };
    }

    if (debitTotal > MAX_SAFE_IRR || creditTotal > MAX_SAFE_IRR) {
      return { ok: false, code: "TOTAL_OUT_OF_RANGE" };
    }
  }

  if (!hasDebit || !hasCredit) {
    return { ok: false, code: "MISSING_SIDE" };
  }

  if (debitTotal !== creditTotal) {
    return { ok: false, code: "UNBALANCED" };
  }

  return {
    ok: true,
    debitTotalIrr: Number(debitTotal),
    creditTotalIrr: Number(creditTotal),
    lineCount: draft.lines.length,
  };
}


export type JournalCanonicalizationResult =
  | { ok: true; canonical: string }
  | { ok: false; code: JournalValidationCode };

/**
 * Builds deterministic, versioned bytes for an already-valid journal draft.
 *
 * The journal record ID and idempotency key are deliberately excluded:
 * they identify the persistence attempt, not the underlying accounting fact.
 * Display-only memo text is also excluded. Line order is preserved and every
 * amount is encoded as a base-10 string so JSON never rounds a financial value.
 *
 * This returns canonical JSON, not a cryptographic digest. The orchestration
 * layer may hash these exact bytes with its selected cryptographic primitive.
 */
export function canonicalizeJournalDraft(
  input: unknown,
): JournalCanonicalizationResult {
  const validation = validateBalancedJournal(input);
  if (!validation.ok) {
    return validation;
  }

  const draft = input as JournalDraftInput;
  const canonical = {
    schemaVersion: 1,
    eventType: draft.eventType,
    sourceType: draft.sourceType,
    sourceId: draft.sourceId,
    currency: draft.currency,
    financialUnitStatus: draft.financialUnitStatus,
    reversalOfJournalId: draft.reversalOfJournalId ?? null,
    lines: draft.lines.map((line) => ({
      accountId: line.accountId,
      side: line.side,
      amountIrr: line.amountIrr.toString(10),
      sourceRecordType: line.sourceRecordType,
      sourceRecordId: line.sourceRecordId,
    })),
  };

  return { ok: true, canonical: JSON.stringify(canonical) };
}

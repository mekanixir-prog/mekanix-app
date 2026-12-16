/**
 * Schema-neutral Posting Envelope V2 validation and canonicalization.
 *
 * This module is deliberately pure: no database, clock, random IDs, provider
 * calls, account lookup, policy lookup, hashing, or money movement.
 *
 * Registry checks (whether an event type is enabled, whether it requires a
 * policy, and whether an account code is currently postable) belong to the
 * trusted application layer. This module validates the envelope's structure
 * and accounting invariants without inventing commercial policy.
 */

export type PostingPolicyV2 =
  | null
  | {
      policyId: string;
      policyVersionId: string;
      policyContentDigest: string;
    };

export type PostingLineV2 = {
  lineNumber: number;
  accountCode: string;
  side: "DEBIT" | "CREDIT";
  amountIrr: string;
  sourceRecordType: string;
  sourceRecordId: string;
};

export type CanonicalJsonValue =
  | null
  | boolean
  | number
  | string
  | CanonicalJsonValue[]
  | { [key: string]: CanonicalJsonValue };

export type PostingOutboxEventV2 = {
  eventKey: string;
  eventType: string;
  eventSchemaVersion: number;
  aggregateType: string;
  aggregateId: string;
  payload: CanonicalJsonValue;
};

export type PostingEnvelopeV2 = {
  envelopeVersion: 2;
  canonicalSchemaVersion: 2;
  posting: {
    postingKey: string;
    sourceEventKey: string;
    eventType: string;
    source: {
      type: string;
      id: string;
      versionOrSnapshotId: string;
    };
    currency: "IRR";
    financialUnitStatus: "VERIFIED_IRR";
    policy: PostingPolicyV2;
    reversalOfJournalId: string | null;
  };
  journal: {
    lines: PostingLineV2[];
  };
  outbox: PostingOutboxEventV2[];
};

export type PostingEnvelopeV2ErrorCode =
  | "INVALID_ENVELOPE"
  | "UNSUPPORTED_VERSION"
  | "INVALID_POSTING"
  | "INVALID_POLICY"
  | "INVALID_REVERSAL"
  | "INVALID_LINES"
  | "INVALID_LINE"
  | "INVALID_LINE_ORDER"
  | "INVALID_AMOUNT"
  | "TOTAL_OUT_OF_RANGE"
  | "MISSING_SIDE"
  | "UNBALANCED"
  | "INVALID_OUTBOX"
  | "INVALID_OUTBOX_EVENT"
  | "INVALID_OUTBOX_KEY"
  | "DUPLICATE_OUTBOX_KEY"
  | "INVALID_JSON_PAYLOAD";

export type PostingEnvelopeV2ValidationResult =
  | {
      ok: true;
      debitTotalIrr: string;
      creditTotalIrr: string;
      lineCount: number;
      outboxCount: number;
    }
  | {
      ok: false;
      code: PostingEnvelopeV2ErrorCode;
      path?: string;
    };

export type PostingEnvelopeV2CanonicalizationResult =
  | { ok: true; canonical: string }
  | {
      ok: false;
      code: PostingEnvelopeV2ErrorCode;
      path?: string;
    };

const MAX_SAFE_IRR = BigInt(Number.MAX_SAFE_INTEGER);
const TOKEN = /^[A-Za-z][A-Za-z0-9_.:-]*$/;
const POSITIVE_DECIMAL_INTEGER = /^[1-9][0-9]*$/;

/**
 * Deterministic posting identity derived from the source event identity.
 * The application service verifies the source event against a trusted
 * snapshot before the adapter may persist this identity.
 */
export function derivePostingKeyV2(sourceEventKey: string): string {
  if (!isNonBlank(sourceEventKey)) {
    throw new TypeError("Invalid source event identity");
  }
  return `posting-v2:${encodeURIComponent(sourceEventKey)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isNonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isToken(value: unknown): value is string {
  return isNonBlank(value) && value === value.trim() && TOKEN.test(value);
}

function failure(
  code: PostingEnvelopeV2ErrorCode,
  path?: string,
): PostingEnvelopeV2ValidationResult {
  return path ? { ok: false, code, path } : { ok: false, code };
}

function canonicalJsonValue(
  value: unknown,
  path: string,
  ancestors: Set<object>,
): string | null {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) return null;
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) return null;
    ancestors.add(value);
    const parts: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      // Sparse arrays and undefined values are not valid canonical JSON.
      if (!(index in value)) {
        ancestors.delete(value);
        return null;
      }
      const part = canonicalJsonValue(value[index], `${path}[${index}]`, ancestors);
      if (part === null) {
        ancestors.delete(value);
        return null;
      }
      parts.push(part);
    }
    ancestors.delete(value);
    return `[${parts.join(",")}]`;
  }
  if (!isRecord(value) || ancestors.has(value)) return null;

  ancestors.add(value);
  const keys = Object.keys(value).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const part = canonicalJsonValue(value[key], `${path}.${key}`, ancestors);
    if (part === null) {
      ancestors.delete(value);
      return null;
    }
    parts.push(`${JSON.stringify(key)}:${part}`);
  }
  ancestors.delete(value);
  return `{${parts.join(",")}}`;
}

/**
 * Stable event identity. The array position is the event ordinal; therefore
 * descriptor order is meaningful and is preserved by canonicalization.
 * This is an identity string, not a cryptographic digest.
 */
export function deriveOutboxEventKeyV2(
  postingKey: string,
  eventOrdinal: number,
  eventType: string,
  eventSchemaVersion: number,
): string {
  if (
    !isNonBlank(postingKey) ||
    !Number.isSafeInteger(eventOrdinal) ||
    eventOrdinal < 0 ||
    !isToken(eventType) ||
    !Number.isSafeInteger(eventSchemaVersion) ||
    eventSchemaVersion < 1
  ) {
    throw new TypeError("Invalid outbox event identity input");
  }

  return [
    "outbox-v2",
    encodeURIComponent(postingKey),
    String(eventOrdinal),
    encodeURIComponent(eventType),
    `v${eventSchemaVersion}`,
  ].join(":");
}

export function validatePostingEnvelopeV2(
  input: unknown,
): PostingEnvelopeV2ValidationResult {
  if (!isRecord(input)) return failure("INVALID_ENVELOPE");
  if (input.envelopeVersion !== 2 || input.canonicalSchemaVersion !== 2) {
    return failure("UNSUPPORTED_VERSION");
  }
  if (!isRecord(input.posting) || !isRecord(input.journal)) {
    return failure("INVALID_ENVELOPE");
  }

  const posting = input.posting;
  if (
    !isNonBlank(posting.postingKey) ||
    !isNonBlank(posting.sourceEventKey) ||
    !isToken(posting.eventType) ||
    posting.currency !== "IRR" ||
    posting.financialUnitStatus !== "VERIFIED_IRR" ||
    !isRecord(posting.source) ||
    !isToken(posting.source.type) ||
    !isNonBlank(posting.source.id) ||
    !isNonBlank(posting.source.versionOrSnapshotId)
  ) {
    return failure("INVALID_POSTING", "posting");
  }

  if (posting.policy !== null) {
    if (
      !isRecord(posting.policy) ||
      !isNonBlank(posting.policy.policyId) ||
      !isNonBlank(posting.policy.policyVersionId) ||
      !isNonBlank(posting.policy.policyContentDigest)
    ) {
      return failure("INVALID_POLICY", "posting.policy");
    }
  }

  // This envelope does not carry the new journalId, so self-reference
  // cannot be decided in the pure validator. The posting service must compare
  // reversalOfJournalId with its server-generated journalId before persistence.
  if (
    posting.reversalOfJournalId !== null &&
    !isNonBlank(posting.reversalOfJournalId)
  ) {
    return failure("INVALID_REVERSAL", "posting.reversalOfJournalId");
  }

  if (!Array.isArray(input.journal.lines) || input.journal.lines.length < 2) {
    return failure("INVALID_LINES", "journal.lines");
  }

  let debitTotal = BigInt(0);
  let creditTotal = BigInt(0);
  let hasDebit = false;
  let hasCredit = false;

  for (let index = 0; index < input.journal.lines.length; index += 1) {
    const line = input.journal.lines[index];
    const path = `journal.lines[${index}]`;
    if (!isRecord(line)) return failure("INVALID_LINE", path);

    // V2 chooses one-based, contiguous line numbers. This prevents ambiguous
    // ordering without requiring callers to sort or normalize their lines.
    if (
      !Number.isSafeInteger(line.lineNumber) ||
      line.lineNumber !== index + 1
    ) {
      return failure("INVALID_LINE_ORDER", `${path}.lineNumber`);
    }
    if (
      !isToken(line.accountCode) ||
      !isNonBlank(line.sourceRecordType) ||
      !isNonBlank(line.sourceRecordId)
    ) {
      return failure("INVALID_LINE", path);
    }
    if (
      typeof line.amountIrr !== "string" ||
      !POSITIVE_DECIMAL_INTEGER.test(line.amountIrr)
    ) {
      return failure("INVALID_AMOUNT", `${path}.amountIrr`);
    }

    const amount = BigInt(line.amountIrr);
    if (amount > MAX_SAFE_IRR) {
      return failure("INVALID_AMOUNT", `${path}.amountIrr`);
    }

    if (line.side === "DEBIT") {
      hasDebit = true;
      debitTotal += amount;
    } else if (line.side === "CREDIT") {
      hasCredit = true;
      creditTotal += amount;
    } else {
      return failure("MISSING_SIDE", `${path}.side`);
    }

    if (debitTotal > MAX_SAFE_IRR || creditTotal > MAX_SAFE_IRR) {
      return failure("TOTAL_OUT_OF_RANGE", "journal.lines");
    }
  }

  if (!hasDebit || !hasCredit) return failure("MISSING_SIDE", "journal.lines");
  if (debitTotal !== creditTotal) return failure("UNBALANCED", "journal.lines");

  if (!Array.isArray(input.outbox)) return failure("INVALID_OUTBOX", "outbox");
  const eventKeys = new Set<string>();
  for (let index = 0; index < input.outbox.length; index += 1) {
    const event = input.outbox[index];
    const path = `outbox[${index}]`;
    if (
      !isRecord(event) ||
      !isToken(event.eventType) ||
      !Number.isSafeInteger(event.eventSchemaVersion) ||
      (event.eventSchemaVersion as number) < 1 ||
      !isToken(event.aggregateType) ||
      !isNonBlank(event.aggregateId)
    ) {
      return failure("INVALID_OUTBOX_EVENT", path);
    }

    const expectedKey = deriveOutboxEventKeyV2(
      posting.postingKey as string,
      index,
      event.eventType as string,
      event.eventSchemaVersion as number,
    );
    if (event.eventKey !== expectedKey) {
      return failure("INVALID_OUTBOX_KEY", `${path}.eventKey`);
    }
    if (eventKeys.has(expectedKey)) {
      return failure("DUPLICATE_OUTBOX_KEY", `${path}.eventKey`);
    }
    eventKeys.add(expectedKey);

    if (canonicalJsonValue(event.payload, `${path}.payload`, new Set()) === null) {
      return failure("INVALID_JSON_PAYLOAD", `${path}.payload`);
    }
  }

  return {
    ok: true,
    debitTotalIrr: debitTotal.toString(10),
    creditTotalIrr: creditTotal.toString(10),
    lineCount: input.journal.lines.length,
    outboxCount: input.outbox.length,
  };
}

export function canonicalizePostingEnvelopeV2(
  input: unknown,
): PostingEnvelopeV2CanonicalizationResult {
  const validation = validatePostingEnvelopeV2(input);
  if (!validation.ok) return validation;

  const envelope = input as PostingEnvelopeV2;
  const canonicalOutbox = envelope.outbox.map((event, eventOrdinal) => {
    const payload = canonicalJsonValue(
      event.payload,
      `outbox[${eventOrdinal}].payload`,
      new Set(),
    );
    // The validator has already established that this is canonicalizable.
    if (payload === null) throw new TypeError("Validated payload was not canonicalizable");
    return {
      eventOrdinal,
      eventKey: event.eventKey,
      eventType: event.eventType,
      eventSchemaVersion: event.eventSchemaVersion,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      payload: JSON.parse(payload) as CanonicalJsonValue,
    };
  });

  const canonical = {
    envelopeVersion: 2,
    canonicalSchemaVersion: 2,
    posting: {
      postingKey: envelope.posting.postingKey,
      sourceEventKey: envelope.posting.sourceEventKey,
      eventType: envelope.posting.eventType,
      source: {
        type: envelope.posting.source.type,
        id: envelope.posting.source.id,
        versionOrSnapshotId: envelope.posting.source.versionOrSnapshotId,
      },
      currency: "IRR",
      financialUnitStatus: "VERIFIED_IRR",
      policy: envelope.posting.policy
        ? {
            policyId: envelope.posting.policy.policyId,
            policyVersionId: envelope.posting.policy.policyVersionId,
            policyContentDigest: envelope.posting.policy.policyContentDigest,
          }
        : null,
      reversalOfJournalId: envelope.posting.reversalOfJournalId,
    },
    journal: {
      lines: envelope.journal.lines.map((line) => ({
        lineNumber: line.lineNumber,
        accountCode: line.accountCode,
        side: line.side,
        amountIrr: line.amountIrr,
        sourceRecordType: line.sourceRecordType,
        sourceRecordId: line.sourceRecordId,
      })),
    },
    outbox: canonicalOutbox,
  };

  // The canonical projection is constructed in fixed property order; payload
  // objects are normalized by sorted-key traversal before they enter it.
  return { ok: true, canonical: JSON.stringify(canonical) };
}

/**
 * Posting Envelope V2 application orchestration boundary.
 *
 * This module has no concrete database, account registry, policy store,
 * source repository, provider, wallet, or payment integration. The caller
 * supplies trusted guards and an atomic persistence adapter.
 *
 * Every guard runs before the adapter. Successful guards return versioned
 * proofs so the adapter can recheck those revisions inside its transaction
 * and avoid a time-of-check/time-of-use gap.
 */
import {
  canonicalizePostingEnvelopeV2,
  derivePostingKeyV2,
  type PostingEnvelopeV2,
  type PostingEnvelopeV2ErrorCode,
  type PostingLineV2,
  type PostingOutboxEventV2,
  type PostingPolicyV2,
} from "./posting-envelope-v2";

export type PostingGuardErrorCode =
  | "EVENT_TYPE_NOT_ALLOWED"
  | "POLICY_REQUIRED"
  | "POLICY_NOT_FOUND"
  | "POLICY_VERSION_NOT_FOUND"
  | "POLICY_DIGEST_MISMATCH"
  | "POLICY_NOT_ACTIVE"
  | "SOURCE_NOT_FOUND"
  | "SOURCE_SNAPSHOT_MISMATCH"
  | "SOURCE_EVENT_MISMATCH"
  | "ACCOUNT_NOT_ALLOWED"
  | "OUTBOX_EVENT_NOT_ALLOWED"
  | "REVERSAL_TARGET_NOT_FOUND"
  | "REVERSAL_TARGET_INVALID"
  | "REVERSAL_TARGET_ALREADY_REVERSED"
  | "REVERSAL_SELF_REFERENCE"
  | "INVALID_GUARD_PROOF";

export type PostingGuardKind =
  | "EVENT_TYPE"
  | "POLICY"
  | "SOURCE_SNAPSHOT"
  | "REVERSAL_TARGET"
  | "ACCOUNT"
  | "OUTBOX_EVENT";

/**
 * Opaque version proof from a trusted, read-only registry lookup.
 * subjectKey identifies the exact object checked; revision identifies the
 * immutable/versioned state observed by the guard.
 */
export type PostingGuardProof = {
  kind: PostingGuardKind;
  subjectKey: string;
  revision: string;
};

export type PostingGuardResult =
  | { ok: true; proof: PostingGuardProof }
  | { ok: false; code: PostingGuardErrorCode };

export type PostingEnvelopeV2Guards = {
  validateEventType(input: {
    eventType: string;
    sourceType: string;
  }): Promise<PostingGuardResult>;
  validatePolicy(input: {
    eventType: string;
    policy: PostingPolicyV2;
  }): Promise<PostingGuardResult>;
  verifySourceSnapshot(input: {
    sourceType: string;
    sourceId: string;
    versionOrSnapshotId: string;
    sourceEventKey: string;
  }): Promise<PostingGuardResult>;
  validateAccountCode(input: {
    accountCode: string;
    line: PostingLineV2;
    lineOrdinal: number;
  }): Promise<PostingGuardResult>;
  validateOutboxEvent(input: {
    event: PostingOutboxEventV2;
    eventOrdinal: number;
  }): Promise<PostingGuardResult>;
  validateReversalTarget(input: {
    reversalOfJournalId: string;
    postingKey: string;
  }): Promise<PostingGuardResult>;
};

export type PostingAdapterResult =
  | { status: "POSTED"; journalId: string }
  | { status: "REPLAYED"; journalId: string }
  | { status: "IDEMPOTENCY_CONFLICT" }
  | { status: "INCOMPLETE_EXISTING" }
  | { status: "RETRYABLE_FAILURE" }
  | {
      status: "REJECTED";
      code:
        | "JOURNAL_ID_CONFLICT"
        | "SOURCE_EVENT_CONFLICT"
        | "PERSISTED_INVARIANT_VIOLATION"
        | "UNSUPPORTED_STORAGE_CAPABILITY"
        | "GUARD_PROOF_STALE"
        | "INVALID_POSTING_KEY";
    };

export type PostingEnvelopeV2Adapter = {
  /**
   * Must atomically persist the journal and all outbox events.
   * canonicalIdentity is the exact canonical byte string, not a digest.
   *
   * Before writing, the adapter must recheck all guard proof revisions in the
   * same transaction/batch as the journal + outbox writes. A stale proof maps
   * to GUARD_PROOF_STALE. This closes the gap between registry validation and
   * persistence without forcing registry I/O into the pure domain module.
   *
   * The adapter must implement compare-and-set/idempotency and fail closed
   * for an existing incomplete DRAFT. It must not append to an existing DRAFT.
   */
  post(input: {
    envelope: PostingEnvelopeV2;
    canonicalIdentity: string;
    postingKey: string;
    sourceEventKey: string;
    guardProofs: PostingGuardProof[];
  }): Promise<PostingAdapterResult>;
};

export type PostingEnvelopeV2ServiceResult =
  | {
      ok: true;
      status: "POSTED" | "REPLAYED";
      journalId: string;
    }
  | {
      ok: false;
      code:
        | PostingEnvelopeV2ErrorCode
        | PostingGuardErrorCode
        | "IDEMPOTENCY_CONFLICT"
        | "INCOMPLETE_EXISTING"
        | "STORAGE_RETRYABLE"
        | "JOURNAL_ID_CONFLICT"
        | "SOURCE_EVENT_CONFLICT"
        | "PERSISTED_INVARIANT_VIOLATION"
        | "UNSUPPORTED_STORAGE_CAPABILITY"
        | "GUARD_PROOF_STALE"
        | "INVALID_POSTING_KEY";
      retryable?: true;
    };

function acceptGuardProof(
  result: PostingGuardResult,
  expectedKind: PostingGuardKind,
  expectedSubjectKey: string,
): { ok: true; proof: PostingGuardProof } | { ok: false; code: PostingGuardErrorCode } {
  if (!result.ok) return result;
  if (
    result.proof.kind !== expectedKind ||
    typeof result.proof.subjectKey !== "string" ||
    result.proof.subjectKey !== expectedSubjectKey ||
    result.proof.subjectKey.trim().length === 0 ||
    typeof result.proof.revision !== "string" ||
    result.proof.revision.trim().length === 0
  ) {
    return { ok: false, code: "INVALID_GUARD_PROOF" };
  }
  return { ok: true, proof: result.proof };
}

function mapAdapterResult(
  result: PostingAdapterResult,
): PostingEnvelopeV2ServiceResult {
  switch (result.status) {
    case "POSTED":
    case "REPLAYED":
      return {
        ok: true,
        status: result.status,
        journalId: result.journalId,
      };
    case "IDEMPOTENCY_CONFLICT":
      return { ok: false, code: "IDEMPOTENCY_CONFLICT" };
    case "INCOMPLETE_EXISTING":
      return { ok: false, code: "INCOMPLETE_EXISTING" };
    case "RETRYABLE_FAILURE":
      return { ok: false, code: "STORAGE_RETRYABLE", retryable: true };
    case "REJECTED":
      return { ok: false, code: result.code };
  }
}

/**
 * Validates and authorizes an envelope, then delegates one atomic post.
 * Guard methods are explicit so event-specific policy requirements are
 * resolved by the trusted registry rather than invented here.
 */
export async function postPostingEnvelopeV2(
  input: unknown,
  dependencies: {
    guards: PostingEnvelopeV2Guards;
    adapter: PostingEnvelopeV2Adapter;
  },
): Promise<PostingEnvelopeV2ServiceResult> {
  const canonicalized = canonicalizePostingEnvelopeV2(input);
  if (!canonicalized.ok) {
    return { ok: false, code: canonicalized.code };
  }

  // Detach from caller-owned objects and fix canonical payload representation.
  const envelope = JSON.parse(canonicalized.canonical) as PostingEnvelopeV2;
  const { guards, adapter } = dependencies;
  const posting = envelope.posting;
  if (posting.postingKey !== derivePostingKeyV2(posting.sourceEventKey)) {
    return { ok: false, code: "INVALID_POSTING_KEY" };
  }
  const proofs: PostingGuardProof[] = [];

  const eventResult = await guards.validateEventType({
    eventType: posting.eventType,
    sourceType: posting.source.type,
  });
  const eventProof = acceptGuardProof(
    eventResult,
    "EVENT_TYPE",
    `${posting.eventType}:${posting.source.type}`,
  );
  if (!eventProof.ok) return { ok: false, code: eventProof.code };
  proofs.push(eventProof.proof);

  const policyResult = await guards.validatePolicy({
    eventType: posting.eventType,
    policy: posting.policy,
  });
  const policySubjectKey = posting.policy
    ? `${posting.policy.policyId}:${posting.policy.policyVersionId}:${posting.policy.policyContentDigest}`
    : `${posting.eventType}:policy-neutral`;
  const policyProof = acceptGuardProof(policyResult, "POLICY", policySubjectKey);
  if (!policyProof.ok) return { ok: false, code: policyProof.code };
  proofs.push(policyProof.proof);

  const sourceResult = await guards.verifySourceSnapshot({
    sourceType: posting.source.type,
    sourceId: posting.source.id,
    versionOrSnapshotId: posting.source.versionOrSnapshotId,
    sourceEventKey: posting.sourceEventKey,
  });
  const sourceProof = acceptGuardProof(
    sourceResult,
    "SOURCE_SNAPSHOT",
    `${posting.source.type}:${posting.source.id}:${posting.source.versionOrSnapshotId}:${posting.sourceEventKey}`,
  );
  if (!sourceProof.ok) return { ok: false, code: sourceProof.code };
  proofs.push(sourceProof.proof);

  if (posting.reversalOfJournalId !== null) {
    const reversalResult = await guards.validateReversalTarget({
      reversalOfJournalId: posting.reversalOfJournalId,
      postingKey: posting.postingKey,
    });
    const reversalProof = acceptGuardProof(
      reversalResult,
      "REVERSAL_TARGET",
      posting.reversalOfJournalId,
    );
    if (!reversalProof.ok) return { ok: false, code: reversalProof.code };
    proofs.push(reversalProof.proof);
  }

  for (const [lineOrdinal, line] of envelope.journal.lines.entries()) {
    const accountResult = await guards.validateAccountCode({
      accountCode: line.accountCode,
      line,
      lineOrdinal,
    });
    const accountProof = acceptGuardProof(
      accountResult,
      "ACCOUNT",
      `${line.lineNumber}:${line.accountCode}:${line.sourceRecordType}:${line.sourceRecordId}`,
    );
    if (!accountProof.ok) return { ok: false, code: accountProof.code };
    proofs.push(accountProof.proof);
  }

  for (const [eventOrdinal, event] of envelope.outbox.entries()) {
    const outboxResult = await guards.validateOutboxEvent({
      event,
      eventOrdinal,
    });
    const outboxProof = acceptGuardProof(outboxResult, "OUTBOX_EVENT", event.eventKey);
    if (!outboxProof.ok) return { ok: false, code: outboxProof.code };
    proofs.push(outboxProof.proof);
  }

  const adapterResult = await adapter.post({
    envelope,
    canonicalIdentity: canonicalized.canonical,
    postingKey: posting.postingKey,
    sourceEventKey: posting.sourceEventKey,
    guardProofs: proofs,
  });

  return mapAdapterResult(adapterResult);
}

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
  | "REVERSAL_SELF_REFERENCE";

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
        | "GUARD_PROOF_STALE";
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
        | "GUARD_PROOF_STALE";
      retryable?: true;
    };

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
  const proofs: PostingGuardProof[] = [];

  const eventResult = await guards.validateEventType({
    eventType: posting.eventType,
    sourceType: posting.source.type,
  });
  if (!eventResult.ok) return { ok: false, code: eventResult.code };
  proofs.push(eventResult.proof);

  const policyResult = await guards.validatePolicy({
    eventType: posting.eventType,
    policy: posting.policy,
  });
  if (!policyResult.ok) return { ok: false, code: policyResult.code };
  proofs.push(policyResult.proof);

  const sourceResult = await guards.verifySourceSnapshot({
    sourceType: posting.source.type,
    sourceId: posting.source.id,
    versionOrSnapshotId: posting.source.versionOrSnapshotId,
    sourceEventKey: posting.sourceEventKey,
  });
  if (!sourceResult.ok) return { ok: false, code: sourceResult.code };
  proofs.push(sourceResult.proof);

  if (posting.reversalOfJournalId !== null) {
    const reversalResult = await guards.validateReversalTarget({
      reversalOfJournalId: posting.reversalOfJournalId,
      postingKey: posting.postingKey,
    });
    if (!reversalResult.ok) return { ok: false, code: reversalResult.code };
    proofs.push(reversalResult.proof);
  }

  for (const [lineOrdinal, line] of envelope.journal.lines.entries()) {
    const accountResult = await guards.validateAccountCode({
      accountCode: line.accountCode,
      line,
      lineOrdinal,
    });
    if (!accountResult.ok) return { ok: false, code: accountResult.code };
    proofs.push(accountResult.proof);
  }

  for (const [eventOrdinal, event] of envelope.outbox.entries()) {
    const outboxResult = await guards.validateOutboxEvent({
      event,
      eventOrdinal,
    });
    if (!outboxResult.ok) return { ok: false, code: outboxResult.code };
    proofs.push(outboxResult.proof);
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

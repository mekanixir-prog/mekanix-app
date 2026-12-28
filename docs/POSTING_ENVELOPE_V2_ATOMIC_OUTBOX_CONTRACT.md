# MEKANIX — Posting Envelope V2 and Atomic Outbox Contract

**Status:** Pure V2 validator/canonicalizer, orchestration boundary, additive production ledger schema and production Prisma/D1 persistence adapters are implemented on PR #303. PostgreSQL adapter integration coverage is included. D1 production-adapter parity, trusted registries, business event builders and route integration remain pending. No financial business route is enabled by this PR. This status authorizes no production migration, merge, deployment, provider activation, payout, refund or money movement.  
**Parent contract:** `LEDGER_JOURNAL_POSTING_ENGINE_CONTRACT.md`.  
**Related blueprint:** `FINANCIAL_LEDGER_SCHEMA_PORTABILITY_BLUEPRINT.md`.  
**Scope:** Canonical financial posting envelope, deterministic identity, immutable outbox descriptors and cross-provider atomicity semantics for Wrangler local D1 and PostgreSQL.

## 1. Why V2 is required

The current `canonicalizeJournalDraft` V1 is intentionally a draft-level representation. It does not contain the approved policy version or outbox event descriptors, and its line identity is still based on the current draft type's `accountId`. It must not be used as the persisted idempotency fingerprint for a complete financial posting.

V2 defines one immutable envelope whose canonical bytes represent **all accounting-significant and publication-significant facts**. The journal and every outbox event derived from that posting are committed as one persistence unit. The outbox is a delivery mechanism, not evidence that a provider, bank or beneficiary moved money.

## 2. Terms and identities

Keep these identities separate; never reuse one as another:

| Identity | Purpose | Stability |
|---|---|---|
| `sourceEventKey` | Identifies the trusted business event that requires accounting | Stable across retries |
| `postingKey` | Unique idempotency namespace/key for one logical posting operation | Stable across retries |
| `envelopeVersion` | Version of the envelope contract | Explicit integer/version string |
| `canonicalSchemaVersion` | Version of canonical serialization rules | Explicit; breaking canonical changes increment it |
| `postingFingerprint` | Cryptographic digest of canonical V2 bytes | Stable for the same complete envelope |
| `journalId` | Server-generated persisted journal identity | Chosen once; returned on replay |
| `outboxEventKey` | Stable identity of one event emitted by this posting | Stable across redelivery |
| `postingAttemptToken` | Random server-generated token for one database write attempt | Changes per attempt; excluded from canonical bytes |
| `deliveryAttemptId` | Operational identity for one dispatcher attempt | Changes per delivery attempt |

The `postingKey` must equal the deterministic closed-namespace derivation `posting-v2:${encodeURIComponent(sourceEventKey)}`. The orchestration service rejects a client-selected value that does not match. The source guard must then bind `sourceEventKey` to a trusted immutable source snapshot before the adapter is invoked. A client-supplied idempotency value may be retained as correlation metadata, but is not the accounting identity.

## 3. V2 envelope shape

The following is a logical TypeScript-like contract, not an application implementation or finalized Prisma model:

```ts
type PostingEnvelopeV2 = {
  envelopeVersion: 2;
  canonicalSchemaVersion: 2;

  posting: {
    postingKey: string;
    sourceEventKey: string;
    eventType: ClosedServerOwnedEventType;
    source: {
      type: ClosedSourceRecordType;
      id: string;
      versionOrSnapshotId: string;
    };
    currency: "IRR";
    financialUnitStatus: "VERIFIED_IRR";
    policy: null | {
      policyId: string;
      policyVersionId: string;
      policyContentDigest: string;
    };
    reversalOfJournalId: null | string;
  };

  journal: {
    lines: Array<{
      lineNumber: number;
      accountCode: string;
      side: "DEBIT" | "CREDIT";
      amountIrr: string; // canonical base-10 positive integer
      sourceRecordType: string;
      sourceRecordId: string;
    }>;
  };

  outbox: Array<{
    eventKey: string;
    eventType: ClosedServerOwnedOutboxEventType;
    eventSchemaVersion: number;
    aggregateType: string;
    aggregateId: string;
    payload: CanonicalJsonValue;
  }>;
};
```

### Required field semantics

- `accountCode` is a stable server-owned chart-of-accounts identity. The caller cannot supply arbitrary accounts or post directly to a client-selected account.
- `policyVersionId` is required whenever any line or allocation depends on a commercial/accounting policy. `policyContentDigest` binds the immutable version's exact approved content. If no policy is involved, `policy` is explicitly `null`; do not invent a default version.
- `source.versionOrSnapshotId` identifies the immutable source fact used to calculate the posting. Mutable live Invoice/Job rows alone are insufficient.
- Financial amounts are positive decimal strings in canonical JSON. Parsing and arithmetic use exact integers/BigInt; enforce the repository's existing safe-integer business bound at the approved boundary. Other JSON numeric payload values must be safe integers only; reject fractional and unsafe JavaScript numbers to avoid precision ambiguity.
- Line order and line numbers are explicit and preserved. Duplicate line numbers, gaps, non-positive amounts, unknown sides, unresolved accounts and unbalanced totals are rejected before persistence.
- Outbox payloads contain validated references and event facts, not executable instructions, credentials, provider secrets or client-supplied financial directions.
- Every event has an explicit schema version. A payload shape change is not silently compatible under the same event schema version.

## 4. Canonicalization and fingerprint

Canonicalization is pure and deterministic. It performs no database, clock, random, network, environment or provider reads.

### 4.1 Canonical byte rules

1. Validate the complete envelope before canonicalization.
2. Emit a fixed property order defined by this contract, or use a reviewed canonical-JSON algorithm with equivalent deterministic output.
3. Encode IRR amounts as base-10 strings without leading plus signs, separators, exponent notation or unnecessary leading zeroes.
4. Preserve journal line order; do not sort lines.
5. Preserve outbox event order using an explicit stable `eventOrdinal` in the canonical projection, or define a deterministic ordering by a closed event descriptor rule. Never rely on incidental object/map iteration.
6. Canonicalize nested JSON object keys deterministically; preserve array order.
7. Include every accounting-significant field: source event identity/version, event type, currency/provenance, policy ID/version/digest, reversal link, ordered account codes/sides/amounts/source references.
8. Include every publication-significant field: outbox event key, type, schema version, aggregate identity and canonical payload.
9. Exclude operational/transient fields: `journalId`, `postingAttemptToken`, timestamps, random IDs, `deliveryAttemptId`, retry count, last error, display-only memo and transport metadata.
10. Hash the exact canonical UTF-8 bytes with the selected cryptographic digest in the application layer. The algorithm identifier is part of the stored fingerprint metadata.

### 4.2 What must change the fingerprint

The parity suite must prove that changing any one of these changes canonical bytes and fingerprint:
- source event key, source type/ID/version or event type;
- currency or financial-unit provenance;
- policy ID, policy version or policy content digest;
- reversal target;
- any line's line number/order, account code, side, amount or source reference;
- outbox event key, type, schema version, aggregate identity or payload.

Changing excluded operational fields must not change the fingerprint.

### 4.3 Replay decision

On a unique `postingKey` conflict, load the existing immutable posting metadata and compare:
- canonical schema version;
- digest algorithm;
- exact fingerprint;
- final journal state;
- committed outbox event-key set and expected event count.

Return `REPLAYED` only if the existing journal is POSTED and the exact persisted journal ID, ordered line contents (account, side, amount, source reference) and ordered outbox contents (event key, type, schema version, aggregate identity and canonical payload bytes) match the same envelope. Counts and debit/credit totals alone are insufficient. A same-key/different-fingerprint request is `IDEMPOTENCY_CONFLICT`. A DRAFT, missing/extra/changed line, missing/extra/changed outbox event or non-POSTED state is `INCOMPLETE_EXISTING` / integrity failure. Never append lines or outbox rows to a pre-existing incomplete posting during a retry.

## 5. Outbox event identity and payload contract

Each outbox descriptor is created by a trusted application service from the same immutable domain facts as the journal. It is not accepted as a free-form client instruction.

### Event key

Use a deterministic, namespaced key derived from:
- the stable `postingKey`;
- the stable event ordinal or closed event-purpose identifier;
- event type and event schema version.

The derivation rule is versioned and tested. It must not include retry tokens, timestamps or delivery attempt IDs. Enforce a database unique constraint on `eventKey`.

### Minimum persisted event fields

| Field | Rule |
|---|---|
| `eventKey` | Required unique deterministic identity |
| `journalId` | Required FK/reference to the committed journal |
| `eventType` | Closed server-owned enum |
| `eventSchemaVersion` | Explicit positive version |
| `aggregateType`, `aggregateId` | Stable source aggregate identity |
| `payloadCanonical` | Canonical immutable payload bytes or equivalent canonical JSON |
| `payloadDigest` | Digest of exact payload bytes |
| `state` | Pending/leased/delivered/dead-letter or equivalent closed state machine |
| `attemptCount`, `nextAttemptAt` | Operational retry metadata |
| `leaseToken`, `leaseUntil` | Required only if the selected dispatcher uses leases |
| `createdAt`, `deliveredAt` | Operational timestamps; never part of posting fingerprint |

The outbox row is immutable with respect to event identity, type, schema, aggregate and payload. Delivery state and operational retry metadata may change through a guarded dispatcher transition. A payload correction is a new event with a new identity, not an in-place rewrite.

## 6. Atomic persistence contract

### 6.1 PostgreSQL

One database transaction must:
1. claim the unique `postingKey` with the envelope version, canonical schema version and fingerprint;
2. resolve a conflict by reading and comparing the existing immutable posting;
3. insert the journal header in DRAFT state;
4. insert all ordered journal lines;
5. insert all outbox events with unique event keys and canonical payload digests;
6. verify line count, debit/credit totals, event count and expected event keys;
7. conditionally transition the journal to POSTED, requiring the expected DRAFT state, fingerprint, line count and outbox count;
8. commit.

Before persistence, the adapter must compare `reversalOfJournalId` with the journal ID generated for this attempt and reject a self-reference. On replay, the adapter compares the exact persisted ordered line and outbox content with the canonical envelope, not merely counts or totals. Any thrown error or failed invariant aborts the transaction. No outbox event is externally published from inside the transaction. A concurrent same-key/same-fingerprint request returns the committed journal as REPLAYED after the winner commits; a different fingerprint conflicts.

### 6.2 Cloudflare D1

Use one D1 `batch()` against one bound database for header, lines, outbox rows and the final POSTED transition. Every write is guarded by the exact server-generated `postingAttemptToken`, expected journal identity, fingerprint and DRAFT state as applicable.

- Do not use a read-then-write preflight as the idempotency lock.
- Do not use `--remote` in tests.
- Validate every returned `meta.changes` count.
- A retry that collides on `postingKey` must not append lines or outbox rows to the existing DRAFT.
- After the batch, read back and verify the POSTED header, exact ordered line contents and exact ordered outbox event keys/types/schema/aggregate/payload contents before reporting success. On replay, perform the same exact-content comparison before returning REPLAYED.
- A conditional no-op is not a successful post. If the D1 batch semantics permit a non-POSTED DRAFT to remain after a zero-change conditional, return an integrity failure and route it to explicit reconciliation; never publish its events.
- Prove rollback at each header/line/outbox/final-state boundary against the actual Wrangler/workerd local D1 binding. Node SQLite emulation is supplemental only.

The application adapter must not claim stronger atomicity than the exact SQL and Wrangler tests demonstrate. In particular, a successful batch API response alone is not enough: persisted state and row counts must be verified.

### 6.3 Shared adapter result semantics

Both adapters return the same domain outcomes: `POSTED`, `REPLAYED`, `IDEMPOTENCY_CONFLICT`, `INCOMPLETE_EXISTING`, `PERSISTENCE_REJECTED`, `TRANSIENT_FAILURE` or `INVARIANT_VIOLATION`.

The database adapters may use different mechanics. Do not force D1 and PostgreSQL through a fake common transaction abstraction.

## 7. Outbox dispatcher and consumer semantics

1. The dispatcher reads only committed pending events.
2. Claim/lease is a short database operation; do not hold a database transaction open during network delivery.
3. Delivery is at-least-once. A crash after delivery but before marking delivered may cause redelivery.
4. Every consumer deduplicates by `eventKey` using its own durable inbox/processed-event identity.
5. A consumer's business side effect and inbox/dedup record must be atomic in that consumer's persistence boundary.
6. Retry uses bounded backoff and observable terminal/dead-letter state; no infinite silent retry.
7. A dead-letter event triggers operational reconciliation. It does not rewrite or unpost the journal.
8. The event payload references the source journal and immutable business record. Consumers read trusted source records as needed and validate schema version.
9. Delivery success means only that the consumer acknowledged the event. It is not proof of provider settlement, bank transfer, mechanic payout, refund or customer receipt.

## 8. Required V2 test matrix

### Pure canonicalization tests
- deterministic bytes for identical envelopes independent of object key insertion order;
- every accounting-significant field changes bytes/fingerprint;
- every publication-significant field changes bytes/fingerprint;
- transient fields do not change bytes/fingerprint;
- amount normalization and rejection of exponent/fraction/negative/zero/unsafe values; safe-integer-only numeric payloads;
- stable event ordering and event-key derivation;
- unknown envelope/event schema versions fail closed;
- policy null vs approved immutable policy version are distinct.

### PostgreSQL adapter tests
- journal + N outbox rows commit together;
- injected failure after header, each line, each outbox row and final POSTED transition rolls back all rows;
- duplicate same envelope returns one POSTED and subsequent REPLAYED;
- same posting key with changed policy, line or outbox payload conflicts;
- incomplete pre-existing DRAFT never receives appended lines/outbox rows;
- concurrent duplicates and conflicting payloads have deterministic outcomes;
- exact persisted line identities/accounts/sides/amounts/source references and outbox event keys/types/schema/aggregate/payload bytes are verified on replay; self-reversal against the adapter-generated journal ID is rejected;
- dispatcher lease expiry and duplicate delivery are safe;
- consumer inbox prevents duplicate business side effects.

### Wrangler local D1 tests
Repeat the same semantic matrix using actual Wrangler/workerd D1 binding and batch API, including:
- rollback after every header/line/outbox/final-state boundary;
- concurrent duplicate and conflicting requests;
- exact ordered line contents and outbox event-key/type/schema/aggregate/payload read-back on replay; self-reversal against the adapter-generated journal ID is rejected;
- fail-closed incomplete-DRAFT retry;
- no event is dispatchable unless its journal is POSTED.

### Parity gate
Run the same input vectors and expected domain outcomes against both adapters. Record exact commit SHA, adapter versions, Wrangler version and database runtime. Local/CI evidence must not be described as remote or production evidence.

## 9. Current implementation boundary

Implemented and tested in this repository:
- pure V2 validator and canonicalizer;
- safe-integer-only JSON numeric payload validation and exact decimal-string IRR amounts;
- deterministic source-event-derived posting-key validation;
- dependency-injected orchestration with trusted guard proofs;
- test-only PostgreSQL adapter that checks generated journal identity and exact persisted replay contents;
- test-only Wrangler local-D1 adapter with exact line/outbox replay checks and self-reversal rejection.

Not implemented:
- production chart/account/source/policy registries;
- production Prisma/D1 or PostgreSQL writer;
- application receipt, advance, settlement, refund or payout service/API;
- production provider integration, historical reconciliation or money movement.

The isolated test adapters prove only their test-owned schemas and do not establish production readiness.

## 10. Rollout order and hard gates

1. Approve this design contract and the canonicalization algorithm.
2. Implement pure V2 types, validator, canonicalizer and event-key derivation with unit/property tests only.
3. Implement test-owned PostgreSQL and Wrangler local D1 adapter harnesses for journal-plus-outbox atomicity.
4. Prove adapter parity and dispatcher/consumer idempotency using test-owned tables.
5. Reconcile all commercial policy blockers and approve immutable policy-version governance.
6. Separately propose application Prisma models and paired D1/PostgreSQL migrations for review.
7. Only after explicit authorization, implement application integration, historical mapping and operational controls.

No item in steps 1–4 authorizes application schema changes, production writers, provider calls, migrations, deployment, payout, refund or money movement.

## 11. Explicit unresolved decisions

This document does not invent or decide:
- commission, tax, platform/mechanic/partner shares or beneficiary allocation;
- discount basis, cancellation fees or refund timing;
- excess-credit refund versus carry-forward policy;
- withdrawal eligibility, release timing or payout rules;
- provider choice, credentials, settlement guarantees or callback policy;
- event retention period, dead-letter retention or operational SLOs.

Those require separate owner-approved policy and operational decisions. Until then, the envelope may represent a policy reference but must not fabricate a policy or allocate funds.


## 12. Production persistence implementation update — 2026-12-28

PR #303 adds LedgerAccount, LedgerJournal, LedgerJournalLine, LedgerOutboxEvent and FinancialPostingGuardRevision to the Prisma schema, with separate SQLite/D1 and PostgreSQL migrations. Database constraints enforce integer IRR bounds, unique posting/source identities, restricted foreign keys, balanced totals at journal finalization, immutable posted journal/line evidence, and immutable outbox event identity while allowing delivery-state updates.

src/lib/finance/posting-envelope-v2-persistence.ts now contains separate Prisma/PostgreSQL and D1 batch adapters. Both persist the journal and outbox atomically, compare exact canonical replay contents, reject same-key content changes, check active chart accounts, and revalidate versioned guard revisions within the persistence boundary. The Prisma adapter requires PostgreSQL row locks; unsupported Prisma SQLite runtime returns UNSUPPORTED_STORAGE_CAPABILITY rather than claiming equivalent locking.

This is a persistence layer, not a complete ledger product. No accounts are seeded, no commercial allocation policy is invented, and no payment/advance/settlement route invokes it. Guard revision rows are not yet provisioned by trusted event/policy/source/account registries. The isolated Wrangler local-D1 harness now exercises the production D1 adapter: POSTED/replay, same-key conflict, stale guard rejection and rollback after an outbox insert failure. This passed on PR #303's exact head. Concurrent D1 guard/account mutation and additional failure-injection permutations remain open. No production migration or money movement is authorized.
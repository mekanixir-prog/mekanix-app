# Posting Envelope V2 — Application Orchestration Boundary

## Status

Contract implementation only. This document and `src/lib/finance/posting-envelope-v2-service.ts` define an application boundary; they do not connect a production database, payment provider, wallet, prepayment route, settlement route, or money movement.

## Responsibility split

| Layer | Responsibility | Must not do |
|---|---|---|
| Envelope validator/canonicalizer | Structural V2 validation, exact IRR amount checks, balance, immutable source/policy references, canonical bytes | Resolve business policy, read a database, move money |
| Trusted guards | Read-only checks against configured event, policy, source snapshot, account, outbox-event and reversal registries | Create journals/outbox rows, mutate balances, call providers |
| Posting adapter | One atomic journal + outbox commit, durable idempotency and persisted-row assertions | Infer policy or account mappings, call payment providers |
| Caller/API route | Build an envelope from trusted server-side records and handle the typed result | Treat client-supplied amounts or status as proof of payment |

## Orchestration order

`postPostingEnvelopeV2` performs the following sequence:

1. Validate and canonicalize the untrusted input. Invalid input stops here.
2. Check that `postingKey` equals the closed deterministic derivation `posting-v2:${encodeURIComponent(sourceEventKey)}`. The source event key is still untrusted at this point; the source guard below must bind it to the trusted immutable source snapshot before any adapter call.
3. Check that the posting event type and source type are enabled.
4. Ask the trusted policy registry whether this event requires a policy and, if supplied, whether its exact policy version and content digest are valid and active. A null policy is not automatically rejected: the registry decides whether the event is policy-neutral.
5. Verify that the source snapshot exists, that its immutable version matches, and that `sourceEventKey` is bound to that source snapshot.
6. If this is a reversal, the trusted guard verifies the referenced journal is an eligible target and has not already been reversed. The adapter must additionally compare the reversal target with the journal ID it generated for this attempt and reject a self-reference before persistence.
7. Validate every journal account code against the active chart/account registry.
8. Validate every outbox event type and schema version against the publication registry.
9. Each successful guard returns an opaque proof containing the checked subject and registry/source revision.
10. Only after every guard passes, invoke the adapter once with the canonical envelope, exact canonical identity string, posting key, source event key and all guard proofs.

Each proof is bound to the exact requested subject, not merely to a guard category: event type + source type; policy ID + version + content digest (or the explicit policy-neutral event key); source type + ID + snapshot version + source event key; reversal journal ID; journal line identity + account + source reference; or the derived outbox event key. The service rejects a proof whose subject key differs from the request before the adapter is called. The adapter must still revalidate the proof revision inside the write transaction/batch.

The guard calls are deliberately ordered and sequential. This keeps failures deterministic and makes it easy to prove that no persistence call occurs after an earlier guard rejection. Guards should be read-only. The service does not swallow thrown guard/adapter exceptions; infrastructure failures must remain visible to the caller rather than being misreported as accounting decisions.

## Adapter contract

The adapter owns the database transaction and must persist the journal and all corresponding outbox events atomically. Because registry state can change between a guard lookup and the database commit, the adapter must revalidate every supplied guard-proof revision inside the same transaction/batch before writing. A stale event, policy, source, account, outbox or reversal proof returns `GUARD_PROOF_STALE`; the adapter must not silently proceed with an old authorization. Its implementation must:

- create a new header in `DRAFT` using a server-generated per-attempt token;
- insert ordered lines only while that exact attempt token owns the new `DRAFT`;
- verify persisted line count and exact debit/credit totals;
- conditionally transition that same header to `POSTED`;
- insert all outbox events in `PENDING` state in the same transaction/batch;
- on replay, compare the exact persisted journal ID, ordered line identities/accounts/sides/IRR amounts/source references and ordered outbox event keys/types/schema/aggregate/payload bytes with the canonical envelope; counts and totals alone are insufficient;
- reject a reversal whose target equals the adapter-generated journal ID before any journal or outbox write;
- commit only if every write and invariant check succeeds.

The adapter must not append to an existing `DRAFT`. A retry against an incomplete existing record returns `INCOMPLETE_EXISTING` and fails closed.

### Idempotency outcomes

| Adapter outcome | Service result | Meaning |
|---|---|---|
| `POSTED` | `POSTED` | New journal and outbox committed atomically |
| `REPLAYED` | `REPLAYED` | Existing `POSTED` record has the exact same canonical identity |
| `IDEMPOTENCY_CONFLICT` | `IDEMPOTENCY_CONFLICT` | Same posting key, different canonical content |
| `INCOMPLETE_EXISTING` | `INCOMPLETE_EXISTING` | Existing record is not a complete posted journal |
| `RETRYABLE_FAILURE` | `STORAGE_RETRYABLE` | Adapter explicitly classifies the failure as retryable |
| `REJECTED` | Preserved rejection code | Persistence invariant, stale guard proof or capability rejected the operation |

The canonical identity is the exact canonical V2 string, not a cryptographic digest. An adapter may store that exact string or use a separately reviewed cryptographic digest implementation; it must not substitute a lossy numeric representation.

## Policy and accounting safeguards

- No commission, tax, platform share, technician share, escrow rule, or refund rule is inferred here.
- The policy registry decides which event types require a policy. If required, it must resolve the exact immutable policy ID, version ID and content digest.
- The account registry decides which account codes are valid and postable for the event. The service does not guess account mappings.
- Source identity must come from a trusted immutable server-side snapshot, not from client-submitted fields.
- Verified IRR provenance is required by the V2 envelope validator. It is not proof that cash was received; a payment receipt/provider verification is a separate upstream responsibility.
- Prepayment remains an advance against the same invoice and must not be converted into a second revenue event by this orchestration layer.

## Current implementation boundary

Implemented:
- dependency-injected orchestration function;
- explicit guard interfaces, typed failure codes and versioned guard proofs;
- canonicalization before registry checks, with JSON numeric payload values restricted to safe integers (financial amounts remain decimal strings);
- deterministic source-event-derived posting-key validation before guard orchestration;
- guard-before-adapter sequencing;
- stable adapter outcome mapping;
- unit tests for ordering, early rejection, policy-neutral events, source-derived posting identity, reversal validation, idempotency outcomes and exact IRR string preservation.

Test-only adapter conformance evidence:
- the isolated PostgreSQL integration test invokes the orchestration service with a test-only adapter;
- PostgreSQL and Wrangler local-D1 replay probes compare exact persisted journal lines and outbox payload contents, and reject adapter-generated self-reversal;
- that adapter re-reads every supplied guard proof revision with row locks inside the same transaction, before the journal header, lines or outbox are written;
- a fresh revision commits the isolated journal + outbox fixture, while a revision changed after guard approval returns `GUARD_PROOF_STALE` and leaves all three fixture tables empty;
- a coordinated concurrent-update probe holds the proof-row `FOR SHARE` locks after revalidation, attempts a revision update from a second transaction with a bounded PostgreSQL `lock_timeout`, and verifies that the updater is blocked until the journal + outbox transaction finishes. The committed fixture retains the revision that was checked.

This verifies the adapter contract against an isolated test schema only. It is not a production adapter, live registry, deployed writer or production data verification.

Not implemented:
- concrete policy/event/account/source registries;
- production Prisma/D1 adapter;
- production journal/outbox schema or migrations;
- payment receipt verification or invoice/prepayment envelope builders;
- API route integration, provider integration, reconciliation, refunds or wallet allocation.

Therefore this contract is not permission to enable financial posting in production. A later adapter and route integration must be reviewed and tested separately.


## Production adapter update — 2026-12-28

src/lib/finance/posting-envelope-v2-persistence.ts implements:
- PostgreSQL Prisma interactive-transaction persistence with FOR SHARE revalidation of guard revisions and active account rows;
- D1 batch persistence with guard/account predicates included in the atomic write batch;
- exact persisted line/outbox replay comparison, idempotency conflict detection, immutable posted evidence and fail-closed incomplete records.

PostgreSQL integration tests exercise the production Prisma adapter. The isolated Wrangler local-D1 harness also exercises the production D1 adapter, including replay, conflict, stale guard and outbox-failure rollback; it passed on PR #303's exact head. The adapter can only post when the trusted guard revisions and active accounts already exist. The production registries and their admin approval lifecycle are still absent; therefore no business route is connected and no operational journal posting is enabled.
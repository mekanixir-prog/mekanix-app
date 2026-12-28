# MEKANIX — Ledger Journal Posting Engine Contract

**Status:** Domain contract plus initial production schema and persistence adapters implemented in PR #303. Trusted registries, business event builders, route integration, D1 production-adapter parity and financial workflow activation remain incomplete. No money movement is authorized.  
**Related documents:** `INVOICE_SETTLEMENT_CANCELLATION_REFUND_CONTRACT.md`, `FINANCIAL_LEDGER_SCHEMA_PORTABILITY_BLUEPRINT.md`.  
**Scope:** Domain posting contract and provider-specific persistence behavior for SQLite/Cloudflare D1 and PostgreSQL.

## 1. Non-negotiable boundaries

1. The journal engine records accounting facts. It does not decide commercial policy.
2. Every amount is a positive integer IRR amount with verified provenance. No floating-point arithmetic.
3. Gross invoice settlement is recorded first; subsequent allocation is represented as separate, traceable accounting events under an owner-approved policy version.
4. An inspection/travel prepayment is an advance against the same invoice, not a second revenue event. It is consumed only through an explicit application record.
5. Excess prepayment remains a customer liability/credit until an owner-approved disposition exists.
6. Existing technician Wallet, WalletTransaction and WalletLedger remain a technician wallet subledger. They are not the platform general ledger.
7. No posted journal, receipt, application, settlement or refund evidence is edited or cascade-deleted. Corrections use linked compensating records.
8. No provider call, refund, payout, transfer, production deployment or migration is part of the journal engine contract.

## 2. Layer boundaries

### 2.1 Pure domain layer

Responsibilities:
- Validate the untrusted draft with `validateBalancedJournal`.
- Canonicalize the validated event for fingerprinting.
- Calculate debit and credit totals with BigInt.
- Enforce the application safe-integer business bound.
- Produce a deterministic posting plan and typed domain errors.

Forbidden:
- Prisma imports, D1 bindings, SQL, network/provider calls, environment reads, clock reads, random ID generation or wallet writes.
- Reading commission/tax/beneficiary percentages from request payloads.
- Converting an unverified payment attempt into a receipt.

### 2.2 Application orchestration layer

Responsibilities:
- Load trusted source facts and the approved policy version.
- Build a complete immutable journal draft.
- Derive the server-owned idempotency identity.
- Select the persistence adapter based on the configured database runtime.
- Call the adapter exactly once for the posting attempt.
- Translate adapter outcomes into stable API/domain outcomes.
- Publish no event directly; the adapter persists outbox rows in the same commit.

Forbidden:
- Returning success before the adapter confirms a committed POSTED journal.
- Calling the provider while holding a database transaction.
- Recalculating or editing a journal after persistence begins.
- Trusting client-supplied account IDs, sides, totals, policy versions or beneficiary shares.

### 2.3 Persistence adapters

Two separate adapters implement the same semantic contract:
- `D1JournalAdapter`: Cloudflare D1 `batch()` against one bound database.
- `PostgresJournalAdapter`: Prisma interactive transaction against PostgreSQL.

Do not hide their different transaction APIs behind a fake generic transaction abstraction. Share domain types and parity tests, not transaction implementation.

## 3. Posting input contract

A candidate application-level input:

| Field | Rule |
|---|---|
| `journalId` | Server-generated stable ID; nonblank |
| `eventType` | Closed server-owned enum, not arbitrary client text |
| `sourceType` | Closed source-record enum |
| `sourceId` | Immutable source record identity |
| `idempotencyKey` | Server-derived operation identity, unique within its namespace |
| `currency` | Exactly `IRR` |
| `financialUnitStatus` | Exactly `VERIFIED_IRR` |
| `policyVersionId` | Required for policy-driven allocation; immutable approved version |
| `reversalOfJournalId` | Optional link to a prior posted journal; never self-reference |
| `lines[]` | Ordered positive integer debit/credit lines |
| `outboxEvents[]` | Server-defined event descriptors committed with the journal |

Each line contains:
- `lineNumber`: contiguous zero-based or one-based sequence, chosen once in the implementation contract;
- `accountCode`: resolved from the server-owned chart of accounts;
- `side`: exactly `DEBIT` or `CREDIT`;
- `amountIrr`: positive safe integer;
- `sourceRecordType` and `sourceRecordId`: traceable origin;
- optional non-authoritative memo.

The API should accept domain intent, not arbitrary journal lines. Only trusted application services may construct posting lines.

## 4. Canonical fingerprint and idempotency

The canonical fingerprint must include:
- fingerprint schema version;
- event type and source identity;
- currency and financial-unit status;
- policy version, when applicable;
- reversal link, when applicable;
- every line in its persisted order, including account code, side, amount and source identity;
- outbox event type and stable event identity.

Rules:
1. Serialize BigInt amounts as base-10 decimal strings.
2. Do not include timestamps, random values, display text, object-property iteration order or other volatile fields.
3. Preserve line order; do not sort away meaningful line ordering.
4. Hash the canonical bytes with a cryptographic digest in the application layer.
5. A repeated key with the same fingerprint is an idempotent replay and returns the original journal identity.
6. A repeated key with a different fingerprint is an `IDEMPOTENCY_CONFLICT`; it must never be treated as success.
7. A key found with a non-POSTED journal is an integrity failure requiring reconciliation, not an invitation to append missing lines silently.

The pure domain module now provides `canonicalizeJournalDraft` version 1. It validates first, preserves line order, encodes each IRR amount as a base-10 string, and returns deterministic canonical JSON (not a hash). Version 1 deliberately excludes `journalId`, `idempotencyKey` and display-only `memo`; it includes event/source identity, currency/provenance, reversal link and ordered accounting lines. The orchestration layer is responsible for hashing these exact bytes. Future additions such as policy version and outbox identity require an explicit canonical schema-version change.

**Important limitation:** version 1 is only a draft-level canonical representation. The current input type uses `accountId` rather than the proposed immutable `accountCode`, and has no `policyVersionId` or `outboxEvents`; those fields therefore are not represented. It is not yet a complete posting-envelope fingerprint and must not be used as the persisted idempotency fingerprint for financial posting. Before that use, define a versioned posting-envelope type that includes the resolved stable account identity, approved policy version where applicable, and stable outbox event identities, then add parity tests proving that every accounting-significant field changes the canonical bytes. The current green Wrangler local-D1 Worker is a separate test harness: it imports and calls the real `validateBalancedJournal` and `canonicalizeJournalDraft` functions, but it does not yet implement the complete V2 posting envelope or persist outbox events. See `POSTING_ENVELOPE_V2_ATOMIC_OUTBOX_CONTRACT.md` for the required next contract.

The key must be derived from a trusted source event or server operation. Client-supplied idempotency strings may be retained as correlation metadata, but cannot be the sole accounting identity.

## 5. Shared posting outcomes

Adapters return one of these semantic outcomes:

| Outcome | Meaning | Caller behavior |
|---|---|---|
| `POSTED` | This call committed a new balanced journal and its outbox rows | Return committed journal reference |
| `REPLAYED` | Same key and same fingerprint already committed | Return original journal reference; do not emit again |
| `IDEMPOTENCY_CONFLICT` | Same key maps to a different fingerprint | Fail closed; raise reconciliation signal |
| `INCOMPLETE_EXISTING` | Key exists but is not a complete POSTED journal | Fail closed; alert/reconcile |
| `PERSISTENCE_REJECTED` | Constraint, count or compare-and-set invariant failed | Do not report success |
| `TRANSIENT_FAILURE` | Connection, lock or temporary database failure | Retry with the same key and identical fingerprint |
| `INVARIANT_VIOLATION` | Persisted totals/line count/state differ from validated plan | Fail closed and alert |

Do not expose database error strings or raw SQL details as public API messages.

## 6. PostgreSQL transaction contract

One interactive transaction must include:
1. Insert the journal header with unique idempotency key and `DRAFT` state.
2. If the insert conflicts, read the existing header under a row lock and compare fingerprint and state.
3. Insert all ordered lines.
4. Verify inserted line count and exact stored totals.
5. Transition `DRAFT → POSTED` with a conditional update requiring the expected state, fingerprint and line count.
6. Insert every outbox event with a unique event identity.
7. Commit.

Concurrency:
- The unique idempotency constraint is the serialization point.
- Concurrent same-key/same-fingerprint attempts must produce exactly one `POSTED` result and the rest `REPLAYED`.
- Concurrent same-key/different-fingerprint attempts must produce one winner and deterministic conflicts for the others.
- Retry serialization/deadlock/connection failures only with the same key and fingerprint.
- Never create a second journal ID on a retry.

Failure injection must cover: after header insert, after each line, after the POSTED transition and after each outbox insert. Every injected failure must leave no header, lines or outbox rows from the failed transaction.

## 7. Cloudflare D1 transaction contract

One D1 `batch()` call must include:
1. Header insert with a unique idempotency constraint.
2. Conditional line inserts tied to the exact header ID, fingerprint and `DRAFT` state.
3. Conditional POSTED transition that requires the expected line count.
4. Outbox inserts tied to the same journal identity and event keys.

Requirements:
- No `--remote` test command.
- No separate read-then-write idempotency preflight.
- Validate every returned `meta.changes` count.
- Include a server-generated per-attempt posting token in the header insert. Conditional line inserts and the POSTED compare-and-set must require that exact token, so a retry that collides on the idempotency key cannot append lines to an existing DRAFT record.
- After an insert conflict, read the existing header and compare fingerprint/state before returning `REPLAYED` or `IDEMPOTENCY_CONFLICT`; an existing non-POSTED header is `INCOMPLETE_EXISTING` and must remain unchanged.
- A batch error must roll back all statements. A conditional no-op or unexpected change count must not be reported as a successful post; mark it as an invariant failure and reconcile the test-owned DRAFT record if the database semantics allowed the batch to commit.
- Verify the exact deployed `@prisma/adapter-d1` version only where Prisma is used; journal persistence should use the explicitly tested D1 binding contract unless an adapter transaction guarantee is proven.

The local-D1 test must prove actual Wrangler/workerd binding behavior. A node:sqlite batch emulator is supplemental only.

## 8. Outbox contract

Outbox rows are part of the same atomic commit as the posted journal and have:
- unique `eventKey`;
- event type and schema version;
- aggregate type and aggregate ID;
- canonical payload containing references, not untrusted financial instructions;
- state, attempt count, next-attempt time and last error code;
- created/processed timestamps.

Consumer rules:
- at-least-once delivery is expected;
- every consumer deduplicates by event key;
- consumers never mutate posted journal rows;
- delivery failure does not roll back a committed journal;
- retries use bounded backoff and observable dead-letter/reconciliation state;
- no event is sent before the database commit.

Outbox delivery is not proof of provider settlement or bank transfer.

## 9. Accounting event boundaries

These are accounting boundaries, not commercial rate decisions:

| Business event | Accounting intent |
|---|---|
| Verified customer advance receipt | Debit payment/gateway clearing; credit customer advance liability |
| Advance application to the same invoice snapshot | Reduce customer advance liability and reduce the invoice's remaining receivable, with immutable application linkage |
| Verified final invoice receipt | Debit payment/gateway clearing; credit the customer's remaining receivable |
| Gross-first settlement recognition | Record the gross invoice settlement boundary before downstream allocations |
| Policy-approved settlement allocation | Transfer amounts from settlement clearing to approved destination accounts using a named immutable policy version |
| Excess advance | Remains in customer advance liability until approved carry-forward/refund disposition |
| Confirmed refund | Post only after server-side provider confirmation; link to original receipt and refund confirmation |
| Cancellation before receipt | No refund journal unless a verified receipt exists |
| Cancellation after receipt | Follow owner-approved cancellation/refund policy; never infer a refund from status alone |

This table deliberately does not define commission rates, tax, platform/mechanic shares, cancellation fees, discount bases, refund timing or withdrawal eligibility.

## 10. Reversal and correction contract

- Posted journals are immutable.
- A correction is a new journal linked to the original.
- A full reversal must invert the original debit/credit sides and preserve exact amounts and source traceability.
- Partial reversals require explicit domain support and owner-approved policy; do not assume they are allowed.
- A reversal does not delete or rewrite the original journal.
- A journal's existence is not proof that external money moved; source receipt/refund evidence remains independently required.

## 11. Minimum adapter parity suite

Run the same domain contract against both adapters:
- balanced journal succeeds;
- unbalanced/invalid/unsafe amounts fail before persistence;
- same key and same fingerprint returns replay;
- same key and different fingerprint conflicts;
- concurrent duplicate delivery has one winner;
- maximum safe integer persists and reads exactly;
- aggregate overflow is rejected;
- injected failure after every write boundary leaves no partial journal/outbox;
- line count and totals mismatch fail closed;
- posted journal cannot be edited or deleted through application APIs;
- reversal is a new linked journal;
- outbox is committed atomically and delivered idempotently.

The SQLite/D1 and PostgreSQL adapters may use different implementation mechanics but must return the same semantic outcomes.

## 12. Required gates before production implementation

- [ ] Owner-approved allocation, commission, tax, discount, cancellation, refund, excess-credit and release policies.
- [ ] Generated Prisma BigInt model round-trip on Wrangler local D1.
- [ ] Generated Prisma BigInt model round-trip on PostgreSQL.
- [ ] PostgreSQL concurrency and rollback proof for the production-shaped adapter.
- [ ] D1 binding batch atomicity, rollback and concurrency proof.
- [ ] Migration parity from empty databases for both providers.
- [ ] Receipt verification, reconciliation and outbox lifecycle design approved.
- [ ] Historical-data mapping and cutover plan separately approved.
- [ ] Production backup/restore and operational evidence separately reviewed.

Until all required gates are satisfied, this is a design contract only. It authorizes no application schema changes, migration, merge, deployment, provider activation, payout, refund or money movement.


## Implementation status update — 2026-12-28

The additive ledger schema and first production persistence adapters are now present in PR #303. See POSTING_ENVELOPE_V2_ATOMIC_OUTBOX_CONTRACT.md for exact table and adapter scope. The following contract gates remain open: trusted event/policy/source/account/outbox registries; D1 local-runtime parity and failure injection; source snapshot builders for verified receipts and advance applications; gross-first settlement builder; outbox dispatcher/consumer contract; cancellation/refund/credit workflows; and historical-data reconciliation. The adapter is deliberately not called by payment routes.

## 13. Route integration status — PR #305

The Zarinpal callback now invokes the trusted receipt source builder after server-side provider verification and receipt persistence. An already-verified duplicate callback retries the idempotent ledger post. If posting is blocked, the provider receipt remains verified and durable while the callback reports a reconciliation-needed state; it does not silently mark the ledger as posted.

The same-BillingCase advance-application route now enumerates immutable applications and invokes the advance source builder for each matching application. Retrying the route replays existing journals and can complete a previously blocked post without creating a second application. The posting adapter commits the journal and its `LEDGER_JOURNAL_POSTED` outbox event atomically.

This is synchronous route-to-ledger integration, not yet an independent scheduled ledger-posting queue. The three system accounts must be provisioned and active before successful operational posting. No account seed, tax/commission allocation, technician share, payout, refund, provider activation or production money movement is introduced by PR #305.
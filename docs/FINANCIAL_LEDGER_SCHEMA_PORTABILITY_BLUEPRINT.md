# MEKANIX — Financial Ledger Schema Portability Blueprint

**Status:** Initial additive ledger schema and provider-specific migrations implemented in PR #303. This blueprint remains the design reference for chart/account registry, posting lifecycle, operational parity and later schema evolution; no production deployment or money movement is authorized.  
**Related contracts:** `INVOICE_SETTLEMENT_CANCELLATION_REFUND_CONTRACT.md` §15–16; `LEDGER_JOURNAL_POSTING_ENGINE_CONTRACT.md`.  
**Financial source baseline:** `4dfdeec9b4a7684818eed23bbfa801454d9a9a82`.  
**Adapter-test source inspected:** PR #277 head `a8c836395c378e71187f62fb16afec8d7767c6fb` (cumulative test branch; includes prior adapter-test work).

## 1. Purpose and non-goals

This document turns the existing financial domain proposal into a provider-portable relational blueprint for SQLite/Cloudflare D1 and PostgreSQL.

It does not:
- add Prisma models or SQL migrations;
- alter existing Payment, Invoice, Job, Wallet, WalletTransaction or WalletLedger behavior;
- select commission, tax, beneficiary shares, refund timing, cancellation fees or payout policy;
- authorize production data conversion, provider activation, payment/refund, payout, deployment or money movement.

All financial amounts remain integer IRR with verified provenance. The two owner-confirmed invariants remain controlling: gross-first settlement and prepayment as an advance against the same invoice. Excess advance remains customer liability/credit until an owner-approved disposition exists.

## 2. Logical entities and relationships

The following are candidate entities, not final Prisma model definitions.

| Entity | Purpose | Key relationships |
|---|---|---|
| `PaymentAttempt` | Durable request to collect or return funds; created before provider I/O | References payer, purpose, provider and optional invoice snapshot; has idempotency identity |
| `PaymentReceipt` | Immutable incoming receipt after server-side provider verification | References the successful attempt and provider transaction identity |
| `CustomerAdvance` | Customer liability created from a verified advance receipt | Exactly one advance root per source receipt; belongs to customer/job |
| `AdvanceApplication` | Immutable consumption of advance against an invoice snapshot | References one advance and one invoice snapshot; reversal is a separate linked record |
| `InvoiceSnapshot` | Immutable issued invoice version and component/pricing snapshot | Many versions per logical invoice; each version has a unique version number |
| `Settlement` | Gross-first settlement boundary for one invoice snapshot | References one invoice snapshot and its verified receipts/applications |
| `SettlementAllocation` | Immutable allocation rows calculated from approved policy | Many allocations per settlement; each points to a posted journal line |
| `LedgerAccount` | Controlled chart-of-accounts entry | Referenced by journal lines; never created from client input |
| `LedgerJournal` | Immutable balanced accounting event | One journal has multiple ordered lines; reversal references the original journal |
| `LedgerJournalLine` | One positive debit or credit amount | Belongs to one journal and one account |
| `RefundAttempt` | Durable refund request and provider submission lifecycle | References the original receipt and optional settlement/allocation |
| `RefundConfirmation` | Provider-confirmed refund result | References the exact attempt and provider refund identity |
| `SettlementOutbox` | Durable downstream event committed with its source financial transition | Unique event identity; consumers must be idempotent |

### Required relationship rules

1. An advance must be rooted in a verified receipt, never inferred from `Job.prepayPaid` or a simulator-only flag.
2. An advance may be applied through multiple partial applications, but the sum of active applications cannot exceed its verified unapplied balance or the invoice snapshot's remaining due.
3. An invoice snapshot is immutable after issue/financial reference. Corrections create a new snapshot/version and explicit supersession/void links.
4. A settlement is unique to an invoice snapshot. Reversals or corrections are new linked records, not edits to a posted settlement.
5. A settlement may have multiple allocations. Their total must equal the eligible gross settlement value under an approved policy version.
6. Each posted journal has at least two lines, positive integer amounts, explicit DEBIT/CREDIT sides and equal totals.
7. Refund request and refund confirmation are separate. Only a verified confirmation changes confirmed-refund totals.
8. Posted financial records are append-only. No cascade delete may erase receipts, advances, applications, settlements, allocations, journals, refunds or their evidence.

## 3. Candidate uniqueness and index boundaries

Use database-enforced uniqueness for replay protection; do not rely on read-then-write checks.

| Entity | Candidate uniqueness | Reason |
|---|---|---|
| LedgerAccount | `code` | Stable account identity |
| LedgerJournal | `idempotencyKey` | One committed posting per delivery identity |
| LedgerJournal | `sourceEventKey` (if one journal per source event is intended) | Prevent duplicate accounting for the same business event |
| LedgerJournalLine | `(journalId, lineNumber)` | Stable ordered line identity |
| PaymentAttempt | `idempotencyKey` | One attempt creation per client/server operation identity |
| PaymentReceipt | `(provider, providerReceiptId)` | Prevent duplicate provider receipt ingestion |
| PaymentReceipt | `sourceAttemptId` when the provider contract guarantees one receipt per attempt | Prevent multiple receipts for one successful attempt |
| CustomerAdvance | `receiptId` | One advance liability root per verified advance receipt |
| AdvanceApplication | `idempotencyKey` | Prevent duplicate advance consumption |
| InvoiceSnapshot | `(invoiceId, version)` | Immutable version identity |
| Settlement | `invoiceSnapshotId` | Prevent duplicate settlement for one snapshot |
| SettlementAllocation | `(settlementId, lineNumber)` and unique `journalLineId` | Stable allocation and journal linkage |
| RefundAttempt | `idempotencyKey` | Prevent duplicate refund submissions |
| RefundConfirmation | `(provider, providerRefundId)` | Prevent duplicate provider refund ingestion |

The `sourceEventKey` and `sourceAttemptId` constraints must be checked against actual provider and event cardinality before finalizing. Nullable unique-field behavior differs in details across providers; avoid depending on a nullable composite key for a critical invariant. Use a required normalized key or a dedicated non-null event identity where appropriate.

Indexes should support:
- customer advance balance reconstruction by customer and receipt time;
- advance applications by advance and invoice snapshot;
- invoice snapshots by logical invoice and version;
- settlements and allocations by invoice snapshot and posting time;
- journal lines by account and effective time;
- journal source references and reversal links;
- refund attempts by original receipt, provider identity and reconciliation state;
- outbox polling by state and next-attempt time.

Do not add speculative indexes without checking query plans and D1 query-size/CPU constraints.

## 4. Money representation across providers

### Storage contract

- Prisma candidate type: `BigInt` for persisted IRR integer amounts and totals.
- SQLite/Cloudflare D1 storage: signed 64-bit `INTEGER`.
- PostgreSQL storage: `BIGINT`.
- Application business bound: positive values and aggregate totals must not exceed `Number.MAX_SAFE_INTEGER`.
- Internal arithmetic: exact integer arithmetic; use `BigInt` for accumulation and checked conversion at adapter/API boundaries.
- JSON/API representation: decimal strings for BigInt values unless a checked conversion proves the value is within the safe-integer range and the public contract explicitly requires JSON numbers.

Prisma `Int` is not acceptable for this domain because its PostgreSQL mapping is 32-bit. Floating point is never acceptable for accounting. A database's larger 64-bit range does not relax the repository's safe-integer business bound.

### Mandatory adapter proof before Prisma schema work

The current adapter test PRs establish different levels of evidence:

- PR #270 introduced the in-memory journal validator; PR #277's current head adds canonical draft serialization. The current unit suite contains 22 passing validator/canonicalization tests.
- PR #271 exercises test-owned persistence tables, idempotency, conflicting payloads and injected rollback failures. Its D1 path uses a `node:sqlite` batch emulator; its Prisma transaction path runs against CI-selected SQLite/PostgreSQL.
- PR #275 adds a test-only Worker against Wrangler's actual local D1 binding (workerd/Miniflare). The cumulative PR #277 current-head CI run passed exact safe-integer persistence, duplicate replay, conflicting idempotency payload, 12 concurrent duplicate requests and rollback after each of four batch-write boundaries.
- PR #277 adds a separate generated Prisma Client with `engineType = "client"` and runs the repository's pinned `@prisma/adapter-d1` inside a Wrangler local Worker. The current PR head CI passed maximum safe-integer BigInt round-trip, read-back on a separate Worker request, exact value above 32-bit range, unique-key conflict surfaced by Prisma, and rejection above the approved JavaScript safe-integer business bound.
- PR #271's PostgreSQL CI path runs the Prisma transaction adapter against a PostgreSQL service, stores `BIGINT` amounts using Prisma raw-query parameters, reads them back exactly, and tests same-key replay, conflicting fingerprints, rollback at header/line/posted boundaries, and concurrent duplicate delivery. The PR #277 current head `a8c836395c378e71187f62fb16afec8d7767c6fb` passed these PostgreSQL tests.
- PR #277 adds a second isolated PostgreSQL schema/client and a model-level `create`/`findUnique` BigInt test for maximum-safe and above-32-bit values plus unique-key enforcement. The test is included in both standard CI and PostgreSQL CI generation paths. All three model-level tests passed in PostgreSQL CI on current PR #277 head `a8c836395c378e71187f62fb16afec8d7767c6fb`.
- These are local/CI proofs only. They do not prove that remote D1 or production PostgreSQL has the same schema, that production has applied any migration, or that live financial data is valid.

The node:sqlite emulator, direct D1 binding Worker, PrismaD1 Worker and PostgreSQL Prisma transaction/model tests are complementary proofs. All new probe tables are isolated test-owned tables and do not alter or migrate the application schema.


### Scope limits of the isolated test suite

The tests above prove provider/runtime primitives and isolated adapter-contract behavior; they do **not** prove that an application-ready journal posting service exists:

- The Wrangler local-D1 journal Worker is a test-only harness. It imports and calls validateBalancedJournal and canonicalizeJournalDraft, accepts a complete balanced draft, persists the ordered lines and checks header/line/POSTED change counts. A per-attempt posting token prevents a retry from appending lines to a pre-existing DRAFT; a seeded incomplete record is tested to fail closed. The Worker verifies actual persisted line count and exact debit/credit totals before reporting success. It still accepts test-provided account IDs and idempotency keys; it does not resolve a production chart of accounts, create outbox events, or call any application payment/prepayment route.
- The node:sqlite test is a serialized batch emulator; it is supplemental and not evidence of Cloudflare D1 runtime behavior.
- The PostgreSQL transaction test uses test-owned tables and raw Prisma transaction calls. It covers header/line/POSTED rollback and concurrent retries, but it does not yet test outbox rows, production account resolution, source receipt verification, or application orchestration.
- The PrismaD1 and PostgreSQL generated-model tests each prove isolated BigInt field behavior and uniqueness only. They are not migrations or validations of the application's current Prisma financial models.
- canonicalizeJournalDraft v1 is a draft-level canonical JSON representation, not a complete production idempotency fingerprint. It currently includes accountId and ordered lines, but does not yet include policy version or outbox event identities. Those fields must be included in a later, explicitly versioned posting-envelope contract before this serializer is used for persisted financial idempotency.
## 5. Atomic posting strategy: provider-specific adapters, one domain contract

The domain service should expose one validated posting contract, but the persistence implementation must respect provider capabilities.

### SQLite / Cloudflare D1

- Use the D1 binding's `batch()` for the journal header, ordered lines, final POSTED compare-and-set and outbox rows.
- Put uniqueness and conditional predicates in the write batch; do not implement idempotency as a separate preflight read.
- Check every returned change count and verify the resulting posted header before reporting success.
- A failed statement must roll back the entire batch. Prove this against Wrangler local D1, not only a local SQLite emulation.
- Do not call Prisma `$transaction` in the Workers path unless the exact deployed adapter/version explicitly supports the required transaction semantics and tests prove it.

### PostgreSQL

- Use one interactive transaction for header, lines, posted-state transition and outbox rows.
- Enforce idempotency through unique constraints and compare the stored payload fingerprint when a key is reused.
- Test concurrent retries against PostgreSQL, including one-winner behavior and rollback after every write boundary.

### Shared invariants

Both adapters must produce the same domain outcome for:
- one successful post;
- exact duplicate replay;
- same key with a different payload;
- concurrent duplicate delivery;
- failure after header, each line, POSTED transition and outbox insert;
- safe-integer maximum and aggregate overflow;
- reversal linkage and immutability.

Do not create a generic abstraction that pretends D1 and PostgreSQL have identical transaction APIs. Keep separate adapters behind the same domain contract and parity tests.

## 6. Migration parity and referential integrity

1. Every future model change must have equivalent semantics in `prisma/migrations/` (SQLite/D1) and `prisma/migrations-postgresql/` (PostgreSQL).
2. Keep provider-specific SQL out of shared migration assumptions. Review generated SQL for both providers before approving a migration.
3. Prefer portable primary keys, foreign keys, unique constraints and indexes. Avoid relying on database triggers for journal immutability or balance checks.
4. Use restrictive deletion semantics for financial evidence. A posted journal, receipt or refund record must not disappear because a parent user, wallet or job is deleted.
5. Enforce immutability through the trusted service boundary and database permissions/API design; corrections are compensating records.
6. Validate the full migration history from an empty local D1 database and an empty PostgreSQL database. Schema diff alone is insufficient.
7. Keep D1 local tests isolated under a dedicated Wrangler config and test-owned table names. Never run `--remote` from CI or this test suite.

## 7. Existing-schema compatibility constraints

The reviewed contract records these constraints, which must be revalidated against the exact migration baseline before implementation:

- Existing `Payment.invoiceId` is unique and therefore cannot represent multiple receipts/partial payments for one invoice.
- `PaymentGatewayLog` is not a normalized immutable receipt/refund model.
- `Invoice` is mutable and lacks a complete immutable version/void-reissue chain.
- `Wallet`, `WalletTransaction` and `WalletLedger` are technician-scoped and must remain a wallet subledger, not the platform-wide general ledger.
- Existing prepayment writes wallet/commission/earning fields without a provider-verified receipt; it cannot be reinterpreted as a cash receipt.

A separate historical audit document, `docs/AUDIT_D1_PRISMA.md`, describes missing `RateLimit` and `IdempotencyKey` tables in the initial D1 migration. That finding is stale at the inspected adapter-test head: additive SQLite and PostgreSQL migrations named `20260926000000_add_rate_limit_idempotency` exist in both migration histories. This confirms source-level migration coverage only; it does not prove that any remote D1 database has applied the migration.

## 8. Acceptance gates before implementation

- [ ] Owner-approved allocation, commission, tax, discount, cancellation, refund, excess-credit and release policies.
- [x] Generated Prisma BigInt model round-trip on PostgreSQL (PR #277 current head `a8c836395c378e71187f62fb16afec8d7767c6fb`; three model-level tests passed).
- [x] Wrangler local-D1 batch atomicity, rollback and 12-request concurrency proof against the Wrangler/workerd local binding (test-only harness; see scope limits above).
- [x] PrismaD1 generated-model BigInt behavior on Wrangler local D1 (PR #277 current head passed; isolated probe only).
- [x] PostgreSQL test-table transaction replay, conflict, rollback and 12-request concurrency proof (PR #277 current head passed; no outbox/application orchestration coverage yet).
- [ ] Migration parity from empty databases for both providers.
- [ ] Receipt verification, reconciliation and outbox lifecycle design approved.
- [ ] Historical-data mapping and cutover plan separately approved.
- [ ] Production backup/restore and operational evidence separately reviewed.

Until every required gate is satisfied, this remains a design document. No production migration, merge, deploy, provider activation, payout, refund or money movement is authorized.

## 9. Exact-source schema reality check (2026-12-15)

This section records a source-only audit of the application Prisma schema and financial write path at PR #259 head `beb9c9da21014dfd1996f986ddf117897094c67e`. It refines the candidate BigInt target in §4; it does not claim that the current application schema already uses BigInt.

### 9.1 Current persisted representation

The reviewed application schema currently declares these financial fields as Prisma `Decimal`, not `BigInt`:

| Model | Observed fields | Current representation / constraint |
|---|---|---|
| `Invoice` | labor, parts, travel, inspection, emergency, subtotal, tax, discount, total | Decimal amounts; `taxRate` is Decimal with schema default `0.09`; currency defaults to IRR; `jobId` is unique |
| `Payment` | `amount` | Decimal amount; currency defaults to IRR; `invoiceId` is unique |
| `PaymentGatewayLog` | `amount` | Decimal amount; currency defaults to IRR; generic `purpose` string; external reference and callback metadata are not a normalized immutable receipt |
| `Job` | inspection/travel fee, platform commission, net earnings | Decimal fields; legacy prepayment markers remain present |
| `Wallet` | balance, pending balance, lifetime totals | Decimal aggregates scoped to a technician |
| `WalletTransaction` | gross, commission, net | Decimal fields; schema comments describe a 10% platform cut and 12-hour hold |
| `WalletLedger` | amount, balance before/after | Decimal fields; technician-wallet delta records, not a general ledger |

The `BigInt` declarations in §4 are therefore a **candidate representation for new financial persistence**, not a description of the current application schema. The one-to-one constraints on `Invoice.jobId` and `Payment.invoiceId` also remain real compatibility constraints.

### 9.2 Runtime pricing behavior is not the same as schema defaults

At the inspected source head, `src/lib/pricing.ts` uses `decimal.js` for calculation, rounds monetary outputs to integer IRR, checks the integer boundary, and returns JavaScript numbers for existing callers that persist into Prisma Decimal columns. Invoice creation stores those calculated outputs and marks the source as `VERIFIED_IRR` only after the relevant provenance/policy checks.

The runtime pricing path reads a rate card. Tax calculation is gated by the rate-card tax configuration and the explicit `MEKANIX_TAX_IRR_APPROVED=true` control. Separately, the Prisma `Invoice.taxRate` schema default of `0.09` remains a legacy/default value that must not be treated as owner approval or silently copied into a new policy snapshot. Any writer that relies on a database default instead of a reviewed pricing snapshot is a separate audit target.

Likewise, comments such as `10% platform cut` or `12h` in legacy wallet schema/code are not sufficient evidence of current owner-approved commission or release policy. Do not carry those values into new allocation or release logic without explicit approval.

### 9.3 No bulk Decimal-to-BigInt conversion

A future migration must not cast every existing Decimal value directly to BigInt. A legacy row is eligible for conversion only after all of the following are independently established:

1. Its source amount is traceable to an authoritative business record.
2. Currency and unit provenance are confirmed as IRR; a currency label alone is insufficient.
3. The Decimal value is mathematically integral (no fractional IRR component).
4. The value is within the approved application safe-integer bound, and all relevant aggregates also pass overflow checks.
5. The row is not ambiguous demo/seed data, a mixed-unit import, an unverified wallet aggregate, or a legacy prepayment/commission inference.
6. Its relationship to the original receipt, invoice, customer, job and any wallet records is unambiguous and duplicate-safe.

If any condition fails, preserve the original row unchanged and classify it as unresolved/reconciliation-required. Do not round, multiply/divide by 10, infer IRR from a label, infer receipt from a local status, or repair balances during schema migration.

### 9.4 Safe implementation sequence implied by this finding

- Keep existing Decimal columns and legacy records intact during the first additive schema rollout.
- Add new purpose-specific financial records using the approved integer-IRR representation only after the owner has approved the schema and migration plan.
- Build exact Decimal parsing/conversion as a pure, separately tested boundary; reject fractional, unsafe, unverified or ambiguous values rather than coercing them.
- Keep old and new records distinguishable by source identity and financial-unit/provenance state. Do not dual-write money-affecting events until idempotency, reconciliation and rollback behavior are approved and tested.
- Generate and review both SQLite/D1 and PostgreSQL migration SQL from the same reviewed logical model; test complete migration histories from empty databases and representative synthetic legacy fixtures.
- Historical promotion/backfill is a separate, explicitly authorized operation with a read-only reconciliation report and row-level evidence. It is not part of the additive schema migration.

### 9.5 Acceptance gates added by the source audit

- [ ] Exact-source inventory of every Decimal financial field and every writer/reader at the selected application baseline.
- [ ] Owner-approved decision for new financial storage representation and public API serialization.
- [ ] Pure conversion tests: exact integer, fractional rejection, unsafe-bound rejection, overflow, null/unknown provenance, non-IRR and ambiguous legacy values.
- [ ] Synthetic legacy fixtures covering clean, fractional, mixed-unit, seed/demo, orphaned and duplicate-linked records.
- [ ] No destructive conversion or historical backfill in the initial additive migration.
- [ ] D1/SQLite and PostgreSQL migration parity plus empty-database migration tests.
- [ ] Separate approval for any row-level historical reconciliation or backfill.

This source audit was performed against repository files only. No live database, production row, provider receipt, bank statement or operational wallet balance was inspected. It authorizes no schema change, migration, merge, deployment, provider activation, payout, refund or money movement.


## Implementation status update — 2026-12-28

The first production-shaped schema now exists in prisma/schema.prisma and migrations 20261228080000_production_financial_ledger for SQLite/D1 and PostgreSQL. It introduces accounts, journals, journal lines, outbox events and guard revisions. It does not seed a chart of accounts or commercial policy, and it does not yet include settlement allocation, refund confirmation, customer credit disposition or historical backfill models. Those remain separate reviewed phases.
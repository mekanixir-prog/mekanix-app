# MEKANIX — Financial Ledger Implementation Status

**Last reviewed:** 2026-12-28  
**Canonical currency:** integer IRR only  
**Primary source of truth:** docs/MEKANIX_SOURCE_OF_TRUTH.md  
**Current integration candidate:** PR #292 (Draft / NO-GO)  
**Current ledger persistence phase:** PR #303 (Draft)

## 1. Owner-approved invariants

1. The entire gross invoice amount enters the settlement-clearing boundary first. Allocations are separate, later accounting events.
2. A verified prepayment is a customer liability/advance within the same BillingCase. It is not technician earnings, platform revenue, commission, or wallet credit.
3. An advance can be applied only to the final invoice of its own BillingCase, once and up to the remaining eligible balance.
4. Any excess advance remains a customer liability/credit until an explicitly approved refund or carry-forward disposition exists.
5. Every financial amount is an integer IRR amount with verified provenance. Never convert or silently reinterpret historical values.
6. No tax, commission, beneficiary share, cancellation fee, payout or refund policy is inferred from sample values or old code.

## 2. Current PR chain

| PR | Responsibility | Current status |
|---|---|---|
| #292 | Consolidated pricing, BillingCase and financial/security foundation | Draft; exact-head checks green |
| #298 | Verified receipt classification and amount-due foundation | Draft; exact-head checks green |
| #299 | Same-case customer advance application | Draft; exact-head checks green |
| #300 | Shared BillingCase write fence and payment reservation | Draft; exact-head checks green |
| #301 | Customer invoice / advance / Zarinpal flow | Draft; exact-head checks green |
| #302 | PostgreSQL BillingCase concurrency and production-service tests | Draft; exact-head checks green |
| #303 | Initial production ledger schema and atomic persistence adapters | Draft; validation pending on latest head |

PR #303 is based on PR #301's feature branch and includes the PR #302 test additions in its diff, so the standard feat/** CI workflows are eligible to run. No PR in this chain has been merged to main.

## 3. Implemented in PR #303

### Schema and migrations
- LedgerAccount: server-owned account code and normal-side metadata.
- LedgerJournal: immutable posted journal header, canonical envelope identity, fingerprint, source identity, policy reference and balanced totals.
- LedgerJournalLine: ordered positive integer IRR debit/credit rows with account and source references.
- LedgerOutboxEvent: immutable event identity/payload with mutable delivery/retry state.
- FinancialPostingGuardRevision: versioned proof rows for event, policy, source, account and outbox registry checks.
- Separate additive migrations for SQLite/Cloudflare D1 and PostgreSQL.
- Database-level constraints and triggers for IRR bounds, unique identities, restricted foreign keys, draft-only child insertion, balanced journal finalization, posted journal/line immutability and immutable outbox identity.

### Persistence adapters
- Prisma/PostgreSQL adapter uses a serializable interactive transaction, row locks for guard revisions and active account rows, atomic journal/outbox writes, exact replay comparison and conflict detection.
- D1 adapter uses one D1 batch, rechecks guard/account revisions inside the batch, writes header/lines/outbox and finalizes only after database-level line-count and balance checks.
- Prisma SQLite is rejected as an unsupported production posting capability rather than claiming row-lock parity.
- PostgreSQL integration tests exercise successful posting, exact replay, same-key content conflict, stale guard rejection, immutable journal evidence and mutable delivery state.

## 4. Important implementation limits

These pieces are not yet complete:
- Full admin-controlled provisioning/approval workflow for event types, policies, source snapshots, account codes and outbox event schemas. PR #304 now provides a server-side allowlist and guard-revision provisioning for three policy-neutral source events, but not an admin registry UI.
- A chart of accounts approved for MEKANIX operations. No accounts are seeded.
- D1 production-adapter local-runtime integration tests now cover POSTED/replay, same-key conflict, stale proof rejection and rollback after outbox-insert failure. These passed on PR #303's exact head.
- Verified receipt and advance-application source snapshot builders.
- Gross-first invoice settlement event builder and route integration.
- Separate allocation posting under an immutable, approved policy version.
- Outbox dispatcher, leases, retry schedule, dead-letter review and idempotent consumers.
- Cancellation, void, refund attempt/confirmation, customer credit disposition and compensating journals.
- Historical payment/prepayment/parts/invoice reconciliation and approved cutover plan.
- Zarinpal Sandbox end-to-end request → callback → server verification → persisted receipt → invoice/advance application acceptance test.

## 5. Safe next execution order

1. Finish PR #303 exact-head schema validation, CI, PostgreSQL integration tests and D1 production-adapter harness.
2. Implement trusted registry reads/writes and approval/version lifecycle; require adapter proof revalidation to match those registries.
3. Add immutable source snapshot builders for verified receipts, advances, applications and issued invoice versions.
4. Add gross-first settlement posting only: invoice gross is represented in settlement clearing before any allocation. Do not invent beneficiary lines.
5. Add policy-versioned allocation only after the owner approves tax/commission/beneficiary destinations and rounding rules.
6. Add outbox dispatch and consumer idempotency, with retry/dead-letter and recovery tests.
7. Add refund/cancellation/credit lifecycle and legacy reconciliation.
8. Complete real Zarinpal Sandbox round-trip, independent financial review and exact final-head gates.
9. Prepare merge approval as a separate step. No automatic merge or production action.

## 6. Production safety boundary

This document and PR #303 authorize code review and isolated CI tests only. They do not authorize production migration, deployment, provider activation, payment collection, settlement, refund, payout, wallet credit, or movement of funds. Those require separate explicit approval after all preceding gates pass.


## 7. Source-backed financial events — PR #304

PR #304 adds server-side source builders for three verified accounting legs. Invoice receipt: debit PAYMENT_GATEWAY_CLEARING / credit INVOICE_SETTLEMENT_CLEARING. Customer-advance receipt: debit PAYMENT_GATEWAY_CLEARING / credit CUSTOMER_ADVANCE_LIABILITY. Same-BillingCase advance application: debit CUSTOMER_ADVANCE_LIABILITY / credit INVOICE_SETTLEMENT_CLEARING. These are policy-neutral gross/clearing entries only; no tax, commission, technician share, payout or wallet credit is generated.

The builders verify Zarinpal receipt evidence, PaymentAttempt VERIFIED state, receipt classification, invoice application or CustomerAdvance link, same-BillingCase application, refund/application totals and the canonical invoice amount-due projection. Guard rows are created only after source checks; suspended guard revisions are treated as revocations. The ledger account normal side is now immutable at the database layer.

The builders are not yet connected to payment callbacks or advance-application routes. The three system account codes are not seeded or activated. Therefore this PR still does not enable operational journal posting or move funds. CI, PostgreSQL and Production Readiness test suites have passed on PR #304's initial head; Docker E2E is the remaining workflow check at this update.

## 8. Route-to-ledger integration — PR #305

PR #305 connects the verified-source builders to the Zarinpal callback and same-BillingCase advance-application route. A verified callback persists the receipt first, then attempts the idempotent source journal post. A duplicate callback for an already-verified receipt retries that post rather than returning early. Provider verification and ledger-posting outcomes remain distinct: a durable receipt is not downgraded if journal posting is temporarily blocked; the callback reports `review_required` until posting succeeds.

The advance route revisits all immutable applications for the invoice on each request and posts each same-BillingCase application. This makes retries safe after a transient posting failure: previously posted entries replay, and the application itself is not created twice. A failed journal returns `LEDGER_POSTING_PENDING` with HTTP 503 and the committed IRR balance evidence.

The posting adapter still requires active system ledger accounts and valid guards. This PR does not seed accounts, add allocation policy, dispatch provider payouts, or create any external money movement. The ledger journal and its `LEDGER_JOURNAL_POSTED` outbox row are committed atomically by the existing adapter; a separate downstream consumer for that event remains a later task.
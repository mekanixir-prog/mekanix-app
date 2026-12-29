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
| #303 | Initial production ledger schema and atomic persistence adapters | Draft; all 7 exact-head workflows and the local-D1 production-adapter harness passed |
| #304 | Trusted source-event builders | Draft; all 7 exact-head workflows passed |
| #305 | Zarinpal callback and advance-route ledger bridge | Draft; all 7 exact-head workflows passed |
| #306 | Gross-first invoice issuance and settlement posting | Draft; all 7 exact-head workflows passed, including Docker E2E |
| #309 | Durable source-posting task queue + Outbox dispatcher/consumer | Draft; CI, Production Readiness, PostgreSQL CI, Cloudflare Build, CodeQL and Secret Scan passed; Docker E2E was still running at this review |

PR #303 is stacked directly on PR #302's test branch. The #302 PostgreSQL concurrency test files are inherited, not duplicated. The reviewed chain is #301 → #302 → #303 → #304 → #305 → #306 → #309. PRs #307 and #308 were closed as superseded by #309; no code from them was merged to main. All active PRs remain Draft; none is merged to main.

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
- A production chart of accounts is not yet owner-approved or activated. The provisioning script seeds/activates only an isolated Docker E2E test database; no production account rows are created.
- D1 production-adapter local-runtime integration tests now cover POSTED/replay, same-key conflict, stale proof rejection and rollback after outbox-insert failure. These passed on PR #303's exact head.
- Verified Zarinpal receipt and same-BillingCase advance-application source builders are implemented in #304 and connected to their routes in #305.
- Gross-first invoice-issuance posting is still missing: the invoice-creation route does not yet post the full invoice gross amount into settlement clearing. Receipt/application entries must not be mistaken for that invoice-level posting.
- Separate allocation posting under an immutable, approved policy version.
- Outbox dispatcher, leases, retry schedule, dead-letter review and idempotent consumers.
- Cancellation, void, refund attempt/confirmation, customer credit disposition and compensating journals.
- Historical payment/prepayment/parts/invoice reconciliation and approved cutover plan.
- Zarinpal Sandbox end-to-end request → callback → server verification → persisted receipt → invoice/advance application acceptance test.

## 5. Safe next execution order

1. Keep #303's passing schema, PostgreSQL and local-D1 validation as a review gate; independently review migrations and adapter invariants before any merge decision.
2. Complete the controlled registry/account-provisioning lifecycle. #304 currently uses server-side allowlists and creates guard-revision rows after source checks; no admin-controlled registry workflow or system-account seed exists.
3. Add an immutable invoice-issuance source snapshot and post the full invoice gross into settlement clearing exactly once. Reconcile receipt and advance-application entries against that gross posting so the same value is not counted twice.
4. Keep allocation disabled until the owner approves tax, commission, beneficiary destinations and rounding rules; then post balanced allocations as separate journals.
5. Add a durable Outbox dispatcher/consumer with leases, retry, dead-letter review, crash recovery and idempotent delivery.
6. Complete cancellation, void, refund, customer-credit disposition, compensating journals and historical reconciliation.
7. Complete the Zarinpal Sandbox round-trip and independent financial review on the exact final head.
7. Add refund/cancellation/credit lifecycle and legacy reconciliation.
8. Complete real Zarinpal Sandbox round-trip, independent financial review and exact final-head gates.
9. Prepare merge approval as a separate step. No automatic merge or production action.

## 6. Production safety boundary

This document and PR #303 authorize code review and isolated CI tests only. They do not authorize production migration, deployment, provider activation, payment collection, settlement, refund, payout, wallet credit, or movement of funds. Those require separate explicit approval after all preceding gates pass.


## 7. Source-backed financial events — PR #304

At the #304 head, PR #304 added three policy-neutral clearing entries. Invoice receipt: debit PAYMENT_GATEWAY_CLEARING / credit INVOICE_SETTLEMENT_CLEARING for the verified receipt amount. Customer-advance receipt: debit PAYMENT_GATEWAY_CLEARING / credit CUSTOMER_ADVANCE_LIABILITY. Same-BillingCase advance application: debit CUSTOMER_ADVANCE_LIABILITY / credit INVOICE_SETTLEMENT_CLEARING. These entries do not post the full invoice gross at invoice issuance; no tax, commission, technician share, payout or wallet credit is generated.

The builders verify Zarinpal receipt evidence, PaymentAttempt VERIFIED state, receipt classification, invoice application or CustomerAdvance link, same-BillingCase application, refund/application totals and the canonical invoice amount-due projection. Guard rows are created only after source checks; suspended guard revisions are treated as revocations. The ledger account normal side is now immutable at the database layer.

At the #304 head, these builders were not yet connected to payment callbacks or the advance-application route; PR #305 performs that connection (see §8). The three system account codes remain unseeded and inactive. All 7 workflows, including Docker E2E, passed on #304's exact head `792525807da136b99e8bd6f997424b220a864a9a`. This is a historical checkpoint, not the current route-integration status.

## 8. Route-to-ledger integration — PR #305

PR #305 connects the verified-source builders to the Zarinpal callback and same-BillingCase advance-application route. A verified callback persists the receipt first, then attempts the idempotent source journal post. A duplicate callback for an already-verified receipt retries that post rather than returning early. Provider verification and ledger-posting outcomes remain distinct: a durable receipt is not downgraded if journal posting is temporarily blocked; the callback reports `review_required` until posting succeeds.

The advance route revisits all immutable applications for the invoice on each request and posts each same-BillingCase application. This makes retries safe after a transient posting failure: previously posted entries replay, and the application itself is not created twice. A failed journal returns `LEDGER_POSTING_PENDING` with HTTP 503 and the committed IRR balance evidence.

The posting adapter still requires active system ledger accounts and valid guards. PR #305 does not seed accounts, add allocation policy, dispatch provider payouts, or create any external money movement. The ledger journal and its `LEDGER_JOURNAL_POSTED` outbox row are committed atomically by the adapter, but a separate downstream consumer remains unimplemented. The invoice-issuance route is not yet connected to ledger posting, so the full gross-first invoice settlement rule is not complete. Retry currently depends on another callback/request; there is no independent durable retry worker.

## 9. Gross-first invoice accounting — implementation candidate 2026-12-29

The next implementation is isolated on `feat/financial-gross-first-settlement`, based on the reviewed #305 route bridge. It supersedes the earlier assumption that invoice receipts and advance applications should directly credit `INVOICE_SETTLEMENT_CLEARING`.

### Correct double-entry sequence

| Business event | Debit | Credit | Meaning |
|---|---|---|---|
| Invoice issued | `CUSTOMER_RECEIVABLES` | `INVOICE_GROSS_CONTROL` | Recognize the immutable gross invoice and the customer receivable |
| Verified invoice receipt | `PAYMENT_GATEWAY_CLEARING` | `CUSTOMER_RECEIVABLES` | Reduce the receivable by the exact verified receipt |
| Verified advance receipt | `PAYMENT_GATEWAY_CLEARING` | `CUSTOMER_ADVANCE_LIABILITY` | Hold the advance as a customer liability |
| Same-BillingCase advance application | `CUSTOMER_ADVANCE_LIABILITY` | `CUSTOMER_RECEIVABLES` | Reduce the invoice receivable; never create a second collection |
| Fully covered gross invoice | `INVOICE_GROSS_CONTROL` | `INVOICE_SETTLEMENT_CLEARING` | Move the complete gross invoice to settlement clearing exactly once |

This makes the control-account balances reconcile: invoice issuance creates the receivable/gross-control pair; receipts and same-case applications clear the receivable; only when the canonical amount-due projection is exactly zero does the full invoice gross move into settlement clearing. Partial receipts do not enter settlement clearing prematurely. An unapplied excess advance remains in customer liability.

### Implemented in the candidate branch

- Added `CUSTOMER_RECEIVABLES` and `INVOICE_GROSS_CONTROL` to the policy-neutral control chart.
- Added invoice-issuance and full-gross-settlement source builders with deterministic source-event keys and exact integer-IRR snapshots.
- Invoice payment receipts now credit customer receivables, not settlement clearing.
- Advance applications now credit customer receivables, not settlement clearing.
- The gross-settlement builder requires the invoice-issuance journal to be POSTED and the canonical amount due to equal zero.
- Zarinpal invoice initiation is blocked until the invoice-issuance journal is POSTED.
- Invoice callback and advance-application flows retry the gross-settlement event idempotently once the invoice is fully covered.
- Advance application first ensures the original verified advance-receipt liability journal is posted.
- Issued invoice financial fields are protected by additive SQLite/D1 and PostgreSQL triggers; draft invoices remain editable and operational status/notes remain mutable.
- Static event, policy, account and outbox registry proofs must now exist and match their approved revisions. Runtime posting cannot create, update or reactivate those registry rows. A per-source snapshot proof may be created only after the trusted source builder validates the source.
- Added `scripts/provision-financial-ledger-registry.ts`. Default execution creates SUSPENDED accounts/registry rows only. Activation requires both `--activate` and `MEKANIX_FINANCIAL_REGISTRY_APPROVED=true`. The script has not been run.

### Not yet certified

- Exact-head CI, PostgreSQL, D1 migration and concurrency validation for this branch.
- Staging dispatch/retry/dead-letter exercise for the source-task queue and Outbox Worker.
- Controlled finance admin UI for registry review/approval and chart-of-account lifecycle.
- Allocation journals and approved tax/commission/technician-beneficiary policies.
- Cancellation, invoice void/reissue, refund attempts/confirmations, compensating journals and customer-credit disposition.
- Historical payment, prepayment, parts, invoice, insurance, discount-code and referral reconciliation.
- External Zarinpal Sandbox round-trip and independent financial sign-off.

No account activation, production migration, provider Live activation, payout, refund, merge, deployment or money movement has occurred.


## 10. Durable ledger Outbox delivery — implementation candidate 2026-12-29

A separate child branch `feat/financial-ledger-outbox-dispatcher` adds a durable delivery path for the existing atomic `LEDGER_JOURNAL_POSTED` Outbox event.

- Added immutable `FinancialOutboxConsumerReceipt` records keyed by `eventKey + consumerName`, with a payload digest and SQLite/D1 + PostgreSQL migrations.
- Added a Prisma dispatcher shared by D1 and PostgreSQL. It claims events using compare-and-set leases, verifies the canonical payload SHA-256, verifies the posted journal identity/currency/IRR debit-credit totals and BillingCase aggregate, and records an idempotent audit-consumer receipt.
- Delivery is at-least-once with a five-minute lease, bounded exponential retry, maximum eight attempts, permanent-error dead-lettering and crash-safe replay after consumer receipt creation.
- Added a secret-protected internal dispatch endpoint and a scheduled Cloudflare Worker configured for a one-minute cron. It calls the application endpoint, so the same Prisma dispatcher works with D1 or PostgreSQL.
- The consumer is intentionally audit-only: it acknowledges that the committed journal event was verified. It does not pay technicians, transfer funds, call Zarinpal, or allocate tax/commission.
- Runtime deployment has not occurred. Before staging deployment, apply both migration histories, set the same 32+ character secret as application env `MEKANIX_FINANCIAL_OUTBOX_DISPATCH_SECRET` and Worker secret `DISPATCH_SECRET`, replace the `.invalid` staging origin in `wrangler.financial-ledger-outbox.toml`, and verify `GET /health` reports `configured: true`.

The Worker and dispatcher remain a Draft candidate until exact-head CI, D1/PostgreSQL migration tests, security checks and operational review pass. No Worker deployment or real money movement has occurred.


## 11. Atomic source-posting task queue — implementation candidate 2026-12-29

The next child candidate, `feat/financial-source-posting-task-queue`, closes the automatic-recovery gap for new source transactions.

- Adds `FinancialPostingTask` with immutable source identity, positive safe-integer IRR amount snapshot (database-enforced upper bound `9007199254740991`), state/lease/retry metadata and an optional posted-journal reference. Identity mutation and deletion are blocked at the D1/SQLite and PostgreSQL database layers; POSTED tasks cannot be reopened or pointed at a different journal.
- Invoice issuance creates two tasks in the same source transaction: `INVOICE_ISSUED_GROSS` and `INVOICE_GROSS_SETTLED`. The latter waits without consuming retry attempts while the canonical invoice balance is not zero.
- Server-verified Zarinpal receipt ingestion creates the correct invoice-receipt or customer-advance-receipt task in the same receipt/classification transaction. Replayed callbacks upsert the same task key.
- Same-BillingCase advance application creates its task in the same transaction/batch as the application. D1 retry resolves the actual persisted application by idempotency key before creating/upserting its task.
- A shared Prisma dispatcher claims tasks with compare-and-set leases, invokes the existing source builders, verifies the resulting POSTED journal has matching source identity, event type, IRR currency and exact balanced amount, and only then acknowledges the task.
- Gross settlement tasks that are not ready are deferred for 15 minutes without increasing their failure count. Other transient failures use bounded exponential retry; exhausted or forged task identities are dead-lettered.
- The scheduled Worker endpoint now dispatches source tasks first and then delivers the Outbox events produced by those postings. A crash between journal posting and task acknowledgement is recovered through the same idempotent source key.

This queue covers newly created source transactions. Legacy invoice/receipt/application records created before task insertion still require a separately reviewed historical backfill/reconciliation. Exact-head tests, D1/PostgreSQL migration parity, staging dispatch/recovery exercise and independent financial sign-off remain required. No account activation, Worker deployment, production migration, provider Live activation or money movement has occurred.

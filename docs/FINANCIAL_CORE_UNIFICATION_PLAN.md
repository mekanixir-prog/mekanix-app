# MEKANIX — Financial Core Unification Plan

**Status (2026-12-30):** PR #292 remains the consolidated financial/security foundation. The active linear stack continues through #298–#306, durable source-task recovery and Outbox in #309, the legacy withdrawal PAID release gate in #310, and the legacy PREPAY hold/release safety plus CARE pricing fixture alignment in #311. All active PRs remain Draft and unmerged; exact-head checks for #292, #298–#306 and #309 are green, #310 code-head checks are green, and #311 validation is pending. RateCard/CommercialPolicy schema-v2 ownership is already reconciled; only the cross-surface pricing parity audit remains. See `docs/FINANCIAL_LEDGER_IMPLEMENTATION_STATUS.md` for canonical live status and release gates. PRs #307/#308 are closed as superseded, unmerged candidates.
**Historical baseline:** `fix/prepay-receipt-credit-safety-gate` at `34d33a1f44f30ce8cfa6ea70b9243d7d1585f25d` (PR #288). The earlier `feat/financial-core-unification-final` snapshot is historical, not the current integration branch.
**Scope:** Unify the financial source of truth and implementation sequence across the current PR stack. This document does not authorize production operations, a production migration, historical backfill, provider activation, payout, refund, money movement, merge or deployment.



## 0. Historical consolidated status — 2026-12-26 (superseded by the 2026-12-29 master status)

- Canonical candidate: PR #292, branch `feat/financial-billing-case-phase-c`; this remains Draft and has not been merged into `main`.
- Security follow-ups #294, #295 and #296, plus the Zarinpal Sandbox foundation #297, are now part of the #292 candidate. The four child branch heads are preserved as integration parents.
- Monetary denomination remains integer IRR only. Settlement policy remains gross-first: gross invoice value enters settlement clearing once, then approved allocations are journaled separately.
- PaymentAttempt/PaymentReceipt is evidence-only. Browser callback status is untrusted; only server-side provider verification can record a receipt. A receipt does not mark an invoice paid or create a settlement, advance application, wallet credit, VIP activation, Journal, refund or payout.
- Initiation fails closed if legacy Payment/prepayment evidence, CustomerAdvance, InvoicePaymentApplication or AdvanceApplication makes the remaining payable amount ambiguous. The transactional `amountDue` and advance-application service is still a required next phase.
- Exact-head PR #297 validation before integration: CI 1,487 passed / 0 failed / 54 skipped; PostgreSQL 1,541 passed / 0 failed / 0 skipped; Production Readiness, Cloudflare, CodeQL, Secret Scan and Docker E2E passed. The full 10/50/100 VU load profile is a mandatory gate on the integrated #292 head.
- External Zarinpal Sandbox transaction was not executed (no merchant credentials/public callback URL configured). Live provider activation and all Production operations remain deferred.
- The dependency audit finding for `parse5@8.0.1` was fixed by pinning `8.1.1` and synchronizing Bun's lockfile; frozen install and dependency audit passed.

The detailed historical phase notes below are retained for provenance; this status section supersedes their older branch/check snapshots.

## 1. Canonical branch strategy

The selected implementation baseline is the most complete current financial/security chain:

```
PR #186  fix/financial-release-candidate-2026-11-14
   └─ PR #246  fix/financial-display-irr-only
       └─ PR #259  security/admin-sensitive-mutations-audit-irr
           └─ PR #288  fix/prepay-receipt-credit-safety-gate
               └─ feat/financial-core-unification-final  (this integrated work)
```

Why this baseline:
- #246 establishes integer IRR-only monetary inputs and display.
- #259 adds the commercial-policy invoice snapshot and sensitive-mutation audit/security work.
- #288 is based directly on #259 and contains fail-closed containment for the unsafe legacy prepayment and wallet-release paths.
- This is a more complete application branch than the isolated journal test branches, but it is not a completed financial system.

### Related branches to audit and selectively integrate

| PR | Branch | Current role | Integration decision |
|---|---|---|---|
| #268 | `docs/invoice-settlement-refund-contract` | Owner rules, settlement/refund, portability and V2 contracts | Documentation reconciled into this branch; superseded |
| #277 | `fix/prisma-d1-bigint-typescript` | V1 journal prototype plus isolated BigInt probes | BigInt probes retained; V1 journal code intentionally not carried forward because V2 supersedes it |
| #280 | `feat/posting-envelope-v2-pure-main` | V2 pure envelope and isolated D1/PostgreSQL harness | V2 source, D1 harness and tests integrated and hardened; superseded |
| #282 | `feat/posting-envelope-v2-orchestration-boundary` | V2 orchestration and test-only PostgreSQL proof-revision locking | Orchestration and test-only adapter integrated and hardened; superseded |
| #283 | `security/main-transitive-dependency-refresh` | Dependency overrides/lock refresh | Overrides already present in the selected base; lockfile regenerated with Bun and audited; superseded |
| #288 | `fix/prepay-receipt-credit-safety-gate` | Selected application baseline and legacy prepayment containment | Parent of this integrated branch |

The related branches were reconciled by file content, not blindly merged. Their selected changes are now in this branch. PR #277's older V1 journal implementation is intentionally excluded: it is an isolated prototype, not used by application routes, and V2 is the selected contract. Its Prisma BigInt compatibility probes are retained. #283's override values are already present in the #288 base; its old lockfile was not copied. Bun regenerated the selected lockfile with `bun audit fix`, and the moderate-level audit passed. PR #289 was 19 commits behind its base; this branch was rebuilt directly from the latest #288 head, preserving a clean 42-ahead / 0-behind comparison. No force-push or merge was used.

## 2. One financial source of truth

These rules govern every API, calculation, persistence model, UI, report, worker and test:

1. Currency and denomination: integer IRR only. Never infer a conversion from a label, never multiply/divide by 10, and never mix Toman values into an IRR contract.
2. Invoice settlement: the full gross amount of the immutable invoice snapshot enters settlement clearing first. The gross invoice is not technician income.
3. Prepayment: only a provider-verified receipt can create a customer-advance liability. It is an advance against the same invoice snapshot, not an early commission or technician earning.
4. Advance application: consume an advance only through a separately persisted, idempotent application against the same invoice snapshot; reduce the customer's remaining payable and never collect the applied amount again.
5. Excess advance: preserve the remainder as customer liability/credit until an owner-approved refund or carry-forward policy exists. Do not allocate it to the platform or technician.
6. Allocations: separate traceable accounting events, bound to an immutable approved policy version and digest where policy is involved. No invented commission, beneficiary split, tax, cancellation fee, refund SLA or release timing.
7. Ledger: the technician Wallet/WalletTransaction/WalletLedger remain a technician wallet subledger. They are not the customer-advance ledger or the platform general ledger.
8. Immutability: receipts, applications, invoice snapshots, settlements, journal entries and refund confirmations are append-only evidence. Corrections use linked compensating records, not mutation/deletion.
9. Idempotency and concurrency: critical uniqueness is enforced in the database; no read-then-write-only protection for receipt ingestion, advance application, settlement, refund or journal posting.
10. Provenance: amount, currency, source record, provider confirmation, invoice snapshot and policy version must remain independently traceable.

## 3. Verified source reality and current blockers

The selected application baseline still has the following source-level limitations:

- Existing `Payment.invoiceId` is unique; it does not support multiple independent receipts or partial payments for one invoice.
- Existing `Invoice.jobId` is unique; the current logical invoice lifecycle is one invoice per job and lacks a complete immutable version/void-reissue chain.
- `PaymentGatewayLog` is generic attempt/callback metadata, not a normalized provider-verified receipt.
- `Wallet`, `WalletTransaction` and `WalletLedger` are technician-scoped. They cannot represent customer advance liabilities or the platform general ledger.
- Current application financial fields are Prisma `Decimal`, not `BigInt`. The BigInt contracts in the design docs are a candidate for new financial persistence, not a description of current schema.
- The legacy prepayment writer has been removed/blocked by #288. The prepayment endpoint is fail-closed; old status evidence is reconciliation-required, not receipt proof.
- #288's `calculateAdvanceApplication` is pure arithmetic only. It does not verify a receipt, persist an application, lock a balance or provide concurrency control.
- The invoice writer still issues the gross invoice. The generic legacy payment route remains simulator-only. The dedicated Zarinpal Sandbox route in PR #297 now creates a server-owned PaymentAttempt and records a provider-verified PaymentReceipt, but it does not calculate a transactional amount due or trigger fulfillment; it fails closed when legacy payments, prepayments or customer advances/applications exist.
- The V1/V2 journal branches provide isolated validation/adapter evidence, not a production application writer or a live chart of accounts.
- The current V2 PostgreSQL adapter in #282 is test-only and uses a test-owned guard-revision table. It is not a production registry or adapter.

No live database, production row, real provider receipt, bank statement or operational wallet balance has been inspected.

## 4. Target lifecycle and implementation order

The target flow is intentionally staged so no endpoint can report financial success before its evidence is persisted:

```
PaymentAttempt
    ↓ provider verification (outside DB transaction)
PaymentReceipt (immutable, unique provider identity)
    ↓
CustomerAdvance (liability root; verified IRR)
    ↓ explicit, idempotent application to same invoice snapshot
AdvanceApplication
    ↓
InvoiceSnapshot (immutable version)
    ↓ gross-first settlement
Settlement → SettlementAllocation(s) → LedgerJournal + Outbox
    ↓
Provider-confirmed collection/refund evidence as separate events
    ↓
RefundAttempt → RefundConfirmation → compensating journal (when confirmed)
```

Implementation phases:

### Phase A — Domain and API contracts (before schema)
- Integrated the schema-neutral Posting Envelope V2 validator/canonicalizer, orchestration boundary, unit tests, isolated Wrangler local-D1 harness, test-owned PostgreSQL atomicity/concurrency test and V2 contract notes from #280/#282. The posting key is checked against the deterministic `posting-v2:${encodeURIComponent(sourceEventKey)}` derivation; payload JSON numbers are safe integers only, while money remains decimal-string IRR. Test adapters reject self-reversal against the adapter-generated journal ID and verify exact persisted journal-line and outbox payload contents on replay. The harnesses remain test-only and are not connected to application routes or production registries.
- Imported #277's isolated Prisma BigInt compatibility probes (generated PrismaD1 client on Wrangler local D1 and a generated PostgreSQL test client). CI now generates the test-only PostgreSQL client; Cloudflare Build runs the real PrismaD1 local-D1 round-trip probe. These do not change the application Prisma schema or prove production data compatibility.
- Freeze shared types, state transitions, error taxonomy, identity rules and idempotency namespaces.
- Define provider adapter ports without activating a provider.
- Define immutable invoice snapshot identity and the exact relationship between attempt, receipt, advance, application and settlement.
- Define what constitutes server-side provider verification; never trust a client callback or a local payment status.
- Keep all money values in checked integer IRR and serialize BigInt safely at API boundaries.
- Added `src/lib/finance/advance-application.ts`: pure BigInt/string calculation for maximum or partial application, verified payment totals, active prior applications, provider-confirmed refunds, remaining invoice due and excess customer credit. It is not connected to persistence or API routes and does not provide concurrency control.

### Phase B — Additive persistence design (owner authorization received 2026-12-15)
- [x] Add provider-portable Prisma models for BillingCase, verified receipts, customer advances, invoice-payment applications, advance applications and confirmed advance refunds.
- [x] Resolve the pre-invoice identity mismatch: BillingCase is unique per Job, can exist before Invoice, and later links to the final Invoice; PaymentReceipt and CustomerAdvance require BillingCase, while only PaymentReceipt retains nullable invoiceId and CustomerAdvance has no duplicate invoice link.
- [x] Preserve all legacy Decimal columns and rows; no Decimal-to-BigInt conversion or technician-wallet/legacy-prepayment reconciliation backfill is performed. The separate BillingCase forward migration only associates existing invoice-linked receipt/advance rows with their Job-level billing identity.
- [x] Add additive SQLite/D1 and PostgreSQL migrations with restrictive foreign keys, unique identities/idempotency keys, IRR-only receipt currency, positive safe-integer checks and provider-purpose constraints.
- [x] Add an isolated Wrangler local-D1 migration/constraint probe and wire it into Cloudflare Build CI; PostgreSQL CI applies the full PostgreSQL migration track to its ephemeral database.
- [x] Add separate SQLite/D1 and PostgreSQL BillingCase forward migrations, including legacy receipt/advance association through Invoice → Job → ServiceRequest → Customer.
- [x] Add PostgreSQL negative behavioral tests for receipt/advance amount, safe-integer, currency, enum, uniqueness and all foreign-key constraints on the ephemeral CI database.
- [x] Historical CI results on the integrated branch (`c49ce460d9f5d8efc1656af8683d70c6cbac333b`) passed CI, Production Readiness, PostgreSQL CI, Cloudflare Build, Docker E2E, CodeQL and Secret Scan. These checks do not certify the later BillingCase branch.
- [x] Add an idempotent BillingCase resolver with Job-owner checks and concurrent-create recovery.
- [x] Link direct invoice issuance and atomic Prisma/D1 Job-status invoice creation to the same BillingCase; direct issuance now uses one Prisma transaction or one D1 batch for case creation, invoice insertion and linking.
- [x] Add unit and D1 integration tests for BillingCase ownership, race handling and atomic invoice linkage.
- [x] Enforce same-customer/same-BillingCase receipt and application relationships with matching SQLite/D1 triggers and PostgreSQL trigger functions; verified receipt, advance, application and refund evidence is append-only.
- [x] Extend D1 and PostgreSQL negative tests for cross-customer, cross-case, wrong-purpose and immutable-record attempts.
- [x] Fix the direct invoice route's separate invoice-create/case-link writes by using the atomic writer; route tests assert the transaction boundary.
- [x] Historical BillingCase checks on `d4bc87b5cfd811574104782f2fa82e599e9a256a` passed PostgreSQL Migration + Build, Cloudflare Worker, CI, Production Readiness, CodeQL, Secret Scan, Docker Compose/Health, browser E2E, real HTTP business flow, k6 smoke, OWASP ZAP baseline, and PostgreSQL outage/fail-closed recovery. They predate later atomicity, integrity-trigger, migration-validation and dependency-lockfile changes and do not certify the current head.
- [ ] Full 10/50/100 VU load profile was skipped and remains a separate capacity gate.
- [ ] Implement server-side provider verification and transactional receipt classification/application services; the prepayment endpoint remains disabled.

### Phase C — Receipt and advance services
- Verify provider receipts server-to-server through a provider adapter port.
- Ingest a verified receipt idempotently; bind provider identity, amount, IRR provenance, payer and source attempt.
- Create one customer-advance liability per accepted advance receipt.
- Reject duplicates, amount/currency mismatches, unverified states and conflicting provider identities.
- No commission or technician wallet allocation at this stage.

### Phase D — Invoice snapshot and advance application
- Persist immutable invoice versions; reissues create a new version and preserve the old one.
- Apply only verified available advance to the same invoice snapshot.
- Atomically enforce available balance and invoice due amount under concurrency.
- Keep excess as customer liability; do not choose refund/carry-forward behavior without owner policy.
- Ensure final collection amount is the remaining due after verified payments and applications.

### Phase E — Gross-first settlement and journal
- Record the entire gross invoice amount into settlement clearing first.
- Record each allocation as a separate traceable event using only an approved policy version.
- Build a production chart-of-accounts registry and account resolver; do not accept client-supplied accounts.
- Integrate the V2 envelope with a real D1 batch adapter and a real PostgreSQL transaction adapter only after their contracts and schema are approved.
- Persist journal and outbox atomically; prove replay, conflicting payload, rollback, stale policy/source/account proofs and concurrent updates.

### Phase F — Cancellation and refund
- Separate refund request/attempt from provider-confirmed refund.
- A failed/pending attempt does not reduce confirmed-refund totals.
- Confirmed refunds create immutable evidence and linked compensating journals.
- Cancellation behavior depends on lifecycle state and approved policy; do not invent fees or deadlines.

### Phase G — Legacy reconciliation and cutover
- Keep the existing SQL report read-only.
- Classify legacy prepayment markers, wallet rows and aggregates as verified, contradictory, orphaned or unresolved using row-level source evidence.
- Never treat old wallet rows as a payment receipt.
- Do not rewrite, delete, release or backfill legacy balances without a separately approved reconciliation result and explicit authorization.

### Phase H — Application integration and acceptance
- Replace the simulator with a provider adapter only when explicitly configured for a non-production test environment; production activation remains a separate release decision.
- Update invoice, payment, customer history, technician earnings and admin reconciliation views to consume the same canonical records.
- Add Persian UI copy, IRR-only API/UI contract tests, authorization tests and full customer/technician/admin E2E.
- Run CI, PostgreSQL CI, Wrangler local D1, Docker E2E, security checks, failure injection, duplicate/concurrency and rollback tests on the exact final commit.

## 5. Acceptance checklist

- [ ] One shared integer-IRR contract across API, storage, calculations, Persian UI, reports and exports.
- [ ] Provider-verified immutable receipt model and server-side verification port.
- [ ] Customer advance liability and idempotent receipt-to-advance linkage.
- [ ] Immutable invoice snapshot/version chain.
- [ ] Atomic advance application against the same invoice snapshot.
- [ ] Correct remaining-payable calculation after verified receipts/applications.
- [ ] Gross-first settlement clearing.
- [ ] Policy-version-bound allocations without invented commercial rates.
- [ ] Production chart of accounts and account resolver.
- [ ] Production D1 and PostgreSQL journal/outbox adapters with parity tests.
- [ ] Immutable refund attempts/confirmations and compensating journal.
- [ ] Read-only legacy reconciliation and separately approved cutover.
- [ ] Complete API/UI/E2E acceptance on exact final head.
- [ ] Independent review and release gates.

## 6. Authorization and safety gates

This plan branch may contain source audits, pure domain contracts, tests, documentation and non-production test harnesses within the already approved scope.

The owner explicitly authorized additive Prisma schema and non-production SQLite/D1 + PostgreSQL migration implementation on 2026-12-15. This authorization does not permit applying migrations to production or shared databases. Production/shared-database migration execution and any conversion or reconciliation of historical financial amounts, wallet balances, or legacy prepayment evidence require separate authorization. The BillingCase migration contains only the structural association backfill documented above. Production migrations, production data access, provider activation, payout, refund, money movement, merge and deployment are separate actions and are not authorized by this plan.

**Current implementation state:** Additive receipt/advance schema plus BillingCase identity, SQLite/D1 and PostgreSQL forward migrations, Job-owner resolver, and atomic invoice linkage are implemented on the financial working branch. D1 fixtures cover legacy invoice-linked row association and pre-invoice advance creation followed by later invoice linkage; PostgreSQL tests cover the same pre-invoice lifecycle. The atomic D1 Job-status transition now creates BillingCase, inserts Invoice, and links them in one batch. Direct invoice issuance now also uses a Prisma transaction or D1 batch with a Job status/technician/updatedAt compare-and-set. Database triggers reject cross-customer/cross-case receipt and application links and prevent mutation/deletion of verified financial evidence. Historical checks on `d4bc87b5cfd811574104782f2fa82e599e9a256a` passed before later changes; they do not certify the current head. Vite is now pinned to patched `8.3.7`, with `rolldown@1.2.19` in the regenerated Bun lockfile; the exact current head still requires a fresh audit and full workflow run. The full 10/50/100 VU load profile remains skipped. Legacy prepayment bypasses remain fail-closed across invoice idempotency/race returns, invoice PATCH, job status and nested Job/Service Request read models. Posting V2 is a pure validator/orchestration boundary with test-only D1/PostgreSQL adapters; no production receipt, advance, settlement, journal or refund service/API is connected. **Current release decision:** OPEN / DRAFT / NO-GO. Green CI is test evidence, not production verification or merge approval.


## 7. Pricing and commercial-policy ownership — 2026-12-27

- `PricingRateCard` schema v2 owns only customer-facing service tariffs. `CommercialPolicy` schema v2 owns all commercial/financial policy fields, including tax, commission, discount limits, settlement/withdrawal and annual VIP pricing/benefits. Do not duplicate a field across the two records.
- The admin read projections preserve legacy v1 snapshots in history and expose a tariff-only / policy-only v2 view. No old amount is converted or silently overwritten. Production execution rejects stale v1 records until an authorized administrator saves the normalized v2 record.
- Tax remains preview-only and must fail closed if an enabled policy reaches the invoice engine. VIP remains non-saleable; legacy plan-based checkout routes are disabled until a single annual SKU/entitlement/refund lifecycle is implemented from CommercialPolicy.
- These pricing-boundary changes do not implement settlement journals, customer advances, technician compensation, refunds, payouts, or production payment activation. The gross-first clearing design and all existing authorization gates remain unchanged.


## 8. Customer invoice balance and Zarinpal flow — 2026-12-27

- PR #300 implements a shared BillingCase write fence for advance application and payment-attempt reservation; PR #301 extends the same fence to server-verified callback receipt ingestion before clearing the active attempt and classifying the receipt. Active-attempt exclusion is BillingCase-wide and includes pre-invoice CUSTOMER_ADVANCE attempts with activeInvoiceId=null. Exact-head validation passed all seven workflows; CI reported 174 test files passed / 12 skipped and 1,567 tests passed / 54 skipped. D1/SQLite integration covers advance-then-reserve, stale-balance rejection, active-attempt blocking and rollback.
- PR #301 adds customer-owned balance read and advance-application endpoints, customer invoice UI for gross/verified payments/applied and available advance/remaining due, and connects payment initiation to the Zarinpal Sandbox reservation route rather than the legacy simulator endpoint.
- Zarinpal callback redirects to a customer result page and reopens the exact invoice on return. A verified receipt is explicitly not final settlement and does not mark the invoice paid. An active redirect can be resumed rather than duplicated.
- PR #301 remains Draft pending exact-head CI, PostgreSQL, Cloudflare, security and Docker validation. No real Sandbox transaction has been executed; no Live credentials/provider activation, production migration, merge, deployment, payout, refund or money movement is authorized.
- Next: PostgreSQL concurrency/failure-injection tests across advance application, reservation and callback; external Zarinpal Sandbox round-trip; gross-first clearing and balanced journal/outbox adapters; refund/cancellation and legacy reconciliation; independent financial review.


## 8. Current financial finalization state — 2026-12-29

This section supersedes earlier phase-status statements in this document where the branch/implementation state has since changed. It does not authorize merge, production migration, provider Live activation, payout, refund, deployment or money movement.

### Canonical monetary and commercial ownership

- Every new financial amount, calculation, API field and Persian display is integer IRR only. No Toman conversion or parallel Toman display is allowed.
- Customer tariffs belong only to the versioned IRR PricingRateCard. Approved baseline values and their versioned history remain unchanged.
- Tax, commission, settlement/withdrawal and VIP controls belong only to CommercialPolicy schema v2. PricingRateCard schema v2 excludes those fields; legacy v1 policy fields are retained only in historical snapshots and are not an active compatibility surface or second authority. The `.v1` suffix on the PlatformSetting keys is historical key naming, not the payload schema version.
- Tax is disabled (0 executable tax) pending legal classification, taxable base and invoice-scope approval. The draft 10% preview default is not an approved tax rate.
- Commission is disabled. Draft 12% passenger / 10% heavy values are preview/configuration candidates, not an approved deduction or technician/platform entitlement.
- Settlement and withdrawals remain disabled. Draft dispute/payout/minimum/maximum values are not authorization to release funds.
- The owner-approved annual VIP reference baseline remains 18,000,000 IRR passenger / 60,000,000 IRR heavy, four periodic visits/year, visit/inspection only. VIP sales and entitlements remain disabled.
- Manual discount cap is 10% with reason and audit requirements, but executable discounting remains disabled until its workflow is implemented and approved.
- Extra-distance charges remain disabled until the owner approves the measurement method or a verified routing provider is integrated.
- Technician compensation is separate from customer tariffs and from the technician wallet subledger. No technician earnings or payout may be inferred from gross invoice totals.

### Gross-first accounting sequence

The implementation candidate is `feat/financial-gross-first-settlement`, stacked after the #305 route bridge. Its balanced control-account sequence is:

1. Invoice issue: Dr CUSTOMER_RECEIVABLES / Cr INVOICE_GROSS_CONTROL.
2. Verified invoice receipt: Dr PAYMENT_GATEWAY_CLEARING / Cr CUSTOMER_RECEIVABLES.
3. Verified customer advance receipt: Dr PAYMENT_GATEWAY_CLEARING / Cr CUSTOMER_ADVANCE_LIABILITY.
4. Same-BillingCase advance application: Dr CUSTOMER_ADVANCE_LIABILITY / Cr CUSTOMER_RECEIVABLES.
5. When canonical amount due reaches exactly zero: Dr INVOICE_GROSS_CONTROL / Cr INVOICE_SETTLEMENT_CLEARING for the full immutable invoice gross, once.
6. Only after step 5 may separate allocation journals be created under an immutable, owner-approved policy version.

This prevents partial receipts or advance applications from being credited to settlement clearing individually and then double-counted by a second gross posting. Unapplied advance remains customer liability. Gateway clearing remains a separate provider-receivable asset until independently confirmed provider/bank settlement.

### Remaining release blockers

- Exact-head tests and migration parity for the new gross-first branch.
- Explicit registry/account provisioning approval and a tested controlled activation workflow.
- Durable Outbox dispatcher/consumer with leases, bounded retry, dead-letter, idempotency and crash recovery.
- Owner-approved tax, commission, beneficiary, parts reimbursement, rounding and settlement/withdrawal rules before any allocation/payout.
- Cancellation, invoice void/reissue, refund attempt/confirmation, customer credit disposition and compensating journals.
- Historical payment/prepayment/parts/invoice/insurance/discount/referral reconciliation and cutover.
- Zarinpal Sandbox external round-trip and independent financial sign-off.

No Production account chart has been activated and no real money movement has occurred.


## 9. Durable Outbox delivery and release controls — 2026-12-29

The child candidate `feat/financial-ledger-outbox-dispatcher` implements a shared Prisma Outbox dispatcher for D1 and PostgreSQL. It claims `LEDGER_JOURNAL_POSTED` events with compare-and-set leases, verifies payload digest and journal identity, records an immutable idempotent consumer receipt, retries transient failures with bounded exponential backoff and moves permanent/max-attempt failures to DEAD. A one-minute Cloudflare Cron Worker calls a secret-protected internal endpoint.

This consumer is audit-only. It does not perform payout, refund, provider settlement, tax or commission allocation. Worker deployment is still pending app/Worker secrets, a real staging origin, migration validation and exact-head checks. A durable source-posting task queue is now added in the next child candidate; see §10. Legacy source records created before task insertion still require a separately reviewed historical backfill.


## 10. Automatic source-to-ledger recovery — 2026-12-29

PR #309 (`feat/financial-source-posting-task-queue-rebased`) adds a durable task record in the same transaction as each new source event:

- Invoice issuance enqueues the issue journal and full-gross settlement task.
- Server-verified Zarinpal invoice/advance receipts enqueue their corresponding clearing task.
- Same-BillingCase advance applications enqueue their liability-to-receivable task.
- The dispatcher uses the existing immutable source builders and exact source keys; it never calculates allocations or invents account destinations.
- The invoice gross-settlement task waits until the canonical amount due is zero and all receipt/application journals are confirmed POSTED. A not-ready state is deferred 15 minutes without consuming a retry attempt.
- The dispatcher verifies the posted journal's source identity, event type, IRR currency and exact balanced amount before acknowledging the task. The Outbox dispatcher then handles the journal event.
- Leases, retry, dead-letter and idempotent replay cover process crashes between source commit, journal commit and task acknowledgement.

This closes automatic recovery for newly created invoices, verified receipts and advance applications once the migrations and Worker are deployed. It does not backfill legacy source rows. Refunds/cancellations, approved allocation policy, historical reconciliation and external Sandbox verification remain separate release gates. PR #309 is Draft and has not been merged or deployed.

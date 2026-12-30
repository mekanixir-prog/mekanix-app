# Financial PR Overlap Reconciliation

**Current financial working branch:** `fix/financial-payout-ledger-release-gate` (child of `feat/financial-source-posting-task-queue-rebased`)  
**Current review stack:** PR #309 (Draft; stacked on gross-first PR #306) → PR #310 (Draft; stacked on #309) → PR #311 (Draft; test-only child of #310)  
**Baseline integration PR:** #292 (Draft; targets `main`)  
**Last reviewed:** 2026-12-29  
**Purpose:** Record the financial PR stack, overlap resolution and superseded candidates. For current implementation/release status, see `docs/FINANCIAL_LEDGER_IMPLEMENTATION_STATUS.md`.

## 1. PR topology

The financial/security application work is stacked rather than a set of independent branches merged in parallel:

```
Release-candidate branch
  └─ PR #246 — IRR-only monetary inputs and display
       └─ PR #259 — commercial-policy invoice snapshot + sensitive-mutation audit
            └─ PR #288 — legacy prepayment containment
                 └─ PR #291 — additive receipts/advances + posting contracts
                      └─ PR #292 — BillingCase identity and pre-invoice advance correction
```

PR #219 and #220 were already merged into the release-candidate line before PR #246 was based on it. PR #151 was merged into the earlier editable-rate-card line; its payout-ledger guard code was separately verified present in the selected release-candidate tree. PR #289 and #290 are closed, unmerged intermediate attempts and are not used as bases.

This topology means same-file changes in the stacked PRs are not, by themselves, merge conflicts. The later branch is based on the earlier branch's resulting tree. The risk to audit is whether later edits accidentally removed or contradicted earlier behavior.

## 2. Verified overlapping files and current state

| Overlap | Earlier/later scope | Current-tree verification | Reconciliation |
|---|---|---|---|
| `prisma/schema.prisma` | #151 payout ledger comment; #220 VIP gateway snapshot and PaymentOutboxEvent; #259 invoice commercial-policy snapshot; #291 receipt/advance models; #292 BillingCase | Current schema retains the payout ledger model, PaymentOutboxEvent, commercial-policy invoice snapshot fields, receipt/advance models, and adds BillingCase with optional invoice link | Integrated in one schema; Prisma generation and PostgreSQL migration CI are the validation gates |
| `.github/workflows/postgresql-ci.yml` | #219 read-only provenance inventory; #220 PostgreSQL migration coverage; #259 branch trigger; #291 schema/constraint checks; #292 new BillingCase migration tests | Current workflow deploys the PostgreSQL migration track and runs provenance inventory, schema assertions, and receipt/advance behavioral tests | One combined workflow; previous PostgreSQL CI passed before the latest migration-validation hardening; latest exact-head run remains a gate |
| `.github/workflows/docker-e2e.yml` | #220 and #259 workflow changes | Current file is one inherited workflow in the stacked branch | No parallel merge is required; exact-head Docker E2E remains a gate |
| `src/app/admin-panel/commercial-policy/page.tsx` | #246 IRR-only UI; #259 commercial-policy preview | Current page retains the commercial-policy interface and IRR monetary contract | Currency/display contract is preserved; full UI E2E remains a gate |
| `src/lib/pricing-rate-card.ts` | #151 supported asset classes; #246 IRR-only rate-card display | Current file excludes unsupported `OTHER` asset class and declares display currency as IRR | Both changes coexist; no overwrite was needed |
| `src/app/api/invoices/route.ts` | #259 commercial-policy snapshot; #288 legacy-prepay guard; #292 BillingCase link | Current route retains commercial-policy snapshot, legacy-prepay reconciliation guard and idempotent invoice race handling. Direct Invoice creation now calls a shared atomic writer that commits Invoice + BillingCase together (Prisma transaction or D1 batch). | Semantic lifecycle mismatch and the separate-write failure window are corrected; exact-head CI must validate the new transaction path. |
| `src/app/api/jobs/[id]/status/route.ts` + `src/lib/job-status-atomic.ts` | #259 invoice snapshot; #288 legacy-prepay guard; #292 atomic BillingCase/invoice link | Current status route retains the prepay guard; atomic Prisma and D1 invoice paths now create/link BillingCase with the invoice | D1 uses one batch; Prisma uses one transaction |
| `tests/unit/payment-wallet-audit.test.ts` | #220 VIP gateway snapshot guard; #288 legacy prepayment guard | Both the legacy VIP snapshot guard and legacy-prepayment payment guard are present | Test coverage retained in one file |
| `bun.lock` | #246 dependency refresh; #288 later lockfile refresh | Current lockfile is the final lockfile from the selected stack, not a copied stale intermediate lockfile | Frozen install and audit checks are required on exact head |

## 3. Actual semantic conflict found and correction

The original #291 schema required `PaymentReceipt.invoiceId` and `CustomerAdvance.invoiceId`. However, the application issues an invoice only after diagnosis/estimate approval, while inspection/travel advance is intended before that point. A pre-invoice advance therefore had no valid invoice foreign key.

This was not a Git conflict marker or a textual merge conflict; it was a cross-PR/domain-model contradiction.

PR #292 corrects it by:
- adding one stable `BillingCase` per Job, owned by the Job's ServiceRequest customer;
- making `BillingCase.invoiceId` nullable and unique, linked only when the final invoice exists;
- requiring `billingCaseId` on PaymentReceipt and CustomerAdvance; only PaymentReceipt retains nullable invoiceId for the pre-invoice advance, while CustomerAdvance has no duplicate invoice link;
- preserving legacy invoice-linked receipt/advance rows through a forward migration;
- failing the migration if legacy evidence cannot be copied or if receipt/advance customer/invoice ownership is inconsistent;
- linking both direct invoice issuance and atomic Prisma/D1 status-transition invoice issuance to the same BillingCase, with the direct route now using one atomic transaction/batch;
- keeping the prepayment API disabled until trusted provider verification and transactional receipt/application services exist.

## 4. Important scope boundaries

- PR #219 is a read-only provenance inventory, not operational reconciliation.
- PR #220 is a VIP-specific idempotent outbox/simulator change, not the general invoice/prepay/settlement chain.
- PR #151's payout-ledger work does not establish a complete gross-first settlement journal.
- PR #288 is containment for unsafe legacy prepayment, not the final advance lifecycle.
- PR #291 is a persistence/contracts foundation, not a complete provider verification, advance application, settlement, refund or ledger API implementation.
- PR #292 fixes the BillingCase identity mismatch and closes the direct invoice/case partial-commit window, but does not complete Phases C–H of the financial core.

## 5. Release status

**NO-GO / DRAFT.** No PR in this chain is approved for merge or deployment by this audit. No production migration, provider activation, payout, refund, or money movement was performed.

Release requires exact-head green CI, D1 and PostgreSQL migration/constraint tests, atomicity/concurrency tests, all API/UI/E2E paths, independent review, and separate authorization for production operations.


## 6. 2026-12-26 — Consolidated child PR integration

The four open child PRs were reviewed against the same #292 parent tree and combined into the #292 candidate using one non-force, multi-parent integration commit. Their branch heads are included as additional parents so their changes remain traceable in Git history.

| PR | Branch | Files | Exact-head checks | Decision |
|---|---|---:|---|---|
| #294 | `security/otp-no-store-consolidated` | 8 | 8/8 success | Integrated into #292 |
| #295 | `fix/care-no-store-consolidated` | 8 | 10/10 success | Integrated into #292 |
| #296 | `security/private-api-no-store-followup` | 66 | 8/8 success | Integrated into #292 |
| #297 | `feat/zarinpal-payment-attempt-foundation` | 21 | CI 1,487 passed / 0 failed / 54 skipped; PostgreSQL 1,541 passed / 0 failed / 0 skipped; Production Readiness, Cloudflare, CodeQL, Secret Scan and Docker E2E success | Integrated into #292; sandbox transaction remains untested |

Only one file overlapped across child PRs: `docs/MEKANIX_SOURCE_OF_TRUTH.md` (#296 and #297). The merged document preserves #297's PaymentAttempt/receipt contract and incorporates the updated security coverage from #296. No application-source file conflict was found among the four child PRs.

The #297 Docker run passed browser E2E, HTTP business flow, k6 smoke (420 requests, 0 failed, p95 9.4ms), ZAP (four informational alerts only; no Low/Medium/High alerts), and PostgreSQL outage/fail-closed recovery. The full 10/50/100 VU profile was skipped on #297 by workflow condition and is required on the integrated #292 candidate.

**Release status remains NO-GO / DRAFT.** The integration commit is a child of #292's existing head and does not touch `main`. Exact-head CI, PostgreSQL, Cloudflare, security and full-load validation must pass on the new #292 head. No production migration, provider Live activation, real payment, payout, refund or money movement was performed.


## 7. 2026-12-26 — Exact-head review and next financial gates

**Current PR:** #292, Draft, `feat/financial-billing-case-phase-c` → `main`.  
**Reviewed head at snapshot:** `7d3c2ed7cdd2ac17f82c325729649dbee20295bd`.

### PR disposition

- Only PR #292 is currently open in this repository.
- #294–#297 are closed as merged into the #292 integration branch, not into `main`.
- #246 (IRR contract), #259 (admin mutation audit), #288 (legacy prepayment containment), and #291 (receipt/advance + posting foundation) are closed unmerged intermediate stack stages. Their resulting changes are represented in the #292 candidate; do not cherry-pick or reopen them independently.
- #289/#290 are superseded financial-core attempts and are not merge candidates.
- #268 is a design-contract predecessor; its settlement/refund decisions are retained in the current canonical contract documents.
- #279–#282 are intermediate Posting Envelope V2 validation/orchestration experiments. The current #292 tree contains the pure V2 contract and orchestration boundary, but not a production D1/PostgreSQL journal adapter.

### Exact-head CI snapshot

At the reviewed SHA:
- CI, TypeScript/lint/test, production-readiness, dependency audit, secret scan, Cloudflare build, and PostgreSQL migration/build passed.
- Docker E2E was still running its full 10/50/100 VU k6 profile; do not reuse the previous SHA's load results as exact-head evidence.
- The previous integrated SHA `1e3aba772d745dcce354dd0775b3c35c1d7a465f` completed full 10/50/100 VU load, ZAP baseline and PostgreSQL outage/recovery successfully. Re-run results are required for the reviewed head.
- CodeQL analysis itself completed successfully, but the PR security gate still reported one High alert. The diagnostic output shows open CodeQL alerts:
  - `js/insufficient-password-hash` in `src/app/api/admin-panel/auth/login/route.ts`. On `main`, the reported line hashes the login identifier (username/email) with SHA-256; on the candidate, it is the HMAC-based `createAdminAccountRateLimitKey(identifier, secret)` call. The actual password is separately verified by `bcrypt.compare` in `verifyPassword`. This appears to be a taint-flow/line-mapping false positive, but it is not dismissed; obtain an independent CodeQL trace review and clear the PR gate.
  - `js/file-system-race` in `scripts/build-cloudflare.mjs` on `main` is a pre-existing High alert. The candidate already changes the manifest patcher to open once, use the same file descriptor for read/write, and request `O_NOFOLLOW` where supported. Confirm the CodeQL alert is resolved on the candidate and separately track any remaining mainline finding.
- No alert was dismissed or security gate bypassed.

### Financial logic review — accepted invariants and incomplete lifecycle

The candidate preserves these non-negotiable rules:
1. All monetary values and persisted financial records use integer IRR with verified provenance; never convert to toman or floating-point amounts.
2. Customer payment is collected against server-derived invoice amounts and trusted ownership/BillingCase identity.
3. A verified pre-invoice advance is a customer liability, not technician income, platform revenue or commission.
4. An advance can be consumed only against the final invoice under the same BillingCase, with append-only idempotent application evidence.
5. The gross invoice settlement must be recorded first into the settlement/clearing account; commissions, tax and beneficiary shares are separate subsequent postings under an explicitly approved immutable policy version.
6. No receipt/callback alone may mark an invoice paid, activate VIP, credit a wallet, create technician earnings, release escrow, or trigger payout/refund.

Current implementation is still a guarded foundation, not a complete settlement product:
- Zarinpal is Sandbox-only; the attempt and verified receipt are evidence records. No real Sandbox round-trip has been certified yet.
- Invoice initiation fails closed when legacy payments, receipts, advances or applications make the due balance ambiguous; a transactional amount-due service is still required.
- The legacy prepay endpoint remains disabled.
- BillingCase and receipt/advance persistence and pure Posting Envelope V2 validation/orchestration exist, but the production journal/outbox persistence adapters, gross-first allocation workflow, approved chart/policy registry, refund/cancellation execution, and legacy reconciliation/cutover are not complete.
- No real payment, provider Live activation, production migration, payout, refund, or deployment has been performed.

### Required next sequence

1. Finish exact-head Docker E2E (full k6 profile, ZAP and PostgreSQL outage/recovery) and resolve/triage CodeQL High without suppressions or gate bypass.
2. Independently review the Zarinpal verification and receipt transaction paths, BillingCase ownership, idempotency, and D1/PostgreSQL parity.
3. Implement a transactionally consistent amount-due and advance-application service; keep prepay blocked until it is complete.
4. Implement the approved gross-first settlement posting flow: gross receipt into settlement/clearing first, then separately balanced allocation journals under a versioned owner-approved policy.
5. Implement concrete D1 and PostgreSQL journal/outbox adapters with same-key replay/conflict, failure-injection and concurrency parity tests.
6. Implement cancellation/refund/credit disposition and legacy payment/prepay reconciliation.
7. Run real Zarinpal Sandbox request → callback → server verification → persisted receipt → invoice/advance application round-trip using sandbox credentials; this is still not Production Live.
8. Only after independent financial review and exact final-head gates pass, prepare a separate merge approval for #292. No automatic merge or production operation is authorized.

**Decision: #292 remains Draft / NO-GO for merge to main.**


## 8. Production ledger persistence phase — 2026-12-28

- PR #302: PostgreSQL concurrency and production BillingCase-service test coverage. Its exact head passed CI, PostgreSQL CI, Docker E2E, Production Readiness, CodeQL and Secret Scan.
- PR #303: Draft production ledger schema and atomic persistence adapters. Its base was retargeted to PR #302's test branch; the #302 PostgreSQL concurrency test files are inherited and are not duplicated in the #303 diff. #302 remains a separate test-only review item.
- New schema: LedgerAccount, LedgerJournal, LedgerJournalLine, LedgerOutboxEvent, FinancialPostingGuardRevision.
- New adapters: src/lib/finance/posting-envelope-v2-persistence.ts, with separate Prisma/PostgreSQL and D1 batch implementations.
- No account chart or allocation policy is seeded. The adapters require active account rows and current guard revisions. PR #304 later adds server-side allowlists and source builders with guard-revision provisioning, but a controlled admin registry/account-provisioning lifecycle is still absent.
- PostgreSQL adapter tests cover posting, exact replay, same-key conflict, stale guard rejection, posted evidence immutability and mutable delivery state. D1 production-adapter local harness passed on PR #303's exact head, including replay, conflict, stale guard and outbox-failure rollback.
- At the #303 head, no payment route invoked the journal writer. No production migration, provider activation, payout, refund, settlement allocation or money movement occurred.

**Current decision:** PR #292 remains Draft / NO-GO for merge to main. PR #303 passed all 7 exact-head workflows and its local-D1 production-adapter harness, but is still not production-ready: system accounts are unseeded, controlled registry provisioning is absent, gross invoice issuance is not posted to settlement clearing, and the Outbox consumer/recovery worker is missing. The original gross-first and same-BillingCase advance invariants remain unchanged.


## 9. Source-backed clearing events — PR #304 head before route integration

- PR #304 adds verified-source builders for Zarinpal invoice receipts, Zarinpal customer-advance receipts and same-BillingCase advance applications.
- The three entries post verified receipt/application amounts: invoice receipt and applied advance credit INVOICE_SETTLEMENT_CLEARING; unapplied advance remains CUSTOMER_ADVANCE_LIABILITY. They do not yet post the full invoice gross at invoice issuance. No allocations or beneficiary shares are posted.
- Builders validate verified receipt evidence, payment attempt status, classification rows, BillingCase identity, advance application/refund totals and canonical invoice amount-due projection.
- Account normal-side is immutable. System account rows are not seeded/activated. At the #304 head, no payment callback or advance route was connected; #305 adds those route bridges.
- All 7 workflows, including Docker E2E, passed on #304's exact head `792525807da136b99e8bd6f997424b220a864a9a`. The route bridge is reviewed separately in §10.


## 10. Route-to-ledger bridge — PR #305

- PR #305 is stacked on PR #304 and connects the verified receipt and advance-application source builders to the Zarinpal callback and same-BillingCase advance-application route. The invoice-issuance route remains unconnected.
- Zarinpal callback persists a server-verified receipt, posts its policy-neutral gross-clearing journal, and retries the journal post on duplicate callbacks for an already-verified receipt.
- Advance application route posts all immutable applications for the same BillingCase. Retries replay prior journals idempotently and return `LEDGER_POSTING_PENDING` (503) if any journal remains blocked.
- A durable receipt is not downgraded because a journal post is blocked; provider verification and ledger posting remain separate states.
- The journal adapter persists `LEDGER_JOURNAL_POSTED` outbox evidence atomically with the journal. A separate consumer/automatic retry worker, account provisioning, gross invoice-issuance posting, allocation policy, refund lifecycle and historical reconciliation remain open. The callback/advance retry is request-driven, not a durable background recovery queue.
- No account rows are seeded or activated; no production migration, deployment, payout, refund or money movement occurred.


## 11. Gross-first accounting completion candidate — 2026-12-29

A separate branch `feat/financial-gross-first-settlement` was created from the #305 head to avoid editing the already-reviewed #303–#305 PRs. It implements the next missing accounting boundary rather than creating another overlapping edit to those PRs.

- Invoice issue: debit CUSTOMER_RECEIVABLES / credit INVOICE_GROSS_CONTROL.
- Invoice receipt: debit PAYMENT_GATEWAY_CLEARING / credit CUSTOMER_RECEIVABLES.
- Customer advance receipt: debit PAYMENT_GATEWAY_CLEARING / credit CUSTOMER_ADVANCE_LIABILITY.
- Same-case advance application: debit CUSTOMER_ADVANCE_LIABILITY / credit CUSTOMER_RECEIVABLES.
- Full gross settlement: debit INVOICE_GROSS_CONTROL / credit INVOICE_SETTLEMENT_CLEARING, only when the canonical amount-due projection is zero and the invoice-issuance journal is already POSTED.

This avoids the duplicate-credit risk of sending each receipt/application directly to settlement clearing and then posting the invoice gross a second time. The gross-clearing event uses one deterministic invoice-scoped source key and is safe under concurrent callbacks/retries through the existing V2 posting adapter.

Invoice financial snapshot fields are locked after issue by separate SQLite/D1 and PostgreSQL triggers. The account/event/policy/outbox registries are now explicit prerequisites; runtime code no longer self-approves missing or changed registry rows. The new provisioning script defaults to SUSPENDED and cannot activate without an explicit environment gate.

The branch remains a Draft candidate until all exact-head workflows, migration parity and integration tests pass. No merge or Production operation is authorized.


## 11. Atomic source-posting task queue — 2026-12-29

- PR #309 (`feat/financial-source-posting-task-queue-rebased`) is the conflict-free stacked candidate based directly on #306. It includes the #307 Outbox dispatcher work plus the source-posting task queue. The earlier overlapping candidate #308 and subset PR #307 were closed as superseded; no code was merged from either.
- It adds `FinancialPostingTask` and separate D1/SQLite + PostgreSQL migrations. The task source identity is immutable, deletion is prohibited, and a POSTED task cannot be reopened or reassigned.
- Invoice issuance, verified Zarinpal receipt ingestion and same-BillingCase advance application enqueue their source tasks in the same source transaction/batch.
- The task dispatcher invokes the existing source builders, verifies the resulting exact balanced IRR journal and acknowledges only after that journal is POSTED. Gross settlement tasks wait until the canonical amount due is zero and all source journals are posted.
- The scheduled endpoint runs source tasks before Outbox delivery, providing automatic background recovery for newly created source rows.
- Legacy source rows pre-dating task insertion still require a separately reviewed backfill. Refund/cancellation tasks and owner-approved allocation policies remain outside this candidate.
- PR #309 remains Draft. At the 2026-12-29 review, CI, Production Readiness, PostgreSQL CI, Cloudflare Build, CodeQL and Secret Scan were green; Docker E2E was still running. D1 task immutability harness and PostgreSQL migration/tests passed. Staging dispatch/recovery and independent financial sign-off remain required. No merge or deployment has occurred.


## 7. 2026-12-29 — Legacy payout release gate

PR #310 is a narrow safety child of #309. It does not duplicate ledger posting or settlement implementation. The existing withdrawal admin route and its Prisma/D1 helper previously allowed an approved withdrawal to transition to `PAID` by writing only legacy WalletTransaction/WalletLedger projections, without an approved general-ledger payout journal and bank reconciliation.

PR #310 now:
- returns HTTP 409 / `WITHDRAWAL_LEDGER_SETTLEMENT_NOT_READY` for admin attempts to mark a withdrawal PAID;
- blocks the same action inside both Prisma and D1 atomic helpers, so a future internal caller cannot bypass the route;
- preserves approval and rejection/reversal-of-reserved-balance behavior;
- tests that no withdrawal status, wallet aggregate, WalletTransaction or WalletLedger row is mutated by a PAID attempt.

Exact PR #310 code head `0aff4e8b76b37d37ec77c24b4d7b93f9720ca8a` passed 7/7 workflows. This gate remains until a separate reviewed payout journal, beneficiary/allocation policy and bank reconciliation implementation is complete.


## 8. 2026-12-30 — Live PR reconciliation

The live open-PR list was checked against GitHub metadata. The active stack is strictly linear:

`#292 → #298 → #299 → #300 → #301 → #302 → #303 → #304 → #305 → #306 → #309 → #310 → #311`.

For each child PR, its base SHA exactly equals the previous PR head SHA. GitHub currently reports `mergeable=true` for every open PR in this chain. The repeated file paths across adjacent PRs are therefore incremental edits in a single dependency chain, not separate parallel implementations. Review each PR's incremental diff against its declared parent; never merge a child directly to `main` ahead of its parents.

Determinations:
- #294 and #295 were merged into the #292 branch on 2026-12-26 (merge commit `1e3aba772d745dcce354dd0775b3c35c1d7a465f`). They are already included in the consolidated candidate and are not separate open merge work.
- #307 and #308 are closed without merge and superseded by #309. Do not reopen, cherry-pick or repeat their implementation.
- #303 inherits the PostgreSQL BillingCase concurrency tests from #302; those test files were removed from the #303 incremental diff. This previously identified exact duplicate is resolved.
- #310 is a narrow child of #309. It blocks the legacy withdrawal `PAID` transition until the payout has a general-ledger journal and bank reconciliation. It does not duplicate or replace gross-first settlement, source posting or Outbox work.
- #311 is a safety child of #310. It removes the hard-coded 12-hour legacy PREPAY hold write and GET-triggered release fallback (historical PREPAY rows remain untouched), and aligns the three CARE booking persistence fixtures with the no-executable-tax rule and `rate-card-1`. It changes no schema or migrations and does not duplicate the payout gate.

Validation evidence:
- #292: 8/8 workflows successful.
- #298–#301: 7/7 workflows successful for each exact head.
- #302: 6/6 workflows successful.
- #303–#306: 7/7 workflows successful for each exact head.
- #309: 7/7 workflows successful on its code-bearing head.
- #310: 10/10 check runs successful on code head `0aff4e8b76b37d37ec77c24b4d7b93f9720ca8a0`; subsequent commits in #310 are documentation-only.

All PRs #292, #298–#306, #309, #310 and #311 remain Open / Draft / unmerged. Mergeability is not approval to merge. No production migration, deployment, provider Live activation, real collection, refund, payout or movement of funds is authorized by this reconciliation.

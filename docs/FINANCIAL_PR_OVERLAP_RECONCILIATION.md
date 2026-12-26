# Financial PR Overlap Reconciliation

**Working branch:** `feat/financial-billing-case-phase-c`  
**Review PR:** #292 (Draft, targets `main`; financial/security integration candidate)  
**Purpose:** Record which previously overlapping PR changes coexist in the current integrated tree, distinguish file overlap from semantic conflict, and track the actual correction.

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

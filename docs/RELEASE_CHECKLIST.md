> **Historical snapshot — superseded on 2026-11-24.** This document records an earlier release state and must not be used as the current Go/No-Go decision. The authoritative current status is [`docs/RELEASE_GATE_CURRENT.md`](RELEASE_GATE_CURRENT.md) and PR #186. Current decision: **NO-GO for merge to main and public production** until the exact-head checks, independent review, financial provenance, provider, remote D1, backup/restore, rollback and operational gates are evidenced.

# MEKANIX — Release Checklist

**Status date:** 2026-11-07  
**Current main baseline:** `10080473dd6b87ec725a5c6c22803f5d5d872342`  
**Open release candidate:** PR #137 — `feat/admin-editable-irr-rate-card` (not merged)  
**Release decision:** <strong>NO-GO</strong> — CI is green on the current pricing candidate, but state-machine authorization, financial read masking, legacy provenance, payment lifecycle, commercial approval and isolated staging remain incomplete.

**PR #137 status:** Draft (2026-11-07). It was returned to Draft after review found that customer approval can be combined with an arbitrary job status, non-Boolean approval values are coerced to `true`, and invoice/wallet read paths still lack complete provenance masking. All seven required workflows passed on exact PR head `92eb29b255946c5a3ffa6374ce47bd0d52f253f9`; this does not override the review blockers.

This replaces the historical checklist snapshots from October. Do not use old “Release Candidate — all checks passed” or old staging/load-test claims as current release evidence.

## 1. Work to finish now — no production services required

### Code and business flows
- [x] Merge PR #67 — bind VIP activation to the exact verified VIP payment record.
- [x] Merge PR #68 — validate CARE extra-cost values and Finding ownership.
- [x] Merge PR #69 — secure and atomically assign service requests.
- [x] Merge PR #70 — make CARE approval/rejection transitions atomic.
- [x] Merge PR #79 — atomically create CARE extra proposals on current main.
- [x] PR #65 — escrow release worker validation merged as `97d50eb000e39e087eaea6403b23f9fe262b9d76`. The CI/local D1 scheduled-event test passed on its reviewed head. Remote Cloudflare D1 staging and Cron observation remain pre-launch gates before enabling the production schedule.
- [x] PR #80 — merged after all five workflows passed; invoice issuance is idempotent, tax/pricing inputs are validated, and DRAFT→SENT is compare-and-set.
- [x] PR #66 — provider adapter hardening merged as `36b05650d011b60ace35f0751921c941de3f24a1`. All five required workflows passed on exact PR head `f320fd726fcbcc12add6ae8d2cbca14dccf4dbad`; post-merge CI on the merge commit is being revalidated. Adapters remain sandbox-only and disconnected from production payment routes.
- [x] PRs #71/#73 closed; safe bank-only and D1 rollback work from #71 was ported to current-main PR #129; #73's USD/decimal policy was not ported.
- [ ] Complete the authoritative payment attempt → provider verification → invoice/VIP/prepay fulfillment lifecycle in issue #24.
- [ ] Add invoice settlement → commission → technician pending-wallet credit → RELEASE ledger flow. Current invoice simulator does not create technician earnings.
- [x] Owner approved canonical integer IRR accounting/storage. The former Toman-only presentation rule from Issue #81 was superseded by the 2026-12-05 owner decision; all Persian display/input now uses IRR.
- [x] PR #75 — merged integer-IRR validation, safe arithmetic, explicit ratio rounding, and signed ledger-delta helpers as `38cd3db63bc5c0389f608a3541146c5bdc43ec9b`. These primitives are not yet wired through legacy records or the complete payment/settlement lifecycle.
- [x] PR #101 — merged non-destructive demo-seed protections as `5c191f7efdea278611a9a65f39d481072ed37189`; all five required PR workflows passed on the exact reviewed head. Subsequent full main-branch CI passed on `abf7f849c70d90580f08aa84a74fc7f93d1b9acf`.
- [x] PR #103 — merged `formatTomanFromIrr` as `406f72b9c726e4d305ccfffc11ca9f6f01c5d50d`; exact 10:1 IRR→Toman presentation, signed values, locale-aware digits/separators, and validation tests. Helper-only; no legacy data conversion or UI call-site rollout.
- [ ] Reconcile historical money-unit provenance under the approved integer-IRR contract; approve tax/commission rounding and commercial rate cards in #99; implement a reviewed, non-destructive migration plan in #81.
- [ ] Complete invoice, wallet, withdrawal, payout, and callback replay/concurrency tests across SQLite/D1 and PostgreSQL.
- [ ] Complete end-to-end customer, technician, admin, CARE, warranty, refund/recovery, and notification scenarios.
- [ ] Complete final authorization/IDOR/BOLA review for every write route and admin action.
- [ ] Run performance/load tests and security scanning against a release-candidate build; record exact commit and reports.
- [ ] Verify backup creation, restore, integrity, and rollback procedure in an isolated environment.
- [ ] Reconcile environment variable schema, production Docker/Worker build, health/readiness, logging, monitoring, and operational runbooks.
- [ ] Produce a Release Candidate with all applicable CI/security/build workflows green on the exact same commit; require the always-on PR checks and record path-filtered Cloudflare/dependency checks where applicable.


### PR #137 — editable IRR rate card and customer quote

- [x] Separate fixed-fee schedules implemented for supported foreign passenger vehicles and heavy machinery; unsupported asset classes fail closed.
- [x] Admin rate-card editor, optimistic versioning, history, and server validation implemented. Every rate-change attempt is audited before the setting write; if audit persistence fails, the save is blocked with HTTP 503. Persisted money values and admin tariff entry are integer IRR.
- [x] Production pricing remains disabled until explicit owner approval through `MEKANIX_PRICING_IRR_APPROVED=true`; saving a proposed card does not activate it.
- [x] CARE customer preview requests a server-calculated quote from the same rate-card engine, formats verified IRR as Rial, and pins the quote version when booking. API schema now requires that version; omitting it cannot bypass the stale-quote guard.
- [x] Legacy hardcoded CARE preview amounts, the unapproved 9% tax display, and unsupported six-month warranty promises removed from the reviewed booking/invoice copy. VIP copy now describes periodic visits only; repairs and parts are excluded.
- [x] Ambiguous CARE service types are rejected instead of silently falling back to diagnostic pricing.
- [x] Admin rate-card writes compare-and-set against the original row read; concurrent admin updates return 409 rather than overwriting each other, with a regression test.
- [x] Feature branch synchronized with `main`; zero commits behind.
- [ ] Make `customerApproved` accept Boolean values only; reject strings/numbers instead of coercing with `Boolean(value)`.
- [ ] Prevent customer approval requests from changing `status`; enforce role-specific state transitions in both the route and atomic Prisma/D1 writer.
- [ ] Add provenance masking to `GET /api/invoices` including nested payment/parts, and to wallet/withdrawal reads; PR #136 is still Draft and diverged from current main.
- [ ] Make `serviceCode` required in the pricing-engine contract; remove the legacy diagnostic fallback or prove every remaining caller is explicit.
- [x] All seven required workflows passed on exact final PR head `92eb29b255946c5a3ffa6374ce47bd0d52f253f9` (CI `42337964172`, Production readiness `42337964175`, Docker E2E `42337964188`, PostgreSQL CI `42337964200`, Cloudflare Build `42337964205`, CodeQL `42337964192`, Secret Scan `42337964182`). The validated code-tree SHA is `0b6b319b040031f4d68d0dcda2965a3fd0cb39bd`; the synchronization merge commit is `a00017bc86896630e26f39045da8bf8d3b50b703`. The PR is now Draft because code-review blockers remain.
- [ ] Owner must review and explicitly approve the actual passenger/heavy rate values. Heavy-equipment estimates still require regional technician/supplier sampling.
- [ ] Fix customer approval route/atomic state-machine authorization before merging PR #137; review references: `5810169420`, `5810173066`.
- [ ] Complete invoice/wallet provenance masking before any financial read path is enabled; review reference: `5810161985`.

- [ ] Approve or replace the current extra-distance estimation method (Haversine × 1.3); it is not a navigation-provider route measurement.
- [ ] Review the full PR diff and both provider migration tracks before merge. PR #137 remains open and unmerged.

### Recently merged security work

- PR #90: `802e91de00c148c7d7981a68702fe873e181ace9`.
- PR #92: `135db9a0ea9a57ea4fe2c5d5662adf1e5260cde6`.
- PR #94: `8bab4c9e3dfc99cb07323d432c6b9ce0076130a3`.
- PR #95: `7eb870bb6e494c6973d17a64b55f28d11c7eba0e`.
- PR #98: `5c3f2789ababbde68543d86934996636f5726fe7`.
- PR #101: `5c191f7efdea278611a9a65f39d481072ed37189` — demo seed and auto-seed safety.
- PR #103: `406f72b9c726e4d305ccfffc11ca9f6f01c5d50d` — verified-IRR Toman presentation helper.


### Repository merge governance — current check

- [ ] Enable the existing `main` ruleset. The ruleset exists but GitHub currently reports `enforcement: disabled`; the `main` branch is not protected and has no required status checks.
- [ ] Configure required checks to match workflow triggers. Path-filtered workflows must not be required unconditionally unless their trigger policy is changed.
- [ ] Keep the single-maintainer workflow usable; do not require a second approval unless a second maintainer is available and an explicit administrator bypass is configured.

### Current financial blockers
- [ ] Issue #24 — provider adapters exist but the authoritative payment-attempt → provider initiation/verification → purpose-specific fulfillment → invoice/technician ledger/escrow lifecycle is not wired end-to-end. Simulator routes are production-disabled; no live credentials are needed during current development.
- [ ] Issue #81 — integer IRR is approved, but record-level legacy provenance, mixed-unit seed values, wallet/invoice read masking, and payout reconciliation remain unresolved. Do not infer units from magnitude or bulk-convert unknown records.
- [ ] Issue #130 — current `fmtMoney` no longer applies live USD FX to IRR on main. Remaining work: connect exact `formatTomanFromIrr` only after provenance validation if Toman-only Persian display is retained; unknown currency must not silently fall back to USD; wallet/invoice GET paths still expose unverified nested amounts; safe-integer writer enforcement remains incomplete.
- [ ] Issue #99 — preserve confirmed scope: fixed-fee labor, heavy machinery priority, non-Iranian passenger vehicles only (exclude Iran Khodro/Saipa), annual VIP with free periodic visits only (repairs/parts not free). PR #137 supplies an initial editable proposal only; its actual amounts, heavy-equipment calibration, tax, commission, escrow/release, VIP price/refunds and withdrawal limits remain owner decisions. Prior 15%/sample-price examples are not approved.
- [ ] Technician invoice earnings are not yet credited to the wallet through a complete idempotent escrow/commission flow.
- [ ] Do not activate live payment, wallet top-up, withdrawal, or bank payout until these are resolved.

### Completed security remediations — deployment follow-through remains

- [x] PR #90 — standalone admin JWT replaced with revocable HttpOnly cookie session; same-origin protections added; dedicated admin bearer tokens are no longer returned or accepted.
- [x] PR #92 — unsupported job participant roles denied before job lookup; CUSTOMER/TECHNICIAN ownership and assignment rules covered by regression tests.
- [x] PR #94 — unrestricted related User includes replaced with explicit safe projections; legacy password/session/OTP fields are omitted.
- [x] PR #95 — platform-wide financial and technician analytics restricted to ADMIN before database queries.
- [x] PR #98 — top-level User responses in OTP verification, mechanic approval, and development demo use explicit credential-free projections.
- [ ] Apply the SQLite/D1 and PostgreSQL `AdminUser.sessionVersion` migrations before deploying the updated admin panel.
- [ ] Verify standalone admin login/logout and onboarding protections in an isolated staging environment; confirm the OTP-based in-app AdminApp path remains functional.
- [ ] Confirm existing standalone admin users sign in again after deployment; old LocalStorage bearer tokens are intentionally not accepted.

## 2. Activate shortly before launch — deliberately deferred

- [ ] Provision production VPS/hosting and configure deployment access.
- [ ] Purchase/connect production domain; configure DNS and HTTPS/TLS.
- [ ] Provision production database and Redis only after migration/backup review.
- [ ] Add production secrets through the host's secret manager (never commit them).
- [ ] Configure live SMS provider credentials and delivery templates.
- [ ] Configure the owner-selected payment provider's merchant credentials only after sandbox certification and payment lifecycle approval.
- [ ] Configure maps/geocoding credentials and validate quota/security restrictions.
- [ ] Deploy the escrow Worker to isolated remote D1 staging; verify its binding and Cron Trigger, observe scheduled release/replay behavior, and reconcile wallet/ledger state while keeping the production schedule disabled.
- [ ] Configure production monitoring, error alerts, log retention, backup schedule, and restore ownership.
- [ ] Apply reviewed production migrations only after a fresh backup and verified rollback plan.
- [ ] Run production smoke tests with test accounts and zero-value/non-settling checks where supported.
- [ ] Verify OTP delivery, provider callback signatures, amount/order binding, idempotency, invoice settlement, wallet ledger, and payout reconciliation.
- [ ] Run business-owner Go/No-Go review and authorize public launch explicitly.

## 3. Go / No-Go criteria

**GO only when all are true:**
- [ ] All applicable workflows pass on the exact Release Candidate commit: CI, Production readiness, PostgreSQL CI, Docker E2E, CodeQL, Secret Scan, plus Cloudflare Build and Dependency Security Audit when their path triggers apply.
- [ ] No open critical/high security or financial-integrity blocker.
- [ ] SQLite/D1 and PostgreSQL migration/build/integration checks pass.
- [ ] D1 escrow worker passes the local D1 scheduled-event integration test, and remote staging/Cron evidence is recorded before production enablement.
- [ ] Payment lifecycle is complete, sandbox-certified, and replay/concurrency tested against the approved integer-IRR contract.
- [ ] Invoice-to-technician-wallet settlement and payout reconciliation are proven end-to-end.
- [ ] Backup restore and rollback are rehearsed and documented.
- [ ] Production SMS, domain/TLS, hosting, monitoring, and secrets are configured and smoke-tested.
- [ ] Business owner signs off on final Persian UX and end-to-end workflows.

**Automatic NO-GO:** any unknown money unit, simulator reachable in production, missing ledger proof, non-idempotent callback, unverified payout, failed restore, or required workflow not green.

## 4. Rollback readiness

- [ ] Previous application image/Worker version and deployment configuration are retained.
- [ ] Database backup is verified and restorable.
- [ ] Migration rollback/forward-fix plan is written for every production schema change.
- [ ] DNS/TLS rollback and provider credential revocation steps are documented.
- [ ] Incident owner and escalation contacts are assigned.
- [ ] No irreversible migration or live money movement without explicit approval.

## 5. Release evidence record

For each completed gate, record:
- exact commit SHA;
- workflow/run URL and result;
- environment used (local, CI, isolated staging, production);
- test data and expected/actual result;
- backup/restore reference where applicable;
- reviewer and date.

A green PR check is not a deployment. A staging test is not a production test. Do not conflate them.

## 6. Mainline delta — 2026-11-04

This section records changes after the previous 2026-11-03 checklist snapshot. The detailed current audit is `RELEASE_READINESS_AUDIT_2026-11-04.md`.

### Verified on current main

- [x] PR #112 — historical withdrawal approval/rejection/payout actions now fail closed until withdrawal-record IRR provenance is explicitly verified. Merged as `ad1f6af246369bfc071a28dc68589c3f6a0d1331`.
- [x] PR #120 — production readiness requires strong user/admin/OTP secrets, shared rate-limit storage, admin provisioning, IRR pricing/provenance, withdrawal policy/provenance, and escrow-worker readiness. Merged as `2bf40e8642019550b2710bb171f2fd5ebe4116e8`.
- [x] Current main `db0f3361c3158764c47cfeb48d5b9dafadc90610`: GitHub Checks API verified 8 successful check runs and 1 skipped (`Prepare dependency remediation branch`). The eight successful checks are OpenNext → Cloudflare Worker, Analyze JavaScript and TypeScript, Audit the committed lockfile (no auto-fix), Scan repository history for exposed secrets, PostgreSQL Migration + Build, Docker Build + Compose + Health, Lint + TypeCheck + Test, and quality. [Exact SHA check evidence](https://github.com/mekanixir-prog/mekanix-app/commit/db0f3361c3158764c47cfeb48d5b9dafadc90610/checks).

### Security PR reconciliation

- [x] PR #113 — same-origin admin CSRF defense-in-depth reviewed and squash-merged as `e03f84da91db464edd2ca6ae32fdd156174c948b`; all eight active main workflows passed on that exact commit.
- [x] PR #115 — closed as superseded: current main already checks the related User's status and role in the Session query and rejects a missing related User. The dedicated deleted-user regression test has not yet been added.
- [x] PR #116 — closed as superseded: current main already uses canonicalized keyed-HMAC per-phone OTP throttling at 5 attempts per 10 minutes; PR #127 adds the missing unavailable-store 503 test.
- [x] PR #127 — shared per-phone OTP verification limiter unavailable-store (503) regression test; all seven applicable checks passed and the PR merged as `147d5485ee0dfd2dc5795f6000dd38b35c808c07`.

### Withdrawal hardening

- [x] PR #129 — bank-only/valid-Sheba creation and D1 rollback guards, preserving the current integer-IRR production gate; all eight applicable PR checks passed and merged as `dae8fe53bf8c5c776ed939d665a8a146619162db`.
- [x] PR #124 — `actions/upload-artifact` v7; eight applicable PR checks passed and merged as `25e08a476cd2d975b517651a4d758e82ac51b3db`.
- [x] PR #125 — `actions/checkout` v7; eight applicable PR checks passed and merged as `8ac36ef874590150d1af6f92693b30ea41708e6a`.
- [x] PR #126 — `docker/setup-buildx-action` v4; seven applicable PR checks passed and merged as `db0f3361c3158764c47cfeb48d5b9dafadc90610`.

### Repository-level governance

- [ ] Issue #121 — enable the existing `main` ruleset. As of this audit, the ruleset exists but enforcement is disabled, main is not protected, and no required status checks or approvals are configured.
- [ ] Configure required checks to match workflow triggers. Cloudflare Build and Dependency Security Audit are path-filtered; do not require either unconditionally unless the trigger policy is changed.
- [ ] Do not require a second approval until a second maintainer is available; choose an explicit administrator bypass to avoid blocking all single-maintainer merges.

### Financial work still blocked

- [ ] Issue #24 — complete authoritative payment attempts, provider initiation/verification, callback idempotency, purpose-specific fulfillment, and invoice-to-technician ledger/escrow settlement.
- [ ] Issue #81 — classify and reconcile historical money provenance under the owner-approved integer-IRR contract. Unknown rows remain quarantined; no blanket conversion.
- [ ] Issue #130 — remove FX-based IRR formatting, mask unverified wallet/invoice reads, and enforce safe-integer IRR at writers.
- [ ] Issue #99 — initial fixed-fee passenger/heavy rate-card baseline and annual VIP prices are approved; remaining decisions are tax, commission/escrow, withdrawal limits and VIP lifecycle/refunds. Keep these operational flags disabled until separately approved and validated.
- [x] PRs #71/#73 are closed; useful safe work from #71 was ported to #129, while #73's USD/decimal policy was not ported. PR #78 remains a stale large branch and must be split/rebased into bounded changes before review.

### Launch infrastructure remains deliberately deferred

- [ ] VPS/hosting, production domain/DNS/HTTPS, live SMS and payment credentials remain scheduled for shortly before launch.
- [ ] Integration contracts and deployment runbooks must be ready now; isolated staging, remote D1/Cron verification, backup/restore, rollback, monitoring, real-provider smoke tests and business E2E remain mandatory before public launch.



## Follow-up audit — 2026-11-07 (supersedes earlier PR #137 checklist status)

**Exact code head reviewed:** `33d462502bb609e92cf3e2734e733a9ccf65e663`  
**PR #137:** open, Draft, branch `feat/admin-editable-irr-rate-card`; GitHub reports 370 commits ahead of `main`, 0 behind, 146 changed files. This is not a merge approval.  
**Production decision:** NO-GO. No production host, domain, DNS/TLS, remote D1, SMS provider, payment gateway, or production secret was activated or changed.

### Completed in the current candidate branch

- [x] `PricingInput.serviceCode` is required; pricing no longer silently falls back to diagnostic pricing.
- [x] Customer approval accepts only Boolean input and cannot be combined with arbitrary job-status changes.
- [x] Job flow enforces a verified IRR estimate and customer consent before actual repair and completion. The pre-estimate preparation stage remains distinct in the technician UI; parts are editable only before the estimate is issued and are locked afterward.
- [x] Prisma and D1 atomic status writers enforce compare-and-set transitions; issuing an estimate resets customer approval, and starting repair from `WAITING_APPROVAL` requires the stored approval flag.
- [x] Invoice completion is rejected without a verified IRR estimate and recorded customer approval.
- [x] Session and OTP verification responses now use the same fail-closed technician-fee masking projection.
- [x] Service requests require a previously registered vehicle; the D1 insert rechecks ownership and supported passenger/heavy scope at the write boundary to close a preflight/write race.
- [x] Tests cover the approval lifecycle, bypass attempts, D1 race conditions, OTP/session financial masking, and registered-vehicle requirements.
- [x] The current branch includes the financial-read work from PR #136. Read-path review covered technician list/detail, session and OTP, job list/detail, invoice GET/POST, wallet/withdrawal, prepay, VIP plan/subscription, and CARE booking pricing projections.

### Exact-head workflow evidence (code head above)

| Workflow | Run ID | Result |
|---|---:|---|
| CI — Lint + TypeCheck + Test | 42347387500 | success |
| Production readiness | 42347387395 | success |
| PostgreSQL CI — Migration + Build | 42347387562 | success |
| Cloudflare Build | 42347387614 | success |
| CodeQL Security Analysis | 42347387448 | success |
| Secret Scan | 42347387466 | success |
| Docker E2E — Compose + Health | 42347387459 | in progress at audit time |

Any subsequent commit, including a documentation-only change, requires a fresh exact-head workflow check before the candidate can be called green.

### PR #136 disposition

PR #136 remains open and Draft, but it is stale/diverged from `main` (160 commits ahead, 2 behind). All 76 files changed by PR #136 are also changed in PR #137: 47 have identical Git blobs and 29 have newer/different blobs in PR #137. A follow-up review comment was posted on PR #136 (review ID `5810569703`) recommending that it not be merged independently and that its financial-read work be reviewed in PR #137. Close PR #136 only after confirming there is no unique change to port.

### Remaining NO-GO gates

- [ ] Enable the existing `main` repository ruleset. GitHub reports `enforcement=disabled`; its required status-check list is empty. Configure required checks to match actual workflow triggers.
- [ ] Review the full 146-file PR #137 diff and both SQLite/D1 and PostgreSQL migration tracks; consider a deliberate squash strategy after review. Do not merge automatically.
- [ ] Confirm service-region policy, effective date, and the extra-distance method (current Haversine × 1.3 is not a routing-provider measurement); the initial passenger/heavy numeric baseline is already approved in Issue #99.
- [ ] Complete the authoritative payment-attempt/provider-verification/fulfillment lifecycle, invoice settlement, commission, technician wallet credit, escrow release, refunds, reconciliation, and payout evidence. Simulator routes remain unavailable in production.
- [ ] Reconcile legacy financial provenance without guessing historical units or mass-converting ambiguous records.
- [ ] Complete isolated remote staging for D1 migrations, backup/restore, Cron/escrow observation, real SMS delivery, and payment-provider sandbox round-trip.
- [ ] Complete the remaining end-to-end customer, technician, admin, CARE, warranty, recovery, and notification scenarios.
- [ ] Obtain a final independent review and record a Go/No-Go decision against one exact Release Candidate SHA.



## Current follow-up — 2026-11-09 (supersedes older issue-status notes above)

### Implemented in current PR #137 candidate

- [x] Initial editable fixed-fee baseline approved by the product owner in Issue #99 on 2026-11-04; heavy-equipment values still need regional calibration.
- [x] Fixed-fee engine is wired into CARE and repair-invoice paths; production pricing still requires a persisted rate card and `MEKANIX_PRICING_IRR_APPROVED=true`.
- [x] Integer IRR storage and IRR-only input/display are the canonical contract; no FX or Toman scaling is used for IRR.
- [x] Invoice and wallet read projections apply fail-closed financial provenance masking, including nested relations, with regression coverage.
- [x] Ambiguous `OTHER` and unknown asset types are rejected at registration, update, CARE, and service-request boundaries; Prisma and D1 write paths share the explicit supported-type allowlist.
- [x] Job status role transitions are enforced at the atomic Prisma/D1 write boundary; customer approval cannot be used to jump job states.
- [x] Admin payout settlement records a zero-delta `PAYOUT` WalletLedger audit event atomically with the payout state and wallet aggregate update; rollback tests cover ledger-write failure.
- [x] Production extra-kilometre billing is disabled by default behind `MEKANIX_EXTRA_DISTANCE_IRR_APPROVED=true`. The Haversine × 1.3 estimate remains unapproved; only base dispatch is charged until approval or a verified routing-provider measurement is available.

### Still blocked before merge/release

- [ ] Reconcile historical financial provenance record by record; quarantine ambiguous legacy wallet, invoice, payment, package, job-part, fee, and withdrawal values. Do not infer currency units or mass-convert.
- [ ] Complete persisted payment attempts and real provider lifecycle for invoice, VIP, and prepay; server-derived amount/currency/owner binding, signed callback verification, replay protection, exactly-once fulfillment, outbox recovery, refund and reconciliation remain open.
- [ ] Complete invoice settlement, commission policy, technician pending earnings, escrow release, withdrawal, and payout reconciliation. The payout audit event alone does not complete settlement.
- [ ] Approve tax, commission base/rate, technician payout/escrow terms, VIP renewal/refund terms, and withdrawal limits/fees.
- [ ] Obtain regional heavy-equipment rate calibration before public commercial rollout.
- [ ] Approve the extra-distance measurement method or deploy a verified routing provider before enabling `MEKANIX_EXTRA_DISTANCE_IRR_APPROVED=true`.
- [ ] Enable the existing `main` branch ruleset; it was observed disabled with no required checks enforced.
- [ ] Complete isolated remote staging: D1 migrations/binding, Cron, backup/restore, rollback, monitoring/alerts, business E2E, controlled SMS and payment sandbox smoke tests.
- [ ] Re-run all required workflows on the exact final PR #137 head after every code or documentation change; review the complete diff and both SQLite/D1 and PostgreSQL migration tracks.
- [ ] Obtain explicit Go/No-Go approval against one exact Release Candidate SHA.

### External services intentionally deferred to T-1

- [ ] Real Zarinpal merchant credentials and final callback registration.
- [ ] Real SMS provider credentials, sender/line and template activation.
- [ ] Production domain, DNS/TLS, hosting/Worker, production database/Redis, monitoring and secrets.
- [ ] Controlled provider sandbox/real-domain smoke tests, followed by explicit production activation approval.

No production service, real credential, or public deployment is activated by this checklist update.


### Additional controls verified on source-code head `d0841db5a3eadec57dcdfbe5ba70eca24a893c8e`

- [x] CARE booking rechecks current vehicle ownership and supported type inside the Prisma transaction and D1 INSERT; SQLite/D1 tests cover owner and OTHER scope changes between preflight and write.
- [x] Service-request writes recheck customer ownership and vehicle scope at Prisma/D1 boundaries; customer actors must still own the customer profile, while ADMIN uses an explicit role-gated exception. PostgreSQL, unit and D1 tests cover both paths.
- [x] Generic OTHER is no longer offered in the customer heavy-machine selector; legacy OTHER rows remain readable but cannot be registered, updated into scope, booked, or priced.
- [x] Unknown currency codes display an explicit localized unknown-currency label; no USD fallback or prototype-inherited currency lookup.
- [x] All seven required workflows passed on the exact source-code head above: CI 42625407502; Production readiness 42625407699; PostgreSQL CI 42625407394; Docker E2E 42625407393; Cloudflare Build 42625407414; CodeQL 42625407537; Secret Scan 42625407731.

This is the source-code validation snapshot before the documentation-only refresh. The new documentation commit must be revalidated on its own exact PR head.

### Branch/PR housekeeping

- [x] PRs #136, #138, #147 and #150 closed as superseded by the current PR #137 candidate; PR #151 closed after its commits were fast-forwarded into #137.
- [ ] PRs #139–#146 remain a dependent draft payment/outbox stack on the old #138 branch; rebase and review against the current candidate before integration.
- [ ] PR #137 remains Draft. It is 0 commits behind main and mergeable, but currently spans 154 files / 480 commits. Complete independent full-diff review and decide on a deliberate squash merge only after all NO-GO gates are closed.

## Owner unit clarification — 2026-12-05

The owner confirms integer IRR for all monetary input, storage, calculation, API contracts, and Persian UI presentation. The previous Toman-only display/input convention is superseded. Customer/technician/admin screens and CARE extra proposal paths must use Rial directly without ×10 or ÷10 conversion.

Issue #99's initial numeric baseline remains owner-approved; the canonical IRR amounts already persisted in the rate-card implementation are unchanged. The 2026-12-05 decision only requires that all input, storage, calculation, API and Persian display use integer IRR. Do not perform any historical database conversion. Issue #81 provenance, the remaining Issue #99 settlement/tax/VIP decisions, Issue #24 payment lifecycle, and production/staging release gates remain open.

# MEKANIX — Financial Master Status & Release Gates

**Last reviewed:** 2026-12-30 — PR stack, schema ownership and documentation reconciliation reviewed  
**Status:** Financial implementation candidate — Draft / NO-GO for merge or production  
**Canonical currency:** positive safe-integer IRR (ریال ایران) only  
**Primary source of truth:** `docs/MEKANIX_SOURCE_OF_TRUTH.md`  
**Detailed pricing authority:** `docs/PRICING_RATE_CARD.md`  
**Accounting contract:** this document + `docs/INVOICE_SETTLEMENT_CANCELLATION_REFUND_CONTRACT.md`  
**Current candidate stack:** PR #309 (stacked on gross-first PR #306) → PR #310 (legacy payout release gate) → PR #311 (CARE pricing fixture reconciliation)  
**Last code-bearing PR #310 head:** `0aff4e8b76b37d37ec77c24b4d7b93f9720ca8a0`  
**Last code-bearing PR #309 head:** `a7494e3b7e9a30744690896bf1910bc14c2eaccd`  
**Current PR #310 head:** documentation-only changes after the validated code head; see PR #310 for the live branch SHA

> This is the canonical operational status for future financial work. Read it before changing pricing, invoices, payments, advances, ledger, settlement, tax, commission, VIP, refunds, payouts, or historical financial data. It records implementation evidence separately from owner decisions and production authorization.

## 1. Owner-approved invariants — do not redesign

1. **IRR only:** all new monetary input, persistence, calculations, APIs, admin controls, invoices, reports and Persian UI use integer IRR. Never divide/multiply by 10 or relabel historical values. Reject fractional, unsafe or unproven amounts.
2. **Gross-first settlement:** recognize the immutable full gross invoice once through the invoice gross-control boundary into settlement clearing. Do not equate gross invoice with technician income.
3. **Advance is a customer liability:** a verified prepayment remains a customer advance under the same BillingCase. It is not revenue, commission, technician earnings or wallet credit.
4. **Same-BillingCase application:** apply an advance only to the final invoice of its own BillingCase, once, and only up to the eligible remaining amount.
5. **Excess advance:** remains customer liability/credit until an explicitly approved refund or carry-forward policy exists.
6. **Evidence and immutability:** provider callback/browser redirect is not proof of payment. Only server-to-server verification can establish a receipt. Issued invoice snapshots, receipts, applications and posted journals are immutable; corrections require linked compensating evidence.
7. **No invented allocation:** tax, platform commission, technician share, payout timing, cancellation charge, refund fee or beneficiary split must not be inferred from sample values or old code.
8. **No unauthorized operations:** no production migration, deployment, provider Live activation, real payment, payout, refund, wallet credit, or movement of funds without separate explicit approval.

## 2. Canonical accounting sequence

The approved gross-first design implemented by PR #306 is:

| Business event | Debit | Credit | Required condition |
|---|---|---|---|
| Invoice issued | `CUSTOMER_RECEIVABLES` | `INVOICE_GROSS_CONTROL` | Immutable issued invoice snapshot |
| Verified invoice receipt | `PAYMENT_GATEWAY_CLEARING` | `CUSTOMER_RECEIVABLES` | Server-verified Zarinpal receipt |
| Verified customer advance receipt | `PAYMENT_GATEWAY_CLEARING` | `CUSTOMER_ADVANCE_LIABILITY` | Server-verified advance receipt |
| Same-case advance application | `CUSTOMER_ADVANCE_LIABILITY` | `CUSTOMER_RECEIVABLES` | Same BillingCase; within unapplied balance and invoice due |
| Gross invoice settled | `INVOICE_GROSS_CONTROL` | `INVOICE_SETTLEMENT_CLEARING` | Canonical amount due is exactly zero; all required source journals posted; once per invoice |

**Critical anti-double-counting rule:** verified partial receipts and advance applications reduce customer receivables; they do not directly credit settlement clearing. The complete immutable invoice gross is transferred to settlement clearing once, only after full coverage. Gateway clearing remains distinct from settlement clearing. Allocation is a later, separate journal sequence and is currently disabled.

Every journal must balance in integer IRR. Journal and Outbox event persistence are atomic. Task acknowledgement occurs only after the dispatcher verifies the exact POSTED journal identity, event, currency and equal debit/credit totals.

## 3. Pricing and commercial policy

### 3.1 Single ownership

- `mekanix.pricing.rate-card.v1` is the stable PlatformSetting key; its active payload is `PricingRateCard` schemaVersion 2 and owns customer tariffs only: dispatch, inspection, distance and fixed labor, plus emergency surcharge.
- `mekanix.commercial-policy.v1` is also a stable storage key; its active payload is `CommercialPolicy` schemaVersion 2 and solely owns tax classification, commission, discount governance, settlement/withdrawal policy and annual VIP terms.
- The `.v1` suffix in those keys is not the active payload schema version. The current v2 validator rejects commercial-policy fields in RateCard. Legacy v1 fields are projected out of the active RateCard admin view and preserved in history; they are not active duplicate authorities.
- The pricing engine is server-side; CARE quote and booking call the shared `calculatePrice` engine, and invoice issuance uses that engine plus immutable invoice/pricing and CommercialPolicy snapshots. The remaining work is to finish the cross-surface parity audit (including reports/exports and all legacy consumers), not to recreate a schema-v2 ownership split that is already implemented.

### 3.2 Owner-approved baseline — integer IRR

| Item | Foreign passenger | Heavy machinery |
|---|---:|---:|
| Base dispatch | 5,000,000 | 20,000,000 |
| Inspection / diagnosis | 6,000,000 | 20,000,000 |
| Included distance | 10 km | 10 km |
| Additional distance | 100,000/km | 300,000/km |
| Diagnostics labor | 8,000,000 | 35,000,000 |
| Electrical / wiring | 12,000,000 | 30,000,000 |
| Cooling | 12,000,000 | 40,000,000 |
| Brakes / suspension | 15,000,000 | 50,000,000 |
| Periodic service | 18,000,000 | 50,000,000 |
| Minor engine repair | 25,000,000 | 60,000,000 |
| Major engine repair | 80,000,000 | 180,000,000 |
| Transmission | 60,000,000 | 120,000,000 |
| Hydraulic system | — | 80,000,000 |
| Undercarriage / chassis | — | 90,000,000 |

- Parts are separate quote lines and require customer approval.
- Emergency surcharge is 30% of fixed labor only, not parts.
- Unknown/unlisted work requires a separate technician proposal and customer approval.
- Extra-distance billing is disabled in Production. Current estimate is straight-line Haversine × 1.3, not route distance; activation requires explicit approval of the method or a verified routing provider.
- Passenger rates apply to supported foreign vehicles only; Iran Khodro and Saipa are excluded. Heavy machinery has its own rate card.
- New rate versions affect only new quotes; existing orders/invoices retain their immutable snapshots.

### 3.3 Commercial controls (not permission to charge)

| Policy | Current approved state |
|---|---|
| Tax | 10% draft preview default; disabled and not approved/executable pending legal classification, taxable base and invoice issuer approval |
| Platform commission | Draft preview defaults: passenger 12%, heavy 10%; disabled and not approved/executable pending approved basis and beneficiaries |
| Manual discount | Maximum 10%, Admin authorization + audit required |
| VIP passenger | Reference annual price 18,000,000 IRR; 4 periodic visits |
| VIP heavy | Reference annual price 60,000,000 IRR; 4 periodic visits |
| VIP coverage | Dispatch and inspection only; repairs, parts and extra distance excluded |
| VIP activation | Disabled until complete subscription/payment lifecycle |

The draft CommercialPolicy defaults (tax 10%; commission passenger 12% / heavy 10%) are preview-only placeholders, not approved rates. No tax, commission, technician split, payout or VIP charge is executable until its policy, legal basis, beneficiaries, rounding and accounting journals are explicitly approved and implemented. The stored weekly payout cadence, 48-hour dispute window, 3-business-day delay, 1,000,000 IRR minimum withdrawal and VIP `refundMode` are likewise disabled schema defaults only; none is an approved operating rule or permission to release funds/refund a customer. The former 12-hour legacy PREPAY hold is removed; no new `holdUntil` is written on job completion.

Manual discount ceiling is owner-approved at 10% and is enforced by the policy validator (maximum 1,000 basis points); larger values are rejected. Discount application remains outside invoice execution until its own audited workflow is implemented.

## 4. PR chain and exact-head validation

All listed active PRs are Draft and unmerged. Exact-head workflows were re-fetched on 2026-12-30. The current #310 code-bearing head has 10/10 successful check runs; subsequent #310 commits in this documentation reconciliation do not change code, schema, migrations or tests.

| PR | Responsibility | Exact-head checks |
|---|---|---:|
| #292 | Consolidated pricing, BillingCase, financial/security foundation | 8/8 green |
| #298 | Verified receipt classification and amount-due foundation | 7/7 green |
| #299 | Same-case customer advance application | 7/7 green |
| #300 | BillingCase write fence and payment reservation | 7/7 green |
| #301 | Customer invoice / advance / Zarinpal flow | 7/7 green |
| #302 | PostgreSQL BillingCase concurrency tests | 6/6 green |
| #303 | Ledger schema + atomic D1/PostgreSQL adapters | 7/7 green |
| #304 | Trusted source-event builders | 7/7 green |
| #305 | Receipt and advance route-to-ledger bridge | 7/7 green |
| #306 | Gross-first invoice issuance and settlement posting | 7/7 green |
| #309 | Durable source-task queue + Outbox dispatcher/consumer | 7/7 green on exact code-bearing head `a7494e3b` |
| #310 | Fail-closed legacy withdrawal PAID gate | 10/10 green on exact code head `0aff4e8b` |
| #311 | Remove unapproved 12-hour legacy PREPAY hold/release path; align CARE IRR fixtures | Exact-head checks pending |

Reviewed sequence: #292 → #298 → #299 → #300 → #301 → #302 → #303 → #304 → #305 → #306 → #309 → #310 → #311. PR #303 inherits the #302 PostgreSQL concurrency tests; those files are not duplicated in its diff. PR #309 is stacked on #306 and incorporates the Outbox work previously isolated in #307/#308. PRs #307 and #308 are closed, unmerged, and superseded. No code in this chain has been merged to `main`.

The exact code-bearing #309 head `a7494e3b7e9a30744690896bf1910bc14c2eaccd` passed all 7 workflows: CI (1,646 passed / 66 skipped), PostgreSQL CI, Cloudflare Build, Production Readiness, Docker E2E (browser flow, isolated PostgreSQL business flow, k6 smoke load, OWASP ZAP baseline and PostgreSQL-outage fail-closed recovery), CodeQL and Secret Scan. The stacked #310 head `0aff4e8b76b37d37ec77c24b4d7b93f9720ca8a` also passed all 7 workflows and adds a fail-closed gate preventing legacy admin/Prisma/D1 withdrawal transitions to `PAID` until a general-ledger payout journal and bank reconciliation path exist. Both PRs remain Draft / NO-GO pending staging operations, Sandbox round-trip, policy-dependent lifecycle work and independent financial review. PR #311 is a safety child of #310: it removes the unapproved 12-hour PREPAY hold write and GET-triggered legacy release fallback, keeps historical PREPAY rows untouched, and aligns three CARE booking fixtures with zero executable tax / `rate-card-1`. It does not change schema or migrations.

## 5. What is implemented

### Financial core and source records
- BillingCase is the durable financial aggregate for a Job and precedes the final invoice.
- Provider-verified PaymentReceipt, CustomerAdvance, AdvanceApplication, invoice balance projection and BillingCase serialization/concurrency protection are implemented in the stacked candidate.
- Zarinpal callback and same-case advance-application routes are connected to policy-neutral source posting.
- Issued invoice financial snapshots are immutable.
- All new financial amount paths use integer IRR contracts; historical Decimal/provenance records are not silently converted.

### Ledger and persistence
- LedgerAccount, LedgerJournal, LedgerJournalLine, LedgerOutboxEvent and versioned FinancialPostingGuardRevision are defined.
- Separate D1/SQLite and PostgreSQL migration tracks exist.
- PostgreSQL uses transactional/locking guarantees; D1 uses atomic batches and rechecks guards.
- Journal/outbox writes are atomic; exact idempotent replay and conflicting-key rejection are tested.
- Posting tasks are created atomically with invoice issuance, verified receipts and advance applications.
- The dispatcher uses compare-and-set leases, bounded retry/dead-letter and deterministic replay; gross-settlement tasks wait for full coverage.
- Outbox consumer receipts are immutable and deduplicated; scheduled Worker dispatches source tasks first and then audit-only Outbox events.
- Legacy withdrawal `PAID` transitions are blocked at the admin API and both Prisma/D1 atomic helpers until the payout is represented by an approved general-ledger journal and reconciled bank transfer. Approval/rejection reservation handling remains separate.
- The test-only Docker workflow provisions/activates isolated test registry accounts only. It is not production account activation.

## 6. Remaining blockers — financial system is not yet final/releasable

1. **Production account/guard registry:** owner-approved chart of accounts and controlled production provisioning/activation are not complete. Runtime must fail closed until the exact account codes and guard revisions are reviewed and activated.
2. **Staging operations:** run the scheduled Worker and protected dispatch endpoint in staging; prove leases, retry/backoff, dead-letter review, crash after journal commit/before task acknowledgement, duplicate callback replay, and Outbox consumer crash recovery. CI is not a substitute for this operational exercise.
3. **Zarinpal Sandbox round-trip:** execute a real Sandbox request → provider callback → server-to-server verification → persisted receipt → invoice/advance classification → source task → journal → balance reconciliation. Sandbox credentials and a reachable callback origin are required. Live mode remains disabled.
4. **Allocation policy:** commission, tax, technician/beneficiary shares, parts treatment, discounts, rounding and payout timing require explicit owner/legal approval. Until then only gross-first clearing is enabled; allocation stays disabled.
5. **Refund/cancellation/void/reissue:** implement provider refund attempts and confirmation, customer-credit disposition, compensating journals and idempotent recovery. A legacy `REFUNDED` enum is not a refund workflow.
6. **Historical reconciliation:** reconcile legacy invoices, payments, prepayments, Decimal amounts, parts, wallet aggregates and provenance. No automatic factor-of-10 conversion or guessed backfill.
7. **Pricing parity audit:** schema-v2 ownership is already implemented. Complete one repository-wide consumer audit and one cross-surface parity suite covering CARE quote/booking, job/invoice, admin/customer/technician views and reports/exports. Do not create a second RateCard/CommercialPolicy migration or alter approved IRR tariffs; preserve legacy v1 snapshots and issued invoice values.
8. **VIP and technician payouts:** remain disabled until subscription entitlement, approved allocation policy, payout beneficiary controls and reconciliation are complete.
9. **Independent review:** a reviewer must inspect the exact final diff, migrations, account map, journal sequence, concurrency/idempotency and operational runbook; final exact-head tests must be rerun after any change.

## 7. Required next execution order

1. Freeze the passing #309/#310 candidate stack and reconcile all financial docs to this status (no parallel implementation branches).
2. Complete source-level audit of registry/account mappings and verify every posting event has the intended debit/credit accounts and guard revision.
3. Run staging-only Worker/Outbox/task recovery exercises; record evidence and fix any failures in the existing #309 branch.
4. Complete Zarinpal Sandbox round-trip and reconcile every IRR amount end to end.
5. Finalize refund/cancellation/void/credit contracts and implement compensating journals; keep allocation disabled until explicit policy approval.
6. Reconcile historical records with row-level provenance and a reviewed cutover plan.
7. Complete the single pricing consumer audit and cross-surface parity suite; schema-v2 ownership is already resolved. Treat the admin RateCard editor as configuration only and the CommercialPolicy preview as non-executable.
8. Obtain independent financial sign-off; rerun all exact-head checks.
9. Only then request separate approval to mark PRs ready and merge. Production migration, deployment, Live activation and money movement remain separate approvals.

## 8. Explicit release boundary

This document authorizes code inspection, documentation, isolated tests and staging-only validation after credentials/configuration are approved. It does **not** authorize production migration/deployment, production account activation, Zarinpal Live, real collections, settlement transfers, refunds, payouts, wallet credits, historical backfill, or merge to `main`. Those require separate explicit owner approval after every applicable gate passes.

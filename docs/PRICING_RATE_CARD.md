# MEKANIX Editable IRR Rate Card

The product owner approved the initial rate-card baseline in Issue #99 on 2026-11-04. That issue recorded the figures in Toman for admin presentation and specified integer-IRR persistence at 10 IRR per Toman. On 2026-12-05 the owner clarified that all MEKANIX monetary input, storage, calculation, API contracts, and Persian display must use integer IRR directly. The IRR figures below are the existing canonical stored equivalents already present in `DEFAULT_PRICING_RATE_CARD`; this change does not alter those numeric values or run a conversion over stored data. Each save creates a new version and retains the previous 20 versions.

## Approved dispatch and inspection baseline (integer IRR)
| Item | Foreign passenger | Heavy machinery |
|---|---:|---:|
| Base dispatch | 5,000,000 | 20,000,000 |
| Inspection / diagnosis | 6,000,000 | 20,000,000 |
| Included distance | 10 km | 10 km |
| Additional distance | 100,000/km | 300,000/km |

## Approved fixed labor baseline (integer IRR; parts excluded)
| Service | Passenger | Heavy |
|---|---:|---:|
| Diagnostics | 8,000,000 | 35,000,000 |
| Electrical / wiring | 12,000,000 | 30,000,000 |
| Cooling | 12,000,000 | 40,000,000 |
| Brakes / suspension | 15,000,000 | 50,000,000 |
| Periodic service | 18,000,000 | 50,000,000 |
| Minor engine repair | 25,000,000 | 60,000,000 |
| Major engine repair | 80,000,000 | 180,000,000 |
| Transmission | 60,000,000 | 120,000,000 |
| Hydraulic system | Not applicable | 80,000,000 |
| Undercarriage / chassis | Not applicable | 90,000,000 |

Emergency surcharge is 30% of fixed labor only. Parts are separately quoted and require customer approval. Unlisted/uncertain repairs require a separate technician proposal and customer approval.

## Commercial guardrails
- Passenger rates apply only to supported foreign vehicles; Iran Khodro and Saipa remain excluded.
- Heavy equipment has a separate rate card (truck, bus, excavator, loader, bulldozer, grader, agricultural and industrial machinery). The customer-facing heavy-machine selector omits generic OTHER; registration, update, CARE booking, service requests, and pricing reject OTHER/unknown classes until a supported class and rate are explicitly added.
- Tax execution is disabled. CommercialPolicy carries a 10% draft preview default only; it is not an approved tax rate and must not be applied until tax treatment, taxable base and invoice issuer are confirmed.
- Platform commission execution is disabled. CommercialPolicy carries draft preview defaults of 12% passenger / 10% heavy; these are not approved commission rates and must not be deducted before beneficiaries and settlement policy are approved.
- Approved annual VIP baseline: 18,000,000 IRR passenger / 60,000,000 IRR heavy, four periodic visits per year. It covers dispatch and inspection only; repairs, parts, and extra-distance travel are excluded. VIP remains disabled until the payment/subscription lifecycle is ready.
- Manual discount cap: 10%, subject to admin authorization and audit.
- No ambiguous legacy seed values are reused or re-labelled. Existing historical financial records remain unverified.
- A new rate version applies only to new price calculations; existing orders retain their frozen PricingSnapshot.
- The numeric baseline in this document is owner-approved through Issue #99 and matches the existing integer-IRR rate-card values. The owner’s 2026-12-05 decision changes the unit shown and entered, not the approved economic amounts. Regional calibration may inform a later version, which must be versioned and separately approved. Production remains disabled until a persisted IRR rate card exists and `MEKANIX_PRICING_IRR_APPROVED=true` is deliberately set.
- Customer CARE quote is served by authenticated POST /api/care/bookings/quote, checks vehicle ownership, and uses the same rate-card engine as booking. The booking request carries the quoted rate-card version; if it changes before submission, booking returns 409 and requires a refreshed quote.
- Extra-distance estimation uses the earliest job-scoped tracking point and currently computes Haversine straight-line distance × 1.3, rounded up; this is not a routing-provider measurement. Production extra-kilometre charges are disabled by default and require the separate `MEKANIX_EXTRA_DISTANCE_IRR_APPROVED=true` gate after explicit owner approval of this method or deployment of a verified routing provider. Until then, only the base dispatch fee is charged, even when a tracking estimate exists. If no job tracking point exists, only the base dispatch fee is charged in all environments.
- Admin editor: /admin-panel/pricing. API: GET/PUT /api/admin-panel/pricing. Storage: PlatformSetting key mekanix.pricing.rate-card.v1. Each rate-change attempt is written to AuditLog before the setting is saved; if the audit write fails, the save is blocked with HTTP 503.
- Production calculation remains fail-closed until MEKANIX_PRICING_IRR_APPROVED=true and a persisted rate-card record exists; production never falls back to the illustrative in-code defaults. Live payment, commission settlement, tax, and VIP activation remain separate release gates.

External market reference only: Sanjagh mobile-mechanic price listing (September 1405) reported figures in Toman. This reference is not used as the approved MEKANIX IRR rate card.

## Unit and display invariant — owner clarification (2026-12-27)

All MEKANIX prices, monetary inputs, persisted amounts, calculations, API responses, admin controls, customer/technician invoices, exports, and Persian-language displays use integer **IRR (ریال ایران)** only. Do not divide by 10, multiply by 10, append تومان, or provide a parallel Toman display. Historical references that originally quoted Toman are provenance/context only and must never be treated as application price data or automatically converted. Any new price must be entered and approved directly in IRR.

## Canonical pricing ownership and integration boundaries

The following ownership rules apply to all new pricing work:

1. **Customer-facing tariff source:** `mekanix.pricing.rate-card.v1` is the versioned source for dispatch, inspection, included distance, extra-distance tariff, fixed labor by supported asset/service class, and the approved annual VIP price baseline. The pricing engine in `src/lib/pricing.ts` consumes this rate card. CARE quote and booking must continue to use that same server-side engine; no client-side copy of tariff values is authoritative.
2. **Currency contract:** every price input, stored tariff, calculated line, quote, invoice line, receipt, and report is a safe integer IRR amount. A decimal Prisma column is a legacy storage type, not a different currency scale. Do not divide or multiply a stored amount by 10, and do not reinterpret historical values without row-level provenance evidence.
3. **Commercial policy is not a second tariff:** `mekanix.commercial-policy.v1` is a separate, versioned policy record for tax classification, commission rules, settlement, withdrawals, and related controls. Its current preview endpoint is explicitly non-executable. Its percentage defaults are draft preview values, not approval to charge tax or commission, and it must not change customer quote totals or move money.
4. **Single ownership (implemented in schema v2):** the active `PricingRateCard` schema contains customer tariff fields only (visit, inspection, distance, fixed labor and emergency surcharge). The active `CommercialPolicy` schema owns tax, commission, discount governance, settlement/withdrawal and annual VIP terms. The persisted setting keys retain the historical `.v1` suffix for storage-key compatibility; the active payloads are `schemaVersion: 2`. Legacy v1 policy fields are projected out of the active rate-card view and the original v1 snapshot is retained in history; they are not active duplicate authorities. Do not create another schema cleanup or migrate historical amounts unless a concrete remaining reader/writer conflict is demonstrated.
5. **Immutable quote/invoice pricing:** every accepted quote/order must retain the exact rate-card version and integer-IRR line breakdown used at calculation time. A later rate-card edit applies only to new calculations. Existing invoices and snapshots are never silently repriced.
6. **No unapproved commercial assumptions:** do not activate tax, commission, discounts, extra-distance charges, VIP billing, payout timing, or cancellation/refund charges merely because a field or admin control exists. Use the existing explicit approval gates and owner-approved versioned policy.
7. **Required consolidation tests:** prove identical IRR totals for CARE quote, booking, job/invoice pricing, customer invoice, technician view and exported reports for the same asset/service/rate-card version; prove the admin rate-card editor reads/writes that same versioned record (it is not a second calculation engine); and prove the separate CommercialPolicy preview never changes executable customer totals. Reject Toman-labelled or fractional/unsafe monetary inputs, prove rate-card version changes affect only new quotes, and prove no hidden factor-of-10 conversion exists.

### Current audit note — 2026-12-30

- PR #311 aligns the three CARE booking persistence test fixtures with the current contract: tax rate and tax total are zero while tax is disabled, total arithmetic is consistent, and the pricing token is `rate-card-1`. The old 9% tax / `2.1` values were test-only legacy fixtures, not production tariffs or approved tax policy.

### Historical audit note — 2026-12-26 (superseded by schema-v2 ownership update below)

- The shared rate-card engine and Persian IRR formatter are present on the candidate branch.
- CARE quote explicitly calls the shared `calculatePrice` engine.
- The legacy pricing module header contained an obsolete statement that amounts were “toman × 10”; that documentation has been corrected to state the integer-IRR contract. No numeric tariff, stored record, schema, or production setting was changed by that correction.
- Confirmed in code and admin APIs: RateCard schema v2 rejects tax/commission/VIP/discount fields; CommercialPolicy schema v2 is the only owner of those policy fields. Legacy v1 values are retained as history, not active duplicate fields. The `.v1` suffix in the PlatformSetting keys is a stable storage key, not the payload schema version.
- Production pricing still requires a persisted owner-approved rate card and its explicit environment gate. The in-code defaults are not a production fallback.

### Additional source-of-price findings — 2026-12-26

- The former VIP payment initiation path read `VipPlan.priceIrr`, while the former rate card also stored annual passenger/heavy prices. Schema v2 removes VIP prices from the tariff rate card and places annual passenger/heavy price references only in CommercialPolicy. Legacy plan-based initiation/subscription endpoints now return 404 and the public plans endpoint returns an empty list until the annual SKU, verified payment, entitlement and refund lifecycle is rebuilt. The old VipPlan values remain non-authoritative historical data.
- `calculatePrice` previously read `ServicePackage.basePrice` and discarded it. That no-op database read has been removed; fixed service labor continues to come only from the versioned IRR rate card. The public `packageId` field remains deprecated for compatibility and does not change the calculation.
- Invoice creation currently requires verified technician legacy fee fields as a provenance gate, but the fixed labor amount itself is calculated from the shared rate card. Do not use the legacy technician fee fields as an alternate invoice price source; their future role in technician compensation must be handled separately in the settlement design.


### Legacy price-source containment — 2026-12-27

- `ServiceCategory.basePrice` seed values (70–220) are unverified legacy placeholders, not approved tariffs. The public category API already returns them as `null / UNVERIFIED`; the admin category screen no longer exposes a base-price editor, and the generic category mutation allowlist no longer accepts `basePrice`. Service prices must be edited only through the versioned IRR rate card.
- Legacy seeded VIP `VipPlan.priceIrr` values (9, 19, 39) are unverified demo values, not approved prices. They remain masked and cannot authorize checkout. The approved VIP baseline is stored only in CommercialPolicy at 18,000,000 IRR for passenger and 60,000,000 IRR for heavy equipment, but VIP stays disabled until the old three-tier plan catalogue and its extra benefits are reconciled with the owner-approved annual, free-periodic-visits-only model. Do not copy or convert the demo values.
- `ServicePackage.basePrice` is not a second tariff authority; the pricing engine no longer reads it for totals. It remains a legacy schema field pending a compatibility-safe removal.

### CARE package legacy-field write containment — 2026-12-27

- `ServicePackage.basePrice` is not a tariff source and is not read by `calculatePrice`.
- The admin package-creation endpoint now writes the legacy field as zero regardless of any client-supplied `basePrice`; the submitted value cannot create a second price authority.
- A regression test covers a forged, large client-supplied value and asserts that the stored package input remains zero.
- Existing historical package values are not rewritten. Read APIs continue to mask unverified values.
- CARE quote, booking and invoice totals continue to come from the versioned IRR rate card; any package-specific charge would require an explicit owner-approved rate-card field and a new versioned snapshot contract.

### Customer tariff vs technician compensation boundary — 2026-12-27

- New customer invoices now require the production-approved canonical IRR rate card, verified IRR part rows, and the existing prepayment reconciliation guard.
- Legacy technician `hourlyRate`, `travelFeeBase`, and inspection-fee fields are no longer a prerequisite for calculating or issuing a customer invoice: the invoice amount is computed from the shared rate card, verified parts, and the job-scoped dispatch inputs.
- Technician fee provenance remains independently guarded and masked. It must be resolved before any technician-compensation calculation, wallet credit, settlement allocation, or payout; this change does not authorize those operations.
- Added/updated unit coverage to prove that customer invoice pricing approval does not depend on the technician compensation verification flag.

### Customer-facing price-source consolidation — 2026-12-27

- Technician profile hourly/travel/inspection fields are no longer used for dispatch ranking, customer-facing technician cards, or customer quote previews. Matching ranks on service quality and logistics only; displayed pricing basis points to the canonical rate card.
- Legacy technician rate editors were removed from the technician profile. Unverified technician compensation is masked in admin views; estimated payouts and mock invoice-gross-as-technician-earnings figures are no longer shown as earnings.
- The admin settings surface now exposes IRR as the only currency option. Tax, platform commission and cancellation-fee controls are disabled until each policy is explicitly approved. No percentage or fee was activated by this change.
- The legacy Silver/Gold/Platinum VIP plan catalogue is hidden while the canonical VIP policy is disabled; old USD-style monthly/yearly copy was removed. Approved annual passenger/heavy rates remain recorded but are not yet a live subscription flow.
- Insurance policy premium/coverage and claim amount inputs now use non-negative/positive safe-integer IRR contracts; new policy records are explicitly marked `VERIFIED_IRR` only after those validated IRR inputs are submitted. Historical insurance records remain unverified unless separately reconciled.
- These changes do not convert any historical seed or customer data and do not activate technician compensation, referral rewards, tax, commission, cancellation charges, VIP, payouts or real payments.


### 2026-12-27 — single ownership for pricing vs financial policy

- `PricingRateCard` schema v2 is limited to customer service tariffs: asset-class visit/inspection fees, fixed service fees, included distance, per-kilometre fee and emergency surcharge.
- Tax, commission, manual-discount limits, settlement/withdrawal policy and annual VIP product prices/benefits have one owner: `CommercialPolicy` schema v2. They must not be reintroduced into the rate card.
- The admin rate-card endpoint projects legacy v1 policy fields out of the active tariff view and preserves the original v1 record in version history. The commercial-policy admin endpoint adds the annual passenger/heavy VIP price fields while preserving the original v1 snapshot. Neither migration changes monetary values or converts historical amounts.
- Production calculation fails closed on legacy schema v1 until an administrator explicitly saves the normalized v2 record. The tax engine remains preview-only; enabling the stored tax flag blocks invoice calculation rather than applying an unapproved tax base/scope.
- Legacy three-tier VIP catalogue, plan-based initiation and subscription endpoints are disabled (empty catalogue / HTTP 404). Annual prices are recorded only in CommercialPolicy; this does not activate sales, payment, entitlement or refunds.

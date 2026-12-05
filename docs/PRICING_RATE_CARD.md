# MEKANIX Editable IRR Rate Card

Initial editable baseline approved by the product owner in Issue #99 on 2026-11-04. This approves the listed initial values for implementation; it does not authorize production activation. All monetary inputs, displays and storage use integer IRR directly; no Toman conversion is permitted. Each save creates a new version and retains the previous 20 versions.

## Dispatch and inspection (IRR)
| Item | Foreign passenger | Heavy machinery |
|---|---:|---:|
| Base dispatch | 5,000,000 | 20,000,000 |
| Inspection / diagnosis | 6,000,000 | 20,000,000 |
| Included distance | 10 km | 10 km |
| Additional distance | 100,000/km | 300,000/km |

## Fixed labor fees (IRR; parts excluded)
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
- Tax is disabled at 0% until tax treatment and taxable base are confirmed.
- Platform commission is disabled at 0%; it is separate from technician wages and must not be deducted before settlement policy approval.
- Proposed annual VIP: 18,000,000 IRR passenger / 60,000,000 IRR heavy, four periodic visits per year. It covers dispatch and inspection only; repairs, parts, and extra-distance travel are excluded. VIP remains disabled until the payment/subscription lifecycle is ready.
- Manual discount cap: 10%, subject to admin authorization and audit.
- No ambiguous legacy seed values are reused or re-labelled. Existing historical financial records remain unverified.
- A new rate version applies only to new price calculations; existing orders retain their frozen PricingSnapshot.
- The initial values are owner-approved as the implementation baseline. Heavy-equipment values remain internal estimates pending regional technician/supplier sampling. Production remains disabled until a persisted rate card exists and `MEKANIX_PRICING_IRR_APPROVED=true` is deliberately set.
- Customer CARE quote is served by authenticated POST /api/care/bookings/quote, checks vehicle ownership, and uses the same rate-card engine as booking. The booking request carries the quoted rate-card version; if it changes before submission, booking returns 409 and requires a refreshed quote.
- Extra-distance estimation uses the earliest job-scoped tracking point and currently computes Haversine straight-line distance × 1.3, rounded up; this is not a routing-provider measurement. Production extra-kilometre charges are disabled by default and require the separate `MEKANIX_EXTRA_DISTANCE_IRR_APPROVED=true` gate after explicit owner approval of this method or deployment of a verified routing provider. Until then, only the base dispatch fee is charged, even when a tracking estimate exists. If no job tracking point exists, only the base dispatch fee is charged in all environments.
- Admin editor: /admin-panel/pricing. API: GET/PUT /api/admin-panel/pricing. Storage: PlatformSetting key mekanix.pricing.rate-card.v1. Each rate-change attempt is written to AuditLog before the setting is saved; if the audit write fails, the save is blocked with HTTP 503.
- Production calculation remains fail-closed until MEKANIX_PRICING_IRR_APPROVED=true and a persisted rate-card record exists; production never falls back to the illustrative in-code defaults. Live payment, commission settlement, tax, and VIP activation remain separate release gates.

Passenger-market calibration reference: Sanjagh mobile-mechanic price listing (September 1405) reported an approximate equivalent of 3,910,000–5,170,000 IRR for dispatch and 4,500,000–8,000,000 IRR for inspection/diagnostics. Heavy-equipment values are internal initial estimates pending regional technician and supplier sampling.

## Versioned commercial policy (separate settings record)

Tax, commission, settlement, withdrawal, VIP lifecycle and discount accounting are managed in the separate versioned setting `mekanix.commercial-policy.v1`, edited at `/admin-panel/commercial-policy`. The pricing rate card remains responsible for service tariffs and dispatch/inspection amounts; it is not the source of truth for commercial settlement policy. The old tax/commission fields in the rate-card schema remain disabled compatibility fields and must not be used by new financial calculations.

The initial commercial-policy defaults are:
- Tax: 10% proposed default, disabled; no service is presumed taxable until its service code and invoice scope are reviewed.
- Commission: 12% passenger / 10% heavy, disabled; labor after discount only, excluding parts, dispatch/inspection, tax and third-party amounts.
- Dispute window: 48 hours; weekly settlement; target transfer within 3 business days after batch close; disputed amount only is held; no rolling reserve.
- Withdrawal minimum: 1,000,000 IRR; no product-level maximum by default; actual provider transfer fee only; weekly processing.
- VIP auto-renewal is off; suggested refund basis is unused full months less the published value of visits already consumed.
- Manual discount ceiling remains 10%; reason and audit record are mandatory.

The values above are draft defaults stored in integer IRR. Enabling a policy switch in the admin UI only changes the saved configuration; it does not activate a calculation, tax collection, payment, escrow, withdrawal or payout path. Independent implementation, legal/tax validation, reconciliation and release approval remain mandatory.

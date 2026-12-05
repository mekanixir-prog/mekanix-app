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
- Tax is disabled at 0% until tax treatment and taxable base are confirmed.
- Platform commission is disabled at 0%; it is separate from technician wages and must not be deducted before settlement policy approval.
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

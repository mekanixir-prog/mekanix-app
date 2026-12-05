# MEKANIX Editable IRR Rate Card

The figures retained below were recorded as a historical Toman baseline in Issue #99 on 2026-11-04. On 2026-12-05 the owner confirmed that MEKANIX input, storage, calculation, and Persian display must remain integer IRR. The historical Toman figures below are archival only: they are not an active IRR rate card and must not be copied, multiplied, divided, or relabelled as IRR. The admin editor now accepts and displays the stored integer IRR values directly. Each save creates a new version and retains the previous 20 versions.

## Historical dispatch and inspection figures (Toman — archival only)
| Item | Foreign passenger | Heavy machinery |
|---|---:|---:|
| Base dispatch | 500,000 | 2,000,000 |
| Inspection / diagnosis | 600,000 | 2,000,000 |
| Included distance | 10 km | 10 km |
| Additional distance | 10,000/km | 30,000/km |

## Historical fixed labor figures (Toman — archival only; parts excluded)
| Service | Passenger | Heavy |
|---|---:|---:|
| Diagnostics | 800,000 | 3,500,000 |
| Electrical / wiring | 1,200,000 | 3,000,000 |
| Cooling | 1,200,000 | 4,000,000 |
| Brakes / suspension | 1,500,000 | 5,000,000 |
| Periodic service | 1,800,000 | 5,000,000 |
| Minor engine repair | 2,500,000 | 6,000,000 |
| Major engine repair | 8,000,000 | 18,000,000 |
| Transmission | 6,000,000 | 12,000,000 |
| Hydraulic system | Not applicable | 8,000,000 |
| Undercarriage / chassis | Not applicable | 9,000,000 |

Emergency surcharge is 30% of fixed labor only. Parts are separately quoted and require customer approval. Unlisted/uncertain repairs require a separate technician proposal and customer approval.

## Commercial guardrails
- Passenger rates apply only to supported foreign vehicles; Iran Khodro and Saipa remain excluded.
- Heavy equipment has a separate rate card (truck, bus, excavator, loader, bulldozer, grader, agricultural and industrial machinery). The customer-facing heavy-machine selector omits generic OTHER; registration, update, CARE booking, service requests, and pricing reject OTHER/unknown classes until a supported class and rate are explicitly added.
- Tax is disabled at 0% until tax treatment and taxable base are confirmed.
- Platform commission is disabled at 0%; it is separate from technician wages and must not be deducted before settlement policy approval.
- Proposed annual VIP: 1,800,000 Toman passenger / 6,000,000 Toman heavy, four periodic visits per year. It covers dispatch and inspection only; repairs, parts, and extra-distance travel are excluded. VIP remains disabled until the payment/subscription lifecycle is ready.
- Manual discount cap: 10%, subject to admin authorization and audit.
- No ambiguous legacy seed values are reused or re-labelled. Existing historical financial records remain unverified.
- A new rate version applies only to new price calculations; existing orders retain their frozen PricingSnapshot.
- The historical Toman figures are not approval evidence for an IRR tariff. The current IRR numeric tariff values require separate owner confirmation. Heavy-equipment values remain internal estimates pending regional technician/supplier sampling. Production remains disabled until a persisted IRR rate card exists and `MEKANIX_PRICING_IRR_APPROVED=true` is deliberately set.
- Customer CARE quote is served by authenticated POST /api/care/bookings/quote, checks vehicle ownership, and uses the same rate-card engine as booking. The booking request carries the quoted rate-card version; if it changes before submission, booking returns 409 and requires a refreshed quote.
- Extra-distance estimation uses the earliest job-scoped tracking point and currently computes Haversine straight-line distance × 1.3, rounded up; this is not a routing-provider measurement. Production extra-kilometre charges are disabled by default and require the separate `MEKANIX_EXTRA_DISTANCE_IRR_APPROVED=true` gate after explicit owner approval of this method or deployment of a verified routing provider. Until then, only the base dispatch fee is charged, even when a tracking estimate exists. If no job tracking point exists, only the base dispatch fee is charged in all environments.
- Admin editor: /admin-panel/pricing. API: GET/PUT /api/admin-panel/pricing. Storage: PlatformSetting key mekanix.pricing.rate-card.v1. Each rate-change attempt is written to AuditLog before the setting is saved; if the audit write fails, the save is blocked with HTTP 503.
- Production calculation remains fail-closed until MEKANIX_PRICING_IRR_APPROVED=true and a persisted rate-card record exists; production never falls back to the illustrative in-code defaults. Live payment, commission settlement, tax, and VIP activation remain separate release gates.

Historical market reference only: Sanjagh mobile-mechanic price listing (September 1405) reported roughly 391k–517k Toman dispatch and 450k–800k Toman inspection/diagnostics. This reference does not establish an approved IRR tariff.

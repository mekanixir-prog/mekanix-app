# MEKANIX Commercial Policy — Market Benchmark Notes

Research date: 2026-11-29

This note separates published competitor terms from MEKANIX's own pilot assumptions. Public competitor pages rarely disclose a directly comparable commission rate, and the business models differ materially.

## Published references

| Platform | Published model | What it means for MEKANIX |
|---|---|---|
| Sanjagh (Iran) | Provider pays a platform-defined fee to send a service proposal; customer-provider service payments and price agreement are direct. The terms do not state a percentage commission on completed service value. | Do not treat Sanjagh as evidence for a 10–12% transaction commission. A paid-lead model is a different monetization option. |
| Kaikili | Commission varies by service type and is charged when a real transaction or service quotation occurs; the terms do not publish the exact rates. | Supports service-category-specific, admin-editable rates, but does not validate any exact percentage. |
| HammerConnect (automotive repair) | Published platform fee is 10% of the fee base; the stated split is 90% contractor proceeds, 5% platform share and 5% referral share where eligible. | A useful automotive-repair reference point for a 10% fee, but it is not an Iranian benchmark and its fee-base definition must not be assumed identical to MEKANIX. |
| Tashyik | Advertises 0% commission, uses a subscription model, holds payment until work confirmation, auto-confirms after 48 hours without response, and holds disputed funds while reviewed. | Shows a viable alternative monetization model and provides a public 48-hour confirmation/dispute reference. It does not validate a 48-hour statutory or universal standard. |

Sources:
- Sanjagh terms (updated 1404/08/07): https://sanjaghapp.com/app/terms
- Sanjagh customer FAQ: https://sanjagh.pro/app/customer-faq
- Kaikili terms: https://kaikili.com/terms-and-condition
- HammerConnect contractor terms: https://hammerconnect.com/en/terms-contractor.html
- Tashyik provider terms: https://www.tashyik.com/en/join-as-provider/khaibar

## Tax reference

A secondary 1405 tax explainer reports a 10% general VAT rate for 1405 and explicitly warns that exemptions, special rates and the taxable status of each service line still need to be checked. MEKANIX therefore keeps the proposed 10% default disabled and requires explicit service-code classification. The general rate must not be applied blindly to all invoice lines.

Reference: https://shabdarak.com/business-finance/value-added-tax-calculation/

This is not a legal opinion. Before activation, a qualified Iranian tax professional must confirm the current official rule, the actual taxable-service classification, the invoice issuer, taxpayer registration/status, and whether MEKANIX's role makes it responsible for collecting or remitting VAT.

## MEKANIX starting values — not competitor averages

The current draft defaults in `mekanix.commercial-policy.v1` remain:
- Passenger commission: 12% of eligible labor.
- Heavy machinery commission: 10% of eligible labor.
- Tax: 10% default rate, disabled, with no service presumed taxable.
- Dispute window: 48 hours.
- Weekly settlement, with a 3-business-day target after batch close.
- Withdrawal minimum: 100,000 Toman; maximum unset at product level.
- Manual discount ceiling: 10%.

Only the 10% HammerConnect fee and Tashyik's 48-hour confirmation window are directly comparable published figures among the reviewed sources. Sanjagh uses paid leads/direct settlement; Kaikili does not publish exact commission rates; Tashyik advertises 0% commission. The remaining MEKANIX values are internal pilot assumptions chosen for configurability and operational simplicity, not claims about competitor averages.

## Recommended validation before activating any financial execution

1. Run a controlled 60–90 day pilot with separate reporting for passenger and heavy machinery.
2. Measure technician acceptance, customer conversion, average eligible labor, cancellations, disputes, payment failure, support cost and repeat rate.
3. Compare 8%, 10% and 12% commission scenarios using labor-only bases; do not include parts, dispatch/inspection, tax or third-party amounts in the base.
4. For heavy machinery, validate a lower rate or a fixed/ tiered fee against actual ticket sizes and technician acquisition costs before selecting a permanent percentage.
5. Keep tax classification and invoice issuer approval independent from commission and platform-fee decisions.
6. Do not activate settlements, withdrawals, reserves or payouts until ledger idempotency, reconciliation, dispute handling and bank/provider callback recovery are independently tested.

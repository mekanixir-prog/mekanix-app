# MEKANIX Commercial Policy Settings

## Scope

The commercial policy is a versioned administrative configuration record, separate from the service tariff card. It stores draft business settings for tax classification, platform commission, technician settlement, wallet withdrawals, VIP lifecycle and discount accounting.

- Admin UI: `/admin-panel/commercial-policy`
- API: `GET/PUT /api/admin-panel/commercial-policy`
- Storage: `PlatformSetting` key `mekanix.commercial-policy.v1`
- Monetary contract: integer IRR for every input, API value, calculation, invoice snapshot and stored amount. No Toman input, display, conversion or scaling.
- Authorization: authenticated reads; SUPER_ADMIN-only writes; cookie CSRF protection.
- Audit: strict audit write must succeed before persistence.
- Concurrency: expected-version check plus compare-and-set on the exact stored value.
- History: current version plus up to 20 prior versions.
- Invoice provenance: the policy version and normalized policy are frozen in each new invoice snapshot; previously issued snapshots are not rewritten.

## Initial draft defaults

| Policy | Initial value | Execution |
|---|---:|---|
| Tax default | 10% | Disabled |
| Passenger commission | 12% of eligible labor after discount | Disabled |
| Heavy machinery commission | 10% of eligible labor after discount | Disabled |
| Dispute window | 48 hours | Disabled |
| Settlement cadence | Weekly | Disabled |
| Settlement transfer target | 3 business days after batch close | Disabled |
| Disputed amount | Hold only disputed amount | Disabled |
| Rolling reserve | 0% | Disabled |
| Minimum withdrawal | 1,000,000 IRR | Disabled |
| Withdrawal maximum | No product-level cap (0 sentinel) | Disabled |
| Withdrawal cadence | Weekly | Disabled |
| Transfer fee | Actual bank/provider fee only | Disabled |
| VIP auto-renewal | Off and not configurable | Disabled |
| VIP visits | 4 periodic visits/year | Disabled |
| Manual discount ceiling | 10% | Not wired to invoice execution |

## Fixed contract guardrails

1. All money values are non-negative safe integer IRR. UI inputs, API payloads, outputs and snapshots use the same denomination without conversion.
2. Commission base is fixed to eligible labor after discount. Parts, dispatch/inspection, tax and third-party amounts are excluded. Emergency surcharge inclusion is separately configurable.
3. Withdrawal fee mode is fixed to the actual bank/provider fee; the UI cannot select a waived fee.
4. VIP auto-renewal is fixed off. The currently proposed refund basis is retained as a fixed draft value until the subscription lifecycle and consumer-law treatment are approved.
5. Discount reason and audit requirements cannot be weakened.
6. Tax defaults do not classify every service as taxable. Service codes must be explicitly classified and validated against current law, taxpayer status and invoice issuer before tax execution.
7. Enabling a toggle in this settings UI only persists configuration. No current payment, invoice, wallet, escrow, withdrawal or payout path reads this record to move or collect money.
8. Existing orders, invoices and wallet ledger entries must not be repriced when a new policy version is saved. Each new invoice freezes the policy version and values; historical snapshots remain unchanged.
9. The policy does not settle legal questions. Iranian tax treatment, the responsible invoice issuer, VIP refund valuation and consumer-law compliance require qualified review before activation.
10. No production migration, provider credential change, payment operation, withdrawal, payout, settlement or worker deployment is performed by this settings feature.

## Invoice-time policy snapshot

Each newly issued invoice or estimate captures the exact persisted commercial-policy version in nullable `Invoice.commercialPolicyVersion` and `Invoice.commercialPolicySnapshot` fields. The policy snapshot is written in the same atomic invoice creation path for Prisma/PostgreSQL and D1. A later policy edit cannot rewrite the snapshot attached to an already issued invoice.

The snapshot is provenance only: it does not change the invoice total, collect tax, calculate commission, create a ledger entry, release escrow or trigger a payout. The invoice total continues to come from the approved pricing rate card. If no commercial-policy record exists, the invoice records no policy version; malformed persisted policy data blocks new invoice issuance. Existing invoices remain untouched.

## Required next implementation before activation

- Integrate policy reads into a dedicated invoice/commission calculation service with immutable per-order snapshots.
- Implement tax classification per invoice line and effective date, with an explicit tax-law validation gate.
- Implement idempotent wallet ledger entries and reconciliation for settlement, holds, releases, refunds and withdrawals.
- Implement payout batching, bank/provider callbacks and failure recovery without double payment.
- Define and test the VIP subscription/refund lifecycle and the value assigned to used periodic visits.
- Add integration tests for old-order immutability, rounding, race conditions, audit failure, ledger reconciliation and fail-closed behavior.
- Obtain independent finance/legal approval and controlled staging evidence before any production activation.

# MEKANIX Commercial Policy Settings

## Scope

The commercial policy is a versioned administrative configuration record, separate from the service tariff card. It stores draft business defaults for tax classification, platform commission, technician settlement, wallet withdrawals, VIP lifecycle and discount accounting.

- Admin UI: `/admin-panel/commercial-policy`
- API: `GET/PUT /api/admin-panel/commercial-policy`
- Storage: `PlatformSetting` key `mekanix.commercial-policy.v1`
- Currency: integer IRR for all admin input, display, API values, invoice snapshots and storage; no Toman conversion
- Authorization: authenticated reads; SUPER_ADMIN-only writes; cookie CSRF protection
- Audit: strict audit write must succeed before persistence
- Concurrency: expected-version check plus compare-and-set on the exact stored value
- History: current version plus up to 20 prior versions

## Proposed initial defaults (MEKANIX pilot assumptions, not competitor averages)

| Policy | Initial value | Execution |
|---|---:|---|
| Tax default | 10% | Disabled |
| Passenger commission | 12% of eligible labor (after discount by default) | Disabled |
| Heavy machinery commission | 10% of eligible labor (after discount by default) | Disabled |
| Dispute window | 48 hours | Disabled |
| Settlement cadence | Weekly | Disabled |
| Settlement transfer target | 3 business days after batch close | Disabled |
| Disputed amount | Hold only disputed amount | Disabled |
| Rolling reserve | 0% | Disabled |
| Minimum withdrawal | 1,000,000 IRR | Disabled |
| Withdrawal maximum | No product-level cap (0 sentinel) | Disabled |
| Withdrawal cadence | Weekly | Disabled |
| Transfer fee | Actual bank/provider fee only | Disabled |
| VIP auto-renewal | Off by default; configurable | Disabled |
| VIP visits | 4 periodic visits/year | Disabled |
| Manual discount ceiling | 10% | Not wired to invoice execution |

## Guardrails

1. Tax defaults do not classify every service as taxable. Service codes must be explicitly classified and validated against current law, taxpayer status and invoice issuer before tax execution.
2. Commission is calculated on labor only. Whether the base is measured before or after an authorized discount is configurable (after discount is the default). Parts, dispatch/inspection, tax and third-party amounts are excluded. Emergency surcharge inclusion is separately configurable.
3. Enabling a toggle in this settings UI only persists configuration. No current payment, invoice, wallet, escrow, withdrawal or payout path reads this record to move or collect money.
4. Existing orders, invoices and wallet ledger entries must not be repriced when a new policy version is saved. Any future consumer must freeze the policy version and computed values in the relevant order/invoice/ledger snapshot.
5. The policy does not settle legal questions. Iranian tax treatment, the responsible invoice issuer, VIP refund valuation and consumer-law compliance require qualified review before activation.
6. No production migration, provider credential change, payment operation, withdrawal, payout, settlement or worker deployment is performed by this settings feature.

## Required next implementation before activation

- Integrate policy reads into a dedicated invoice/commission calculation service with immutable per-order snapshots.
- Implement tax classification per invoice line and effective date, with an explicit tax-law validation gate.
- Implement idempotent wallet ledger entries and reconciliation for settlement, holds, releases, refunds and withdrawals.
- Implement payout batching, bank/provider callbacks and failure recovery without double payment.
- Define and test the VIP subscription/refund lifecycle and the value assigned to used periodic visits.
- Add integration tests for old-order immutability, rounding, race conditions, audit failure, ledger reconciliation and fail-closed behavior.
- Obtain independent finance/legal approval and controlled staging evidence before any production activation.


## Invoice-time policy snapshot

New invoices and estimates now capture the exact persisted commercial-policy version in nullable `Invoice.commercialPolicyVersion` and `Invoice.commercialPolicySnapshot` fields. The snapshot is written in the same atomic invoice creation path for both Prisma/PostgreSQL and D1. A later admin edit cannot rewrite the policy record already attached to an issued invoice.

The snapshot is provenance only: it does not change the invoice total, collect tax, calculate a platform commission, create a ledger entry, release escrow, or trigger a payout. The current invoice total continues to come from the approved pricing rate card. If no commercial-policy record exists, the invoice records no commercial-policy version; malformed policy data blocks new invoice issuance. Existing invoices remain untouched.


Market-source notes and the distinction between public competitor terms and MEKANIX pilot assumptions are maintained in [COMMERCIAL_POLICY_BENCHMARKS.md](./COMMERCIAL_POLICY_BENCHMARKS.md).

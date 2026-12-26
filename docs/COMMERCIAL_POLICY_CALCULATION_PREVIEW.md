# Commercial Policy Calculation Preview

## Scope and safety

`calculateCommercialPolicyPreview` is a deterministic, integer-IRR preview helper. It is intentionally not connected to invoice totals, payment, wallet, ledger, escrow, settlement, withdrawal or payout code.

- Every result is marked `PREVIEW_ONLY` and `executable: false`.
- The policy version must be a positive safe integer before it is returned as provenance.
- Commission preview uses eligible labor after discount only. Emergency surcharge inclusion follows the versioned policy; the after-discount basis is fixed and cannot be changed in the admin UI.
- Parts, dispatch, inspection, tax and third-party amounts are never added to the commission base.
- Tax preview is produced only for service codes explicitly classified as taxable. Exempt and unclassified codes produce zero tax preview.
- The taxable service-line base is an explicit input supplied by a future independently reviewed classifier; this helper does not decide tax law or infer the taxable base from an invoice total.
- Percentage calculations use integer basis points and BigInt half-up rounding.

## Not enabled for production

The helper does not write or alter invoices. It does not apply the proposed amount to customer charges or technician earnings. The existing approved rate card remains the sole source for current invoice totals. Legal/tax classification, invoice issuer, discounts allocation and financial execution require separate review, integration tests and approval.

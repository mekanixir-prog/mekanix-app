# Admin commercial-policy calculation preview

The admin page at `/admin-panel/commercial-policy` includes a read-only calculator for the persisted commercial-policy version.

## Inputs

- Asset class: passenger or heavy machinery.
- Service code: an existing MEKANIX service identifier.
- Labor amount, emergency surcharge and labor discount.
- Taxable service-line base supplied manually by an independently reviewed classifier.

The UI accepts integer IRR amounts directly; the API receives and returns integer IRR without conversion. The calculation uses integer basis points and half-up rounding.

## API

`POST /api/admin-panel/commercial-policy/preview`

- Requires an authenticated admin session and valid cookie CSRF context.
- Reads the persisted policy on the server; unsaved browser edits are intentionally excluded.
- Does not accept a policy object from the browser.
- Returns `mode: PREVIEW_ONLY` and `executable: false`.
- Sends `Cache-Control: no-store`.

## Safety boundary

This endpoint is read-only. It does not write PlatformSetting, invoices, invoice snapshots, payments, wallet balances, ledger entries, escrow, settlements, withdrawals or payouts. It does not classify tax law; taxable service codes and the taxable line base must be supplied from independently approved policy decisions. Disabled execution switches remain disabled and the preview is informational only.

The existing rate card remains the source of invoice totals. This feature does not connect the calculator to invoice issuance or payment flows.

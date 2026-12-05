# MEKANIX Financial Unit Decision — 2026-12-05

## Owner confirmation

The product owner confirms that MEKANIX uses **Iranian Rial (IRR) as the canonical accounting, API, and Persian UI presentation unit**.

- Persist and calculate monetary values as safe integer IRR.
- Display Persian amounts in Rial, labelled «ریال».
- Do not convert IRR to Toman for Persian UI, invoices, wallets, technician earnings, pricing, or reports.
- Do not apply USD/IRR FX multipliers to an amount already denominated in IRR.
- Language/locale may change digits and grouping separators only; it must not change the currency or scale.
- Explicit non-IRR currencies remain distinct and must not be silently relabelled as IRR.

This decision supersedes the Toman-presentation portion of the earlier decision documented in Issue #81 and the prior presentation notes in Issue #99. It does not change the canonical integer-IRR storage rule.

## Pricing and historical data safety

Issue #99 records the owner-approved initial rate-card baseline in Toman for presentation and explicitly states that its canonical persisted values are integer IRR at 10 IRR per Toman. The current `DEFAULT_PRICING_RATE_CARD` already contains those canonical integer-IRR values. This decision changes only the monetary unit used for input and display; it does not change the stored numeric baseline or perform a data conversion. Any future tariff change must be versioned and separately approved.

Existing records, seeds, snapshots, invoices, wallet balances, and ledger entries retain their current stored values and provenance status. No historical value may be converted, relabelled, or promoted to verified IRR without record-level evidence and the controlled reconciliation procedure in Issue #81.

## Implementation scope in this change

- The shared Persian money formatter renders the stored integer IRR value directly and appends «ریال».
- The shared formatter no longer invokes an IRR-to-Toman presentation helper.
- The generic money primitives no longer export the Toman conversion helper.
- Regression tests assert Rial-only output and reject fractional/unsafe IRR values.
- No database schema, stored record, pricing amount, gateway, SMS provider, wallet release, or production setting is changed. The approved numeric rate-card baseline remains unchanged; only its input/display unit is now IRR.

## Release status

This is a code-level presentation correction on a stacked candidate branch. It does not resolve historical provenance, commercial rate approval, payment lifecycle, settlement, backup/restore, or staging evidence. Production remains NO-GO until the independent release gates are satisfied.

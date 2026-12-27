# Customer invoice balance and payment flow

Last reviewed: 2026-12-27  
Candidate stack: PR #292 → PR #298 → PR #299 → PR #300 → PR #301

## Customer-facing sequence

1. Customer opens an invoice belonging to their own customer account.
2. `GET /api/invoices/:id/balance` returns the customer-visible financial breakdown in integer IRR:
   - gross invoice amount;
   - verified invoice-payment receipts already applied;
   - customer advances already applied;
   - remaining amount due;
   - verified customer advance still available in the same BillingCase;
   - active payment-attempt status and, only for an unexpired `REDIRECT_READY` attempt, a resumable Zarinpal Sandbox URL.
3. If an advance is available and the invoice still has an amount due, customer explicitly selects Apply advance.
4. `POST /api/invoices/:id/apply-advance` checks customer ownership, payable invoice status, legacy prepayment and legacy Payment evidence, then calls the shared-fence advance application service.
5. The UI refreshes the balance. It does not mark the invoice paid.
6. If remaining due is positive and no unapplied advance or active attempt remains, the customer starts payment through `POST /api/payments/zarinpal/initiate`.
7. The backend reserves exactly the remaining due under the BillingCase fence, commits, then calls the Zarinpal Sandbox provider.
8. Browser callback is verified server-side, the receipt is persisted and classified as invoice payment application, then the customer is redirected to a result page and can return to the exact invoice.

## Invariants

- The gross invoice total is displayed separately and is never assumed to be the payable amount.
- Remaining due = gross invoice amount − verified invoice-payment applications − advance applications.
- Customer advance is a liability until applied; it is not revenue, commission, technician income or wallet credit.
- An advance can be applied only to the invoice in its own BillingCase.
- An unapplied verified advance must be applied before initiating payment for the remaining invoice amount.
- Advance application and payment-attempt reservation use the same BillingCase write fence.
- Any live or review-required payment attempt in the same BillingCase blocks duplicate payment and advance application, including a pre-invoice CUSTOMER_ADVANCE attempt whose activeInvoiceId is null.
- An unexpired `REDIRECT_READY` payment attempt can be resumed; a new attempt is not created.
- Browser callback status is untrusted. Only server-side Zarinpal verification may create a verified receipt.
- A verified receipt is not a settlement journal and does not mark the invoice `PAID`.
- All amounts are safe integer IRR. No toman, floating-point, USD or silent historical conversion.

## Fail-closed legacy guards

- Legacy `Payment` rows block customer balance display, advance application and new Zarinpal initiation until reconciled.
- Legacy prepayment markers and associated WalletTransaction/WalletLedger evidence block the flow until reconciled.
- The Zarinpal reservation service repeats legacy prepayment checks inside the transaction and D1 SQL boundary.
- Active payment attempts and orphan receipts block a new reservation.

## API ownership

- Balance GET: authenticated customer who owns the invoice only.
- Advance POST: authenticated customer who owns the invoice only; rate-limited.
- Zarinpal initiate: existing customer invoice ownership checks plus idempotency key.
- Callback: server-verified provider event; redirect context is derived from the persisted attempt/invoice relation, not from browser-supplied invoice or job identity.

## Explicit non-goals

This flow does not post gross-first settlement journals, split technician/platform/tax amounts, create wallet balances, perform refunds, or mark invoices paid. The full gross invoice amount must enter the clearing/settlement account first; balanced allocation journals follow only after immutable owner-approved policy and journal/outbox adapters are implemented.

## Remaining work

1. PostgreSQL concurrency/failure-injection tests for application vs reservation and callback vs reservation; D1/SQLite now covers callback receipt classification under the shared fence.
2. External Zarinpal Sandbox round-trip with real Sandbox credentials.
3. Gross-first settlement posting and D1/PostgreSQL journal/outbox parity.
4. Cancellation/refund/credit disposition and legacy payment/prepayment reconciliation.
5. Independent financial review and exact final-head validation before any merge decision.

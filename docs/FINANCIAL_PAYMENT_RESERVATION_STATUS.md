# Invoice payment reservation — financial serialization boundary

Last reviewed: 2026-12-27  
Candidate stack: PR #292 → PR #298 → PR #299 → PR #300 → PR #301

## Purpose

Prevent a payment amount from becoming stale while a customer advance is applied to the same invoice. The payment attempt and advance application must serialize against one shared BillingCase row before either mutates financial state.

## Shared fence

Advance application, payment-attempt reservation and verified callback receipt ingestion now take the same write lock by updating BillingCase.updatedAt inside their atomic transaction:

- Prisma/PostgreSQL: BillingCase.updateMany inside a Serializable transaction, followed by a fresh amount-due read.
- D1: UPDATE BillingCase is the first statement in the same D1 batch as the conditional financial insert or verified-receipt classification, followed by a changes() assertion.
- Zarinpal callback receipt ingestion acquires the same fence before clearing the active attempt and inserting the receipt/application; therefore a concurrent advance application or new payment reservation cannot pass between attempt completion and receipt classification.

This is an internal serialization fence. Any future operation that changes invoice amount due, applies an advance, or reserves a payment attempt must acquire the same BillingCase fence first. Active-attempt checks are BillingCase-wide, not invoice-only: a pre-invoice CUSTOMER_ADVANCE attempt with activeInvoiceId=null also blocks invoice payment and advance application.

## Payment-attempt reservation

src/lib/finance/payment-attempt-reservation.ts:
- resolves current invoice/BillingCase/customer identity;
- locks the BillingCase row;
- re-reads verified invoice-payment and advance-application evidence;
- blocks when an unapplied customer advance exists or due is zero;
- reserves the active invoice slot with amount equal to the exact remaining due;
- uses idempotency key and request fingerprint;
- leaves provider network calls outside the database transaction.

D1 uses a conditional INSERT ... SELECT and a post-write assertion. Its SQL rechecks current invoice due, active attempt absence, unapplied advance absence, and orphan receipt absence inside the same batch.

The Zarinpal initiation route now calls this reservation service; it no longer reads amount due and creates PaymentAttempt as separate non-atomic operations.

## Advance application integration

The internal advance application service from PR #299 now updates the same BillingCase.updatedAt fence before re-reading the invoice balance and checking for an active PaymentAttempt. Its D1 batch starts with the same BillingCase update and its insert predicates independently reject an active attempt.

The customer-facing apply-advance API and invoice UI are implemented in child PR #301. The UI shows the verified financial breakdown, applies same-case advance explicitly, initiates only the remaining due through Zarinpal Sandbox, resumes an unexpired redirect rather than duplicating it, and returns to the invoice after callback. PR #301 remains Draft pending exact-head workflows.

## Remaining tests / limits

- Prisma/PostgreSQL concurrent reservation-vs-application race.
- D1/SQLite sequential and failure-injection tests now cover same-case advance-then-reserve, stale balance rejection, active-attempt blocking, transaction rollback, and callback receipt/application under the same BillingCase fence. True concurrent transaction scheduling still needs coverage.
- Callback completion vs new reservation ordering.
- Confirmed partial payments, repeated idempotency keys and stale amount due.
- PostgreSQL concurrency/failure-injection for application vs reservation and callback vs reservation.
- External Zarinpal Sandbox request/callback/server-verification round-trip.
- Customer UI/browser journey and legacy prepayment guard validation on PR #301 exact head.

This PR does not mark invoices paid, post settlement journals, split gross invoice amounts, credit wallets, initiate refunds, or move real money. All amounts remain integer IRR. No provider Live activation, production migration, merge or deployment is authorized.

# Invoice Amount Due — implementation status

Last reviewed: 2026-12-27  
Candidate stack: PR #292 → PR #298  
Current child-branch work: read-only amount-due projection and Zarinpal initiation guard

## Owner-approved financial invariants

- Every persisted amount and payment request uses integer IRR (ریال ایران), never toman.
- A customer advance remains a customer liability until it is explicitly and validly applied to an invoice in the same BillingCase.
- An advance is never technician income, platform revenue, commission, wallet credit, or settlement allocation.
- Full gross invoice value must enter the settlement/clearing stage before any beneficiary split. This amount-due work does not change that policy.
- Provider browser redirects are not proof of payment. Only server-to-server provider verification may create a verified receipt.
- A verified receipt is immutable evidence; an application is a separate immutable event.

## What this implementation adds

The new read-only module src/lib/finance/invoice-amount-due.ts provides an invoice balance projection. It:

1. Requires an IRR invoice with financialUnitStatus = VERIFIED_IRR and a matching BillingCase.
2. Subtracts only invoice-payment application rows whose receipt identity, purpose, invoice, customer, BillingCase, currency, verification evidence and amount all match.
3. Subtracts only advance applications whose source advance belongs to the same customer and BillingCase.
4. Validates that invoice-linked receipts are fully represented by application evidence; an orphan receipt is a reconciliation error, not an assumed payment.
5. Validates advance consumption against its original verified receipt and confirmed refund evidence.
6. Rejects cross-case evidence, unsafe/fractional amounts and overpaid invoices.
7. Reports unused advance as a separate liability amount; it never silently subtracts an unapplied advance from the invoice.

The Zarinpal Sandbox initiation route now uses the calculated remaining due, rather than the gross invoice total, when verified prior invoice-payment applications exist. It refuses to initiate another charge when:
- legacy Payment or legacy prepayment evidence requires reconciliation;
- an unapplied verified customer advance still needs explicit application;
- verified evidence already covers the invoice;
- receipt/application evidence is inconsistent or the BillingCase identity differs.

Multiple verified partial invoice payments can therefore be reflected in the remaining due, provided each receipt is fully and correctly applied. A receipt without its matching application is blocked.

## Explicit non-goals / remaining work

This is not yet a transactional advance-application service. The route deliberately blocks payment initiation when an unapplied advance exists. The next implementation step is to add an atomic, idempotent application service with Prisma/PostgreSQL and D1 parity, enforcing the same BillingCase and serializing concurrent applications.

Also not implemented by this change:
- marking an invoice PAID when the arithmetic due reaches zero;
- journal posting, gross-first settlement, platform/technician allocations or wallet credit;
- invoice refund and reversal handling;
- historical prepayment or legacy Payment promotion;
- live Zarinpal connection or actual sandbox transaction certification.

A zero amount due is reported as already covered, but the invoice is not marked paid. That transition must wait for the settlement/journal lifecycle.

## Required tests

- verified partial invoice payment reduces amount due exactly once;
- advance application reduces due only for the same BillingCase;
- unapplied advance remains a liability and blocks gateway initiation;
- orphan or mismatched receipt/application fails closed;
- unsafe, fractional or overpaid totals fail closed;
- legacy prepayment and legacy Payment records remain reconciliation blockers;
- exact-head CI, PostgreSQL migration/build, Cloudflare build, security scans and Docker E2E.

## Release boundary

This code is on the Draft child PR #298, based on the Draft candidate PR #292 branch, not on main. No merge, deployment, production migration, provider Live activation, payout, refund, or movement of funds was performed or authorized.

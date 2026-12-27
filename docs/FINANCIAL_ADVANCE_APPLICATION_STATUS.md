# Customer Advance Application — implementation boundary

Last reviewed: 2026-12-27  
Candidate stack: PR #292 → PR #298 → PR #299

## Owner-approved invariants

- Customer advance is a liability until validly applied to the final invoice in the same BillingCase.
- An advance is never technician income, platform revenue, commission, wallet credit or settlement allocation.
- Only a provider-verified immutable receipt can create an advance.
- Applications and confirmed refunds are append-only evidence.
- All amounts are safe integer IRR.
- Full invoice gross enters clearing before any later beneficiary allocation.

## Implemented in PR #299

src/lib/finance/advance-application-service.ts adds an internal transactional application service.

- Prisma path runs a serializable transaction.
- D1 path uses one conditional batch with post-write assertions.
- Amount is bounded by the current invoice due and the advance balance after prior applications and provider-confirmed refunds.
- Ownership must match across CustomerAdvance, PaymentReceipt, BillingCase and Invoice.
- Application keys are deterministic by advance, invoice and application sequence.
- Active invoice payment attempts block advance application.
- Excess advance remains a customer liability.
- The service does not mark the invoice paid, post journals, credit wallets, allocate commission or initiate refunds.

## Deliberately not exposed to the customer UI yet

Do not wire an endpoint or button until payment-attempt creation and advance application share a race-safe invoice-level serialization boundary.

The current Zarinpal initiation path calculates amount due and then creates PaymentAttempt in separate operations. If an advance-application endpoint were exposed before that boundary is made atomic, a concurrent request could calculate the old due, apply an advance, and then create a stale gross/overstated payment attempt. The service includes active-attempt guards, but that alone does not close the check-then-create race.

Next engineering step:
1. Implement a transactional invoice payment-attempt reservation that rechecks invoice gross, verified applications, BillingCase ownership and active attempt slot in one atomic boundary.
2. Make advance application and payment-attempt reservation mutually exclusive on both Prisma/PostgreSQL and D1.
3. Add failure-injection and concurrency tests for application-vs-initiation races.
4. Only then expose the customer action and use the resulting amount due for the provider request.

## Verification boundary

The service is on Draft PR #299, based on the Draft PR #298 preview branch. CI must pass on the exact final head. The D1 unit test inspects the conditional batch SQL shape; it is not by itself proof of a real concurrent D1 race. No production migration, provider Live activation, real payment, settlement posting, payout, refund, merge or deployment occurred.

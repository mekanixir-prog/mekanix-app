# Financial Billing Case — Phase C Design Decision

**Status:** Proposed implementation decision; review required before enabling payment writes.  
**Working base:** `feat/financial-core-unification-final` at `8285813484c48458703c9d8639955d6f112f7f12`.  
**Scope:** Resolve the identity/lifecycle gap between pre-invoice advances and the invoice eventually issued for the same job.

## 1. Verified current mismatch

The current Prisma schema makes `PaymentReceipt.invoiceId` and `CustomerAdvance.invoiceId` required. The current invoice route only creates an invoice after a job reaches `WAITING_APPROVAL` or `COMPLETED`. The prepay route is deliberately disabled pending a verified receipt and advance lifecycle.

Therefore, a legitimate inspection/travel advance can be collected before an `Invoice` row exists, but the current receipt/advance schema cannot represent that event without inventing an invoice early or attaching the advance to an unrelated invoice. Neither is acceptable.

## 2. Decision: introduce a stable BillingCase per Job

Use a `BillingCase` as the durable billing aggregate for one `Job`. It exists independently of the final invoice and is the identity to which all financial events for that job belong.

Proposed relationships:

- `Job` has zero or one `BillingCase` during rollout; the application creates or obtains it idempotently before any payment attempt.
- `BillingCase.jobId` is unique. The case records customer ownership and lifecycle status; it is not itself an invoice and does not contain guessed totals.
- `Invoice.billingCaseId` is unique and required for newly issued invoices. The existing `Invoice.jobId` unique constraint remains during this phase to preserve compatibility.
- `PaymentReceipt.billingCaseId` is required. `PaymentReceipt.invoiceId` becomes nullable:
  - `CUSTOMER_ADVANCE`: invoiceId is null at collection time; receipt belongs to the BillingCase.
  - `INVOICE_PAYMENT`: invoiceId is required and must point to the invoice belonging to the same BillingCase.
- `CustomerAdvance.billingCaseId` is required. It no longer requires an invoiceId at creation. Its source receipt must be a verified `CUSTOMER_ADVANCE` receipt for the same customer and BillingCase.
- `AdvanceApplication.invoiceId` remains required. Every application must prove that the target invoice belongs to the same BillingCase as the advance.
- A BillingCase may have at most one final invoice in the current one-job/one-invoice commercial model.

This makes the Job/BillingCase identity stable before diagnosis and invoice issuance, while retaining the final Invoice as the immutable commercial demand document.

## 3. Financial invariants

1. A provider callback or browser redirect is not a receipt. A receipt is persisted only after server-to-server provider verification, with provider identity, provider receipt ID, amount, IRR currency, verification evidence hash, and a stable idempotency key.
2. A verified advance is a customer liability, not technician earnings, platform revenue, or a settlement allocation.
3. The final invoice is calculated gross-first from approved pricing inputs. Verified advances are applied to that invoice only through immutable, idempotent `AdvanceApplication` rows.
4. An advance can be applied only to the invoice under its own BillingCase; cross-job or cross-customer application is rejected.
5. Application amount cannot exceed either the remaining invoice due or the advance's remaining unapplied/unrefunded balance.
6. Excess advance remains a customer liability attached to the BillingCase. It cannot be silently recognized as revenue, technician payable, or platform commission. Refund/credit transfer requires its own approved policy and confirmed provider result.
7. Receipt verification, advance creation, application, and invoice due update must be atomic or use a recoverable outbox protocol. Retries must be idempotent.
8. No technician wallet or payout row is written at advance collection time.

## 4. Migration requirements

- Add `BillingCase` and the required foreign keys/indexes to Prisma schema.
- Add equivalent migrations for SQLite/D1 and PostgreSQL; do not assume one dialect's SQL is portable to the other.
- Since the receipt/advance tables are newly introduced on this branch and not yet a production contract, revise their initial migration consistently rather than layering a misleading compatibility migration on top. If any shared database has already applied it, stop and produce a forward-only migration instead.
- Add constraints for IRR-only positive integer amounts and provider identity uniqueness in both dialects.
- Add a migration test that creates a Job/BillingCase, records a pre-invoice advance receipt, creates the final invoice later, and applies the advance to that invoice.
- Add negative tests for a different customer, different BillingCase/job, missing provider verification, duplicate provider receipt, duplicate idempotency key, over-application, and concurrent duplicate application.
- Do not apply migrations to production or shared databases. No backfill or historical-data conversion is included in this phase.

## 5. Implementation order

A. Schema and migration parity for BillingCase and nullable receipt invoice linkage.  
B. Idempotent BillingCase resolver/create operation tied to an authorized Job.  
C. PaymentAttempt lifecycle and provider verification adapter contract; no simulator may be treated as provider verification.  
D. Atomic verified receipt + CustomerAdvance persistence for pre-invoice advances.  
E. Final invoice linkage and transactional advance application.  
F. Gross-first settlement and balanced journal, using only approved commercial allocation policy.  
G. Refund/credit transfer and legacy reconciliation.  
H. Cross-route, UI, reporting, concurrency, and end-to-end acceptance.

## 6. Explicitly out of scope / prohibited

- Do not create a draft/fake Invoice solely to satisfy the old foreign key.
- Do not set `invoiceId` to a placeholder or unrelated invoice.
- Do not mark a receipt verified from client input, a simulator response, or a local database row alone.
- Do not write technician wallet earnings, commission, settlement, or revenue when an advance is collected.
- Do not enable the prepay endpoint until the full receipt → advance → invoice application path passes the acceptance tests.
- No production migration, provider activation, payout, refund, merge, or deployment is authorized by this design note.

## 7. Release gate

This decision document is not implementation completion. The branch remains non-releasable until schema/migration parity, provider verification, idempotency/concurrency, advance application, settlement journal balance, refund/reconciliation, and all affected API/UI/E2E paths are implemented and independently reviewed on the exact final commit.

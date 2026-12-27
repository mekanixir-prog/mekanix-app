# Financial Billing Case — Phase C Design Decision

**Status:** BillingCase schema, migrations, atomic invoice linkage and database guards are implemented in PR #292; independent review and provider/service acceptance remain required before enabling payment writes.  
**Working base:** `feat/financial-core-unification-final` at `8285813484c48458703c9d8639955d6f112f7f12`.  
**Scope:** Resolve the identity/lifecycle gap between pre-invoice advances and the invoice eventually issued for the same job.

## 1. Original mismatch and current resolution

At the time this decision was drafted, `PaymentReceipt.invoiceId` and `CustomerAdvance.invoiceId` were required, even though the invoice route creates an invoice only after a job reaches `WAITING_APPROVAL` or `COMPLETED`. That made a legitimate pre-invoice inspection/travel advance impossible to represent safely.

PR #292 resolves this schema mismatch: a `BillingCase` is created for the Job before the final Invoice, `PaymentReceipt.invoiceId` is nullable for `CUSTOMER_ADVANCE`, and `CustomerAdvance` is linked to the same BillingCase. The prepay route remains deliberately disabled because schema support is not provider verification, transactional receipt ingestion, or a complete advance application lifecycle.

## 2. Decision: introduce a stable BillingCase per Job

Use a `BillingCase` as the durable billing aggregate for one `Job`. It exists independently of the final invoice and is the identity to which all financial events for that job belong.

Proposed relationships:

- `Job` has zero or one `BillingCase` during rollout; the application creates or obtains it idempotently before any payment attempt.
- `BillingCase.jobId` is unique and `BillingCase.customerId` is required. The case is created before payment and records the owning customer; it is not itself an invoice and contains no guessed totals.
- `BillingCase.invoiceId` is nullable and unique. It links the BillingCase to the final invoice once that invoice is issued. This direction avoids rebuilding the legacy Invoice table and keeps the invoice's existing `jobId` unique constraint intact.
- `PaymentReceipt.billingCaseId` is required. `PaymentReceipt.invoiceId` is nullable:
  - `CUSTOMER_ADVANCE`: invoiceId is null at collection time; receipt belongs to the BillingCase.
  - `INVOICE_PAYMENT`: invoiceId is required and must point to the invoice linked by that BillingCase.
- `CustomerAdvance.billingCaseId` is required. `CustomerAdvance` has no invoiceId column: the BillingCase is the sole durable link to the eventual invoice. Its source receipt must be a verified `CUSTOMER_ADVANCE` receipt for the same customer and BillingCase.
- `AdvanceApplication.invoiceId` remains required. Every application must prove that the target invoice equals the invoice linked by the advance's BillingCase.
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
- The forward migration `20261216000000_financial_billing_cases` preserves prior receipt/advance evidence, creates BillingCase records for every existing invoice/job, makes PaymentReceipt.invoiceId nullable, and removes the redundant CustomerAdvance.invoiceId column while requiring BillingCase identity. It does not create fake invoices.
- Add constraints for IRR-only positive integer amounts and provider identity uniqueness in both dialects.
- Add a migration test that creates a Job/BillingCase, records a pre-invoice advance receipt, creates the final invoice later, and applies the advance to that invoice.
- Add negative tests for a different customer, different BillingCase/job, missing provider verification, duplicate provider receipt, duplicate idempotency key, over-application, and concurrent duplicate application.
- Do not apply migrations to production or shared databases. The forward migration performs only the structural BillingCase association backfill for existing invoice-linked receipts/advances; it does not verify payment-provider evidence, convert legacy Decimal amounts, reconcile technician wallet balances, or rewrite legacy prepayment history. Applying this migration to any shared or production database remains separately gated.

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


## 8. Implementation progress

- [x] Added the Prisma BillingCase model with a unique Job identity and optional unique link to the eventual Invoice.
- [x] Added required BillingCase foreign keys to PaymentReceipt and CustomerAdvance; PaymentReceipt.invoiceId is nullable for pre-invoice advances and CustomerAdvance has no invoiceId field.
- [x] Added separate SQLite/D1 and PostgreSQL forward migrations, backfilling every existing invoice/job to BillingCase through Invoice → Job → ServiceRequest → Customer. Legacy receipt/advance rows are preserved; mismatched ownership or missing mappings fail closed.
- [x] Added idempotent BillingCase resolution with Job-owner validation and safe concurrent-create recovery.
- [x] Bound direct invoice issuance and the atomic Prisma/D1 Job-status invoice transition to the same BillingCase; both direct and Job-status D1 paths create the case, insert the invoice, and link them in one atomic batch, while Prisma uses a single transaction.
- [x] Added unit tests for BillingCase ownership/race handling and D1 integration coverage for atomic BillingCase + invoice creation.
- [x] Corrected direct invoice issuance so Invoice creation and BillingCase linking cannot commit separately; added route coverage asserting the Prisma transaction boundary.
- [x] Added equivalent D1 and PostgreSQL database guards for BillingCase ownership/invoice linkage, receipt/customer/case consistency, same-case payment and advance applications, and append-only receipts/advances/applications/refunds.
- [x] Extended the isolated D1 and PostgreSQL constraint probes with negative cross-customer, cross-case, wrong-purpose and immutable-record cases.
- [x] Added matching SQLite/D1 and PostgreSQL CHECK constraints rejecting blank or whitespace-only provider identity, receipt identity, source-event key, verification evidence, application idempotency key, refund idempotency key and refund evidence; added negative probes for each.
- [x] Added D1 migration fixtures for legacy backfill and pre-invoice advance creation; added PostgreSQL tests for the pre-invoice advance → invoice-link lifecycle.
- [x] Historical checks on `d4bc87b5cfd811574104782f2fa82e599e9a256a` passed for CI, Production Readiness, PostgreSQL Migration + Build, Cloudflare Worker, Docker Build/Compose/Health, browser E2E, real HTTP business flow, k6 smoke, OWASP ZAP baseline, PostgreSQL outage/fail-closed recovery, CodeQL and Secret Scan. These results predate the later atomicity, integrity-trigger, migration-validation and dependency-lockfile changes; they do not certify the current head.
- [x] Pin Vite to patched `8.3.7` and regenerate `bun.lock`; the resolved lockfile now contains `rolldown@1.2.19` (fixed release line for Vite 8). Exact-head `bun audit` and all workflows must still pass after the dependency change.
- [ ] Full 10/50/100 VU load profile remains skipped; do not infer full-load capacity from the k6 smoke result.
- [ ] Implement trusted provider verification and transactional receipt ingestion/application; keep prepay endpoint disabled until end-to-end gates pass.

# MEKANIX — Verified Receipt & Customer Advance Schema

**Implementation branch:** `feat/financial-core-unification`  
**Migrations:** `20261215000000_financial_receipts_advances` + `20261216000000_financial_billing_cases`  
**Authorization:** Owner approved additive Prisma schema and non-production SQLite/D1 + PostgreSQL migration implementation on 2026-12-15. This does not authorize applying migrations to any production or shared database.

## 1. Storage decision

- New receipt and application records use Prisma `BigInt` and integer IRR.
- Existing legacy `Decimal` columns and records are unchanged.
- No Decimal-to-BigInt conversion, historical backfill, wallet reconciliation, or dual-write was added.
- Receipt rows represent provider-verified receipts only. Pending/failed attempts remain in the existing `PaymentGatewayLog`; callback payload text is not treated as receipt proof.
- No mutable cached customer-advance balance is stored. Available advance is derived from the verified receipt less append-only applications and confirmed refunds.

## 2. Additive models

| Model | Purpose | Important constraints |
|---|---|---|
| `BillingCase` | Stable billing identity for one Job, created before an Invoice exists | Unique Job; customer ownership; optional unique link to the final Invoice |
| `PaymentReceipt` | Normalized verified receipt tied to one customer and BillingCase | Provider + provider receipt ID unique; source event key unique; optional gateway attempt unique; positive safe-integer IRR; currency fixed to IRR; invoice optional only for pre-invoice advances |
| `CustomerAdvance` | Customer liability created from one advance-purpose receipt | One advance per receipt; required BillingCase; no duplicate invoiceId field (BillingCase owns the eventual invoice link) |
| `InvoicePaymentApplication` | Apply an invoice-payment receipt, including partial application | Integer IRR amount; idempotency key unique; multiple rows/receipts per invoice allowed |
| `AdvanceApplication` | Apply advance against an invoice | Integer IRR amount; idempotency key unique; multiple applications retained independently |
| `AdvanceRefund` | Confirmed refund evidence only | Integer IRR amount; idempotency key unique; optional provider + provider refund ID are unique within that provider namespace; the two identity fields must either both be present or both be null; confirmation evidence hash and timestamp required |

The existing `Payment.invoiceId @unique` constraint is deliberately untouched. Multiple receipts and partial payments use the new application records rather than rewriting the legacy Payment model.

## 3. Required service invariants

The database schema provides foreign keys, restrictive deletion, unique identities, indexes, and amount/currency/purpose checks. The following cross-row invariants must be enforced by the future transactional service; the schema alone does not claim to enforce them:

1. `BillingCase` is resolved/created idempotently for the authorized Job before any attempt or receipt is recorded. Its customer must match the Job's ServiceRequest owner.
2. `PaymentReceipt` is created only after server-to-server verification. Its provider, provider receipt identity, amount, BillingCase, customer, evidence digest and verified timestamp come from trusted server-side evidence, never a client callback.
3. `CUSTOMER_ADVANCE` receipts create exactly one `CustomerAdvance`; they must not also be recorded as invoice-payment applications. The receipt has null invoiceId at collection time; CustomerAdvance has no invoiceId column.
4. `INVOICE_PAYMENT` receipts may be applied only through `InvoicePaymentApplication`; they must not create a `CustomerAdvance`, and they require the final invoice.
5. The receipt's BillingCase and customer must match the Job → ServiceRequest ownership chain. Once the invoice exists, it must be the invoice linked to that BillingCase.
6. Every `AdvanceApplication.invoiceId` must equal the invoice linked to the advance's BillingCase. An advance cannot be transferred to another Job or BillingCase.
7. In one database transaction, aggregate prior applications and confirmed refunds, verify the remaining receipt balance and invoice due, and insert the application with its idempotency key. A read-then-write check outside the transaction is insufficient.
8. Only confirmed refunds are represented in `AdvanceRefund`. Pending/failed refund attempts do not reduce available advance.
9. Available advance is derived as receipt amount minus applications minus confirmed refunds. Any positive remainder stays a customer liability; this schema does not decide refund versus carry-forward policy.
10. `BigInt` values are serialized as canonical decimal strings at JSON boundaries. Application-level safe-integer checks remain required where JavaScript numbers are used.
11. No ordinary application path may update or delete receipt/application/refund evidence. Corrections must be represented by linked compensating records.

The SQL migrations add CHECK constraints for positive amounts, the JavaScript safe-integer ceiling, IRR-only receipt currency, and the two allowed receipt purposes. Prisma's schema language does not express all of these CHECK constraints; they are intentionally provider-specific migration constraints and are covered by the local D1 probe. The PostgreSQL migration is exercised by the full PostgreSQL CI migration deployment.

## 4. Migration tracks

- SQLite / Cloudflare D1: `prisma/migrations/20261215000000_financial_receipts_advances/migration.sql`, then `prisma/migrations/20261216000000_financial_billing_cases/migration.sql`
- PostgreSQL: `prisma/migrations-postgresql/20261215000000_financial_receipts_advances/migration.sql`, then `prisma/migrations-postgresql/20261216000000_financial_billing_cases/migration.sql`

The first migration adds receipt/advance evidence tables. The second adds BillingCase, backfills a stable case for every existing invoice/job, makes PaymentReceipt.invoiceId nullable, and removes the redundant CustomerAdvance.invoiceId column while requiring BillingCase identity. It does not create placeholder invoices or cast legacy financial columns. Foreign keys use restrictive deletion semantics so historical receipt/application evidence cannot be removed by deleting a parent.

## 5. Verification

- `scripts/test-financial-core-local-d1.sh` applies both committed SQLite migrations to Wrangler's isolated local D1 database. It seeds legacy invoice-linked receipt/advance rows before the BillingCase migration and checks their re-association, then exercises a new advance before invoice creation and links the same BillingCase to the later invoice.
- The D1 probe verifies BigInt-range integer storage, one-to-one advance creation, invoice-payment application, advance application, confirmed refund evidence, provider-scoped duplicate refund identity rejection, cross-provider refund-ID reuse, provider/refund pair validation, duplicate idempotency rejection, positive amount checks, safe-integer bound, IRR-only currency, receipt-purpose validation and foreign-key enforcement.
- `.github/workflows/cloudflare-build.yml` runs this probe; it does not deploy.
- PostgreSQL CI switches to the PostgreSQL schema, copies the complete PostgreSQL migration track and runs `prisma migrate deploy` against its ephemeral PostgreSQL 16 service before tests/build. Its constraint test now creates a BillingCase before the invoice, stores an advance, then issues and links the invoice.
- CI results are test evidence only. No production database, remote D1, real receipt, bank record or production row was accessed.

## 6. Deliberate non-goals / remaining work

This change is the additive persistence foundation, not a complete payment or settlement implementation. It does **not** add:
- a real provider verification adapter or activate a gateway;
- API routes or UI that create receipts, advances, applications or refunds;
- a transactional advance-application service or its concurrency locks;
- immutable invoice snapshot/versioning;
- gross-first settlement allocation, production chart of accounts, or production journal/outbox adapters;
- cancellation/refund policy, payout logic, wallet release, or money movement;
- historical reconciliation/backfill or any production migration.

Next implementation sequence: (C) trusted provider verification + idempotent receipt ingestion; (D) transactional receipt classification and advance/payment application with concurrency controls; (E) immutable invoice snapshot and gross-first settlement; (F) production journal/outbox adapters and compensating refund flow; (G) legacy reconciliation and cutover under separate authorization.


## 7. BillingCase forward migration

The migration `20261216000000_financial_billing_cases` addresses the timing defect in the original receipt schema:

- A Job has a stable, unique BillingCase identity independent of Invoice issuance.
- A BillingCase is owned by the Customer who owns the Job's ServiceRequest.
- BillingCase.invoiceId is nullable and unique; it is populated only when the final Invoice is issued.
- A pre-invoice advance receipt references BillingCase and keeps invoiceId NULL. CustomerAdvance has no invoiceId column; its BillingCase is the sole invoice association.
- An invoice-payment receipt requires an invoice and is tied to the same BillingCase.
- Every existing invoice/job is backfilled to a BillingCase; legacy receipt/advance rows are associated with that BillingCase using the existing Invoice → Job → ServiceRequest → Customer chain. Existing advance receipt invoiceId is cleared after that association is preserved by BillingCase.invoiceId; CustomerAdvance's redundant invoiceId column is removed.
- The D1 test fixture verifies both forward migration of legacy evidence and the pre-invoice advance → later invoice sequence. PostgreSQL CI verifies the same runtime lifecycle on its ephemeral database.

The prepayment endpoint remains disabled. This schema change does not constitute provider verification, an advance-ingestion service, transactional application, or settlement completion.


## 8. Database-enforced case ownership and immutability

The BillingCase forward migration installs equivalent SQLite/D1 triggers and PostgreSQL trigger functions:

- A BillingCase invoice link may be set only to an Invoice belonging to the same Job and owning Customer, and cannot later be cleared or reassigned.
- A PaymentReceipt must use the BillingCase's customer. An invoice-payment receipt must reference the invoice already linked to that BillingCase; a customer-advance receipt must keep invoiceId NULL.
- A CustomerAdvance can only be created from a CUSTOMER_ADVANCE receipt with the exact same customer and BillingCase.
- An InvoicePaymentApplication can only consume an INVOICE_PAYMENT receipt for the invoice linked to that receipt's BillingCase.
- An AdvanceApplication can only apply an advance to the invoice linked to that advance's BillingCase.
- Verified receipts, customer advances, applications and confirmed refunds are append-only. Corrections must be represented by linked compensating records rather than UPDATE/DELETE.

The isolated D1 probe and PostgreSQL constraint test include negative cross-customer, cross-case, wrong-purpose and immutable-record cases. These database guards do not replace the remaining transactional service requirements: cumulative application caps, concurrent oversubscription prevention, trusted provider verification, settlement posting and refund confirmation still require their own application-level transaction boundaries.

# MEKANIX — Verified Receipt & Customer Advance Schema

**Implementation branch:** `feat/financial-core-unification`  
**Migration:** `20261215000000_financial_receipts_advances`  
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
| `PaymentReceipt` | Normalized verified receipt tied to one customer and invoice | Provider + provider receipt ID unique; source event key unique; optional gateway attempt unique; positive safe-integer IRR; currency fixed to IRR |
| `CustomerAdvance` | Customer liability created from one advance-purpose receipt | One advance per receipt; customer and invoice references retained |
| `InvoicePaymentApplication` | Apply an invoice-payment receipt, including partial application | Integer IRR amount; idempotency key unique; multiple rows/receipts per invoice allowed |
| `AdvanceApplication` | Apply advance against an invoice | Integer IRR amount; idempotency key unique; multiple applications retained independently |
| `AdvanceRefund` | Confirmed refund evidence only | Integer IRR amount; idempotency key unique; optional provider + provider refund ID are unique within that provider namespace; the two identity fields must either both be present or both be null; confirmation evidence hash and timestamp required |

The existing `Payment.invoiceId @unique` constraint is deliberately untouched. Multiple receipts and partial payments use the new application records rather than rewriting the legacy Payment model.

## 3. Required service invariants

The database schema provides foreign keys, restrictive deletion, unique identities, indexes, and amount/currency/purpose checks. The following cross-row invariants must be enforced by the future transactional service; the schema alone does not claim to enforce them:

1. `PaymentReceipt` is created only after server-to-server verification. Its provider, provider receipt identity, amount, invoice, customer, evidence digest and verified timestamp come from trusted server-side evidence, never a client callback.
2. `CUSTOMER_ADVANCE` receipts create exactly one `CustomerAdvance`; they must not also be recorded as invoice-payment applications.
3. `INVOICE_PAYMENT` receipts may be applied only through `InvoicePaymentApplication`; they must not create a `CustomerAdvance`.
4. The receipt's customer and invoice must match the customer who owns the invoice through the Job → ServiceRequest relationship.
5. Every `AdvanceApplication.invoiceId` must equal the original receipt/advance invoice. An advance cannot be transferred to another invoice.
6. In one database transaction, aggregate prior applications and confirmed refunds, verify the remaining receipt balance and invoice due, and insert the application with its idempotency key. A read-then-write check outside the transaction is insufficient.
7. Only confirmed refunds are represented in `AdvanceRefund`. Pending/failed refund attempts do not reduce available advance.
8. Available advance is derived as receipt amount minus applications minus confirmed refunds. Any positive remainder stays a customer liability; this schema does not decide refund versus carry-forward policy.
9. `BigInt` values are serialized as canonical decimal strings at JSON boundaries. Application-level safe-integer checks remain required where JavaScript numbers are used.
10. No ordinary application path may update or delete receipt/application/refund evidence. Corrections must be represented by linked compensating records.

The SQL migrations add CHECK constraints for positive amounts, the JavaScript safe-integer ceiling, IRR-only receipt currency, the two allowed receipt purposes, nonblank provider/receipt/source-event/evidence identities, and nonblank idempotency/evidence keys on applications and confirmed refunds. NOT NULL alone is insufficient because it accepts empty or whitespace-only text. Prisma's schema language does not express all of these CHECK constraints; they are intentionally provider-specific migration constraints and are covered by the local D1 probe and PostgreSQL negative constraint suite.

## 4. Migration tracks

- SQLite / Cloudflare D1: `prisma/migrations/20261215000000_financial_receipts_advances/migration.sql`
- PostgreSQL: `prisma/migrations-postgresql/20261215000000_financial_receipts_advances/migration.sql`

Both are additive. They create new tables and indexes only; they do not alter or cast legacy financial columns. Foreign keys use restrictive deletion semantics so historical receipt/application evidence cannot be removed by deleting a parent invoice/customer/attempt.

## 5. Verification

- `scripts/test-financial-core-local-d1.sh` applies the exact committed SQLite migration to Wrangler's isolated local D1 database, using only minimal test-owned parent tables.
- The D1 probe verifies BigInt-range integer storage, one-to-one advance creation, invoice-payment application, advance application, confirmed refund evidence, provider-scoped duplicate refund identity rejection, cross-provider refund-ID reuse, provider/refund pair validation, duplicate idempotency rejection, blank/whitespace-only receipt identities and evidence, blank application/refund idempotency and evidence keys, positive amount checks, safe-integer bound, IRR-only currency, receipt-purpose validation and foreign-key enforcement.
- `.github/workflows/cloudflare-build.yml` runs this probe; it does not deploy.
- PostgreSQL CI switches to the PostgreSQL schema, copies the complete PostgreSQL migration track and runs `prisma migrate deploy` against its ephemeral PostgreSQL 16 service before tests/build.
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

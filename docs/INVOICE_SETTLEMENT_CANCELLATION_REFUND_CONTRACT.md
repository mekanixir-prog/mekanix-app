# MEKANIX — Invoice Settlement, Cancellation & Refund Contract

**Status:** Draft engineering contract — owner policy approval required before implementation  
**Prepared against:** canonical MEKANIX financial stack, reviewed 2026-12-30; implementation evidence is tracked in `docs/FINANCIAL_LEDGER_IMPLEMENTATION_STATUS.md`  
**Related contracts:** `PAYMENT_LIFECYCLE_CONTRACT_2026-11-03.md`, `FINANCIAL_RECORD_PROVENANCE_CONTRACT.md`  
**Scope:** Repair-job invoice, inspection/travel prepayment, settlement allocation, cancellation, invoice voiding, refunds and customer credit.

> This document is a design contract, not implementation evidence. It does not approve commission rates, beneficiary shares, tax, cancellation fees, refund timing, provider activation, production migrations, historical-data conversion or movement of funds. All money values in this contract are integer IRR only.

> **Current implementation boundary (2026-12-30):** The schema contains an append-only `AdvanceRefund` record for a provider-confirmed advance refund; it does not contain a durable RefundAttempt lifecycle, a generic RefundConfirmation lifecycle for invoice payments, a provider refund API/worker, or the linked compensating-ledger posting flow. The enum value `REFUNDED` is not proof of any of these. Do not describe the refund/cancellation feature as implemented until the missing pieces are present and tested.

> **Legacy PREPAY hold is not a payout policy:** the former hard-coded 12-hour `holdUntil` write on job completion and the GET-triggered wallet release fallback have been removed. The scheduled Prisma/D1 release adapters remain intentional no-ops; historical PREPAY rows and wallet aggregates stay untouched pending verified receipt, customer-advance liability, invoice application, gross-first settlement and reconciliation.

> **CommercialPolicy defaults are not owner decisions:** default tax (10%), commission (12% passenger / 10% heavy), weekly payout cadence, 48-hour dispute window, 3-business-day delay, 1,000,000 IRR minimum withdrawal and the current VIP `refundMode` are disabled compatibility/preview defaults. They do not approve tax, commission, payout timing, withdrawal limits or a VIP refund formula. Keep all related execution disabled until the owner/legal policy is explicitly approved.

## 1. Decisions already confirmed by the business owner

The following two rules are approved and must be treated as invariants:

1. **Gross-first settlement.** The full gross invoice amount is recognized into a settlement-clearing boundary first. Only then is it allocated among the explicitly approved beneficiaries and destinations. Gross invoice value is not synonymous with mechanic earnings.
2. **Prepayment is an advance against the same invoice.** Inspection/travel prepayment reduces the customer's remaining payable amount. Its original receipt and provenance remain independently traceable. It is not extra revenue, must not be collected again, and must not trigger final mechanic/platform allocation before invoice settlement.

The following conservative handling is also adopted as a safety default pending owner policy: any prepayment exceeding the final invoice total remains a customer liability/credit. It is not revenue and is not allocated to the platform or technician. Refund versus carry-forward requires an explicit customer/owner policy.

## 2. Current source observations at the reviewed baseline

These are source-code observations, not production-state claims:

- **At the PR #259 source baseline, before PR #288 containment:** `src/app/api/prepay/route.ts` computed commission immediately and called the atomic prepay writer.
- **At that same baseline:** `src/lib/prepay-atomic.ts` recorded prepayment, commission and technician net pending-wallet effects, including mechanic aggregates. This conflicts with the approved advance-credit rule. PR #288 removes this writer from its branch and blocks the legacy prepayment POST path.
- **At the PR #259 source baseline:** `src/app/api/invoices/route.ts` calculated invoice components but did not apply prior prepayment as a credit to the amount due. PR #288 adds fail-closed reconciliation guards; it does not yet implement verified advance application.
- `src/app/api/invoices/[id]/route.ts` permits sending a draft invoice but does not support invoice cancellation/voiding. Its comments state that `InvoiceStatus` has no `CANCELLED` value.
- `src/app/api/payments/route.ts` is a simulator path guarded from production. The reviewed flow can mark invoice/job complete but is not a complete invoice settlement allocation lifecycle.
- `src/app/api/admin/[resource]/[id]/route.ts` deliberately rejects generic payment-status edits with `409 PAYMENT_STATUS_REQUIRES_RECONCILIATION`.
- The schema has `PaymentStatus.REFUNDED`, but an enum value is not a refund workflow. No first-class refund-attempt / provider-confirmed refund lifecycle was established in this audit.

## 3. Terms and accounting boundaries

- **Invoice gross total:** immutable total payable for a specific issued invoice version, before applying customer advances.
- **Customer advance:** verified funds received from the customer before final settlement, held as a liability/credit until linked to an invoice and consumed.
- **Amount due:** invoice gross total minus valid advances applied to that invoice, floored at zero.
- **Settlement clearing:** temporary accounting boundary receiving the gross invoice settlement value before distribution.
- **Allocation:** immutable journaled distribution of invoice value to approved beneficiaries/destinations.
- **Refund requested:** a request has been created; no assertion that money has left the platform.
- **Refund confirmed:** provider or authorized payment rail has confirmed the exact refund amount and reference.
- **Compensating journal:** append-only reversal/correction entries linked to the original journal; never deletion or rewriting of the original financial evidence.

Every persisted money amount must satisfy the repository's financial provenance contract: safe integer IRR with `VERIFIED_IRR` provenance before financial use. Unknown, contradictory or unverified amounts must fail closed.

## 4. Core invariants

1. The server derives every invoice, advance, payment, allocation and refund amount. Clients never authoritatively submit amounts or financial statuses.
2. A prepayment receipt is recorded once and remains traceable by its original payment/receipt identity.
3. An advance can be applied to at most one invoice, and only up to the remaining unapplied amount.
4. An advance applied to an invoice reduces the customer's amount due; it is not collected a second time.
5. The gross invoice is settled and accounted for once. Allocations sum exactly to the eligible gross settlement amount, subject to explicit approved policy and documented rounding.
6. No commission, technician earning or beneficiary allocation is finalized at prepayment time.
7. Every allocation, reversal, refund and customer-credit movement is represented by immutable, linked ledger/journal evidence.
8. No successful payment or refund is inferred from a browser redirect, client claim, local status edit or unverified callback.
9. Every external payment/refund operation has a durable attempt identity and idempotency key before network I/O.
10. Replays, concurrent requests, worker retries and duplicate callbacks cannot create duplicate receipts, allocations or refunds.
11. Invoice versions are immutable once issued or financially referenced. A correction creates a new version/adjustment; it does not overwrite historical amounts.
12. Cancellation does not erase a payment, advance, invoice or ledger record.
13. A refund request does not release a customer liability until provider confirmation. Failed/unknown refund outcomes remain reconcilable.
14. Job status, invoice status, payment status, refund status and ledger state must not be advanced independently into contradictory states.
15. No production payment, provider activation, payout, migration or movement of funds is authorized by this document.

## 5. Calculation rules

For an invoice version:

`amountDue = max(0, invoiceGrossTotal - appliedAdvanceTotal)`

`unappliedAdvance = receivedAdvanceTotal - appliedAdvanceTotal`

The amount due and advance application must be computed with safe integer IRR arithmetic. A negative amount due is forbidden.

At final settlement:

- Confirm that the sum of valid advances applied to this invoice plus the verified final payment equals the invoice gross total, or exceeds it only as an explicitly recorded customer overpayment.
- Move the gross invoice value through settlement clearing.
- Create allocation journal lines according to an approved allocation policy.
- Keep any excess customer funds as a customer liability/credit until refund or carry-forward policy is selected.
- Do not create a second revenue event for the prepayment.

The precise allocation formula, commission basis, tax treatment, parts reimbursement, platform share, technician share, discounts and rounding policy remain owner decisions. Do not infer them from current code or environment variables.

## 6. Lifecycle and scenario matrix

| Scenario | Required behavior | Financial result |
|---|---|---|
| Cancel before any payment | Validate actor and current job state; atomically transition job/request | No financial journal |
| Cancel after advance, before invoice | Stop future work; retain receipt; create customer-advance liability; initiate refund only through a separately verified refund process | No commission or technician earnings |
| Cancel after invoice, before final payment | Void/withdraw the invoice version with reason and actor; retain linked advances as customer credit/liability | No final allocation |
| Invoice total equals applied advances | Mark amount due as zero; settle only after invoice/advance validation; allocate gross exactly once | No second customer charge |
| Invoice total exceeds advances | Collect only remaining amount due; after verified payment, settle gross once and allocate | Advance + final payment = gross |
| Advance exceeds invoice | Apply only up to invoice total; retain excess as customer liability | Excess not allocated |
| Invoice correction before payment | Supersede by a new immutable version; recompute advance application and amount due; retain old version | No overwritten history |
| Payment succeeds, then job is cancelled | Cancellation is not a refund; require policy-based refund/adjustment workflow | Original payment and allocation remain |
| Full refund before allocation | Create refund attempt; on provider confirmation, reverse the corresponding receipt/clearing balance | No allocation |
| Partial refund before allocation | Refund only validated amount within refundable balance | Remaining balance stays traceable |
| Refund after allocation | Create compensating journal entries against original allocation; apply approved clawback/negative-balance policy | Never mutate/delete original allocation |
| Provider refund timeout/unknown result | Keep refund pending/reconciliation-required; query provider using original attempt identity | Do not mark refunded; do not retry as a new refund |
| Duplicate refund callback/retry | Idempotent event processing and unique provider refund identity | One refund effect only |

## 7. State model proposal

These are proposed domain states, not claims about existing Prisma enums.

### Invoice version
`DRAFT -> ISSUED -> PARTIALLY_SETTLED -> SETTLED`

Alternative terminal/review states:
`VOID_REQUESTED | VOIDED | SUPERSEDED | DISPUTED`

### Advance
`RECEIVED -> AVAILABLE -> PARTIALLY_APPLIED -> FULLY_APPLIED`

Alternative states:
`REFUND_PENDING | PARTIALLY_REFUNDED | REFUNDED | RECONCILIATION_REQUIRED`

### Refund attempt
`CREATED -> SUBMISSION_PENDING -> SUBMITTED -> PROVIDER_CONFIRMED`

Alternative/review states:
`SUBMISSION_FAILED | OUTCOME_UNKNOWN | REJECTED | RECONCILIATION_REQUIRED`

A local timeout is not proof of failure. A provider-confirmed refund is required before marking funds returned.

## 8. Proposed persistence boundaries

Names are candidates; schema design must be checked against SQLite/D1 and PostgreSQL parity before migration.

### InvoiceVersion / InvoiceSnapshot
- Invoice ID, version number, immutable line-item/component snapshot, gross total, currency/provenance status, pricing version, issue timestamp, actor and superseded/voided linkage.
- Unique invoice + version.
- Existing invoice compatibility must be assessed before choosing version table versus immutable snapshot JSON plus normalized lines.

### CustomerAdvance
- Customer, job, original verified receipt/payment ID, gross received amount, applied amount, unapplied amount, status and timestamps.
- Unique original receipt association; prevent one receipt being consumed by multiple invoices.
- Keep the receipt immutable; applications are separate records.

### AdvanceApplication
- Advance ID, invoice-version ID, amount applied, idempotency key, actor/time and reversal linkage.
- Unique idempotency key and constraints preventing total applications above received amount or invoice balance.

### Settlement / SettlementAllocation
- Invoice-version ID, gross total, applied advance total, final payment total, settlement state and policy version.
- Allocation lines identify beneficiary/destination, amount, calculation basis, policy version and immutable source references.
- Sum checks and unique settlement identity prevent double allocation.

### LedgerJournal / LedgerJournalLine
- Append-only journal with source event, idempotency key, currency/provenance, effective time, actor/system identity and reversal link.
- Debit/credit lines must balance per journal and currency.
- Existing WalletLedger compatibility and semantics must be audited before introducing or adapting a general ledger.

### RefundAttempt / RefundEvent
- Original payment/receipt identity, optional settlement/allocation references, requested amount, provider, idempotency key, provider refund identity, status, timestamps and sanitized failure/reconciliation fields.
- Never store card PAN, CVV, OTP or provider secrets.
- Refundable balance is derived from verified receipts minus confirmed refunds, not from client input.

### SettlementOutbox
- Durable, uniquely keyed event created atomically with settlement/refund state transitions.
- Bounded retries, dead-letter/manual-review state and safe idempotent handlers.

Do not add all candidate models blindly. First map existing WalletTransaction, WalletLedger, PaymentGatewayLog and outbox semantics; reuse only where their invariants genuinely match.

## 9. Required service/API boundaries

- **Advance receipt:** authenticate payer; derive inspection/travel fees from verified server-side sources; create verified receipt + customer liability; unlock permitted communication; do not create commission or technician earnings.
- **Invoice issue:** freeze invoice version; validate provenance; apply eligible advances exactly once; calculate amount due; require customer approval where applicable.
- **Payment initiation:** create durable attempt before provider network call; amount comes from invoice amount due; no client-supplied amount.
- **Payment verification:** server-to-server verification; exact amount/provider/order matching; idempotent success; atomic payment record + settlement/outbox.
- **Settlement worker/service:** verify all receipt components; clear gross invoice amount; create allocations once using approved policy; release no funds until hold/release policy is approved.
- **Cancellation/void:** enforce role/state matrix; preserve all financial evidence; route outstanding advances and payments into customer liability/refund review.
- **Refund initiation:** enforce refundable balance, original payment linkage, role approval and idempotency; persist before provider network I/O.
- **Refund verification/reconciliation:** server-to-server confirmation; append compensating journal; never mark refunded on request alone.
- **Read APIs:** show customer amount due, applied advance, unapplied credit, payment and refund statuses from authoritative persisted records with financial masking.

## 10. Required tests and acceptance gates

### Arithmetic and provenance
- Reject fractional, negative, unsafe-integer, unverified or non-IRR money.
- Test exact equality, zero due, partial advance, excess advance and maximum safe integer boundaries.
- Verify all displayed and persisted amounts remain integer IRR.

### Idempotency and concurrency
- Two concurrent advance applications cannot consume the same balance.
- Two final-payment callbacks cannot create duplicate Payment or Settlement.
- Worker replay cannot duplicate allocation or wallet credit.
- Duplicate refund request/callback cannot create a second refund.
- Reusing an idempotency key with a different payer, invoice, amount or purpose returns conflict.

### Lifecycle
- Cover every scenario in §6, including cancellation before/after advance, before/after invoice, after payment, partial/full refund and invoice supersession.
- Ensure job completion/warranty cannot occur before the required settlement/approval policy says so.
- Ensure refund and cancellation cannot independently mutate the same financial balance without a compare-and-set boundary.

### Accounting
- Every journal balances.
- Allocation sum equals approved settlement gross.
- Customer advance liability is reduced only by application or provider-confirmed refund.
- Refunds after allocation create linked compensating entries.
- Historical records are never silently rewritten.

### Release gates
1. Owner approves all commercial policy decisions in §11.
2. Schema and atomicity design passes SQLite/D1 and PostgreSQL parity review.
3. Unit, integration, concurrency, replay and failure-injection tests pass.
4. Provider sandbox payment and refund roundtrips pass, including timeout and duplicate callback cases.
5. Backup/restore, reconciliation and operational runbook evidence exists.
6. Production readiness is separately reviewed. CI success alone is insufficient.

## 11. Explicit owner decisions still required

The engineering team must not invent these values or policies:

- Beneficiary list and allocation formula for labor, parts, travel, inspection, emergency work and tax.
- Commission percentage and the exact base to which it applies.
- Whether commission is earned at invoice settlement, after warranty/hold, or at another explicitly approved event.
- Cancellation fee rules by lifecycle stage, actor and reason.
- Who bears gateway fees and whether they are refundable.
- Refund eligibility, approval authority, timelines and customer communication.
- Whether customer excess credit is refunded automatically, offered as carry-forward credit, or requires customer choice.
- Treatment of parts already purchased/installed and work already performed when cancelled.
- Tax calculation, tax beneficiary and refund/credit-note treatment.
- Rounding policy for any percentage allocation.
- Whether final settlement requires customer confirmation in addition to provider payment verification.

Until approved, the implementation must fail closed for any action that depends on an unresolved policy. The conservative excess-advance liability rule in §1 remains the safe default.

## 12. Implementation sequence (no production activation)

1. **Contract approval:** approve the two confirmed rules and resolve §11 policy decisions.
2. **Existing-record mapping:** document how current prepay transactions, wallet ledger entries, aggregates, payments and invoices map to the proposed accounting boundaries. Do not rewrite history.
3. **Domain services and schema design:** define immutable advance, invoice snapshot, settlement, allocation, refund and journal contracts; test D1/PostgreSQL atomicity before migration.
4. **Prepayment correction:** stop early commission/technician earnings; preserve receipt and communication unlock; record customer advance liability.
5. **Invoice crediting:** link advance applications to immutable invoice versions and derive amount due.
6. **Gross-first settlement:** implement verified payment, clearing, policy-driven allocation and idempotent outbox.
7. **Cancellation and refunds:** implement void, refund attempts, provider confirmation, compensating journals and reconciliation.
8. **Operational evidence:** add reports, alerts, reconciliation tools, backup/restore and runbooks.
9. **Staged release:** sandbox only, then separately approved production readiness. No live provider activation or money movement without explicit authorization.

## 13. Non-goals and safety boundaries

- No live payment or refund provider activation.
- No production database migration or historical financial conversion.
- No payout, withdrawal or transfer of funds.
- No changes to `main`.
- No automatic commission, tax, cancellation-fee or refund policy inference.
- No claim of production readiness from source review or CI alone.


## 14. Existing financial-record mapping (source audit)

**Audit basis:** source files fetched at baseline `4dfdeec9b4a7684818eed23bbfa801454d9a9a82`. This section describes the code/schema contract only. No production database or customer/technician records were queried.

| Existing model / field | Current source meaning and behavior | Compatibility with the approved contract | Decision |
|---|---|---|---|
| `Job.prepayPaid`, `prepayPaidAt` | Boolean/time marker set by the prepay writer in the same atomic unit as the wallet records | Useful as a legacy workflow marker, but not proof by itself of a customer advance balance or final invoice application | Retain as historical/workflow evidence; do not treat as the accounting source of truth |
| `Job.inspectionFee`, `travelFee` | Stores the prepay fee components | Can help explain the original prepay amount if provenance is verified; does not identify a customer receipt or remaining customer credit | Preserve; reconcile against original payment evidence before conversion |
| `Job.platformCommission`, `netEarnings` | Current prepay writer calculates and persists commission/net at prepay time | Directly conflicts with “no commission or mechanic earnings finalized at prepayment” | Do not carry these fields forward as authoritative settlement results |
| `WalletTransaction(PREPAY)` | Technician-wallet transaction with gross, commission and net fields; status PENDING; hold/release lifecycle targets its net amount | It is an entitlement/escrow record in the technician wallet, not a customer receipt or customer-advance liability | Do not repurpose it as CustomerAdvance or Payment |
| `WalletTransaction(COMMISSION)` | Separate technician-wallet row with negative net amount and COMPLETED status | Encodes an early commission deduction in the technician wallet; does not establish a balanced platform-revenue journal | Historical evidence only; new settlement policy must decide when/how commission is earned |
| `Wallet.pendingBalance` | Aggregate of held technician net amounts | Not a customer liability account and not settlement clearing | Do not use for customer advances |
| `Wallet.balance` | Technician withdrawable balance | Technician-specific spendable balance; not a general cash/clearing account | Keep within technician-wallet scope |
| `Wallet.totalEarned` | Prepay writer increments this by the **gross** prepayment amount, while pending balance is incremented by **net** | Field label/usage does not consistently mean technician net earnings; reporting can overstate mechanic earnings if interpreted literally | Must not be used as settlement truth without a separately approved redefinition and historical reconciliation |
| `Wallet.totalCommission` | Incremented at prepayment time by the calculated commission | Commission is recorded before final invoice settlement | Do not use as authoritative earned commission under the new rule |
| `WalletLedger` | Wallet-scoped before/after balance history. `HOLD` increments pending balance; `COMMISSION` row carries a negative amount but records no further balance delta; withdrawal/release rows track technician wallet movements | This is not a double-entry general ledger: there are no debit/credit account lines or balancing journal invariant across customer, clearing, platform and technician accounts | Retain as technician-wallet audit trail; do not claim it proves gross-first settlement |
| `Payment` | One optional Payment per Invoice (`invoiceId @unique`); stores payer, amount, method and status | No direct relationship to prepay receipt, multiple payments, advance applications, settlement allocations or refund attempts | Insufficient as the complete settlement/refund domain |
| `Invoice` | One Invoice per Job (`jobId @unique`); total and component amounts; status enum lacks VOIDED/CANCELLED and has REFUNDED | Does not snapshot versions or applied advances; status alone cannot express void/refund lifecycle | Needs version/adjustment and advance-application design |
| `WithdrawalRequest` + `WalletLedger` | Withdrawal request debits technician available balance; rejection credits it back; PAID records bank reference and a zero-delta payout audit row | Useful bounded technician withdrawal flow, but unrelated to customer invoice allocation/refund accounting | Keep separate; do not reuse as customer refund mechanism |

### 14.1 Atomic prepay writer: exact current effect

`src/lib/prepay-atomic.ts` currently validates:

- `gross = inspectionFee + travelFee`
- `gross = commission + net`
- all inputs are safe, non-negative integer amounts

It then atomically:
1. marks the Job prepaid and stores inspection/travel, commission and net values;
2. creates a PENDING `WalletTransaction(PREPAY)` with gross/commission/net;
3. creates a COMPLETED `WalletTransaction(COMMISSION)` with negative net;
4. creates two `WalletLedger` rows (HOLD and COMMISSION);
5. increments `Wallet.pendingBalance` by net, `totalEarned` by gross, and `totalCommission` by commission.

The route is simulator-only and returns 404 in production. Its commission rate is read from environment configuration only after a policy-approved flag is set; this audit does not endorse that rate or its calculation basis.

### 14.2 What the existing records can and cannot prove

- The deterministic idempotency keys and `validatePrepayRecordSet()` can prove internal consistency among the Job marker, two technician-wallet transactions and two wallet-ledger rows.
- They do **not** prove provider-side receipt/settlement, because the reviewed prepay route is a simulator and does not create a `Payment` row or a provider-confirmed customer receipt.
- They do **not** prove a customer-advance liability, an invoice application, or a gross-first allocation.
- The wallet ledger's balance-before/after checks prove a technician-wallet aggregate movement, not balanced accounting across all beneficiaries.
- The invoice route currently issues one invoice per job and does not subtract prepayment. The Payment model's one-to-one invoice relation does not represent multiple receipts/advance applications.

### 14.3 Reuse and migration posture

1. Preserve existing Job, WalletTransaction and WalletLedger rows as historical source evidence; do not rewrite their meaning in place.
2. Do not automatically convert historical PREPAY rows into customer advances. Conversion requires receipt/provider evidence and owner-approved reconciliation rules; current simulator records alone are not proof of actual customer funds received.
3. Do not backfill customer credits from `Job.prepayPaid` or `Wallet.totalEarned` alone.
4. Introduce a separate customer-advance/receipt and application boundary if implementation proceeds, with a durable original receipt identity and immutable application/reversal records.
5. Introduce a separate balanced journal/settlement boundary if gross-first allocation is implemented. Keep technician WalletLedger as a subledger unless a future, explicit design proves it can satisfy general-ledger invariants.
6. Treat `Wallet.totalEarned`, `totalCommission`, and the old Job commission/net fields as legacy aggregates requiring reconciliation before any reporting or migration relies on them.

### 14.4 Evidence limits

This mapping is based on the Prisma schema, source implementations and tests at the stated baseline. Tests use synthetic in-memory SQLite/D1 fixtures. They establish expected code behavior under those fixtures only; they do not establish the contents, correctness or completeness of any deployed database, nor the existence of real customer payments. Production records, provider receipts and live reconciliation remain unverified.


## 15. Double-entry subledger design — technical proposal

**Status:** Proposed architecture for technical review only. This is not a statutory chart of accounts, tax policy, revenue-recognition policy, commission approval or authorization to move funds. Account names are operational control buckets; final taxonomy and accounting treatment require owner/finance approval.

### 15.1 Design boundary

Introduce an append-only, balanced **operational financial subledger** for invoice settlement and customer advances. Do not silently call it the platform's statutory general ledger.

Requirements:
- Integer IRR only for every posted amount.
- At least two lines per journal; total debits equal total credits per journal and currency.
- Each line has one positive amount and exactly one side (DEBIT or CREDIT).
- Posted journals are immutable; corrections use linked reversal journals.
- Every journal references its originating business event and source records.
- Idempotency is enforced at the journal/event boundary.
- Unverified legacy amounts cannot be posted.
- Keep this subledger separate from the technician wallet subledger until a reviewed reconciliation boundary links them.
- Draft/incomplete journal lines never affect balances or financial read APIs.

### 15.2 Candidate operational accounts

These are account roles, not approved beneficiary shares or revenue classifications.

| Account role | Normal balance | Purpose |
|---|---|---|
| GATEWAY_CLEARING | Debit | Amounts confirmed by the provider but not yet reconciled to bank settlement |
| CASH_SETTLEMENT | Debit | Funds confirmed as settled into the platform-controlled bank/cash account, only with bank evidence |
| CUSTOMER_ADVANCE_LIABILITY | Credit | Verified customer funds received before application to an invoice |
| INVOICE_SETTLEMENT_CLEARING | Transient | Temporary boundary through which invoice gross is settled before allocation |
| TECHNICIAN_PAYABLE | Credit | Amount approved for the technician under the owner-approved allocation policy |
| PLATFORM_PAYABLE_OR_REVENUE | Credit | Platform allocation destination; payable vs revenue depends on approved accounting policy |
| PARTS_SUPPLIER_PAYABLE | Credit | Amount payable to an identified supplier only if supplier settlement is in scope and evidenced |
| TAX_PAYABLE | Credit | Tax liability only after tax policy and amount are approved |
| CUSTOMER_REFUND_PAYABLE | Credit | Approved refund obligation not yet confirmed as paid |
| REFUND_SUSPENSE | Either | Temporary reconciliation bucket for ambiguous refund outcomes; never a place to hide unresolved balances |

Do not post to an account whose business treatment is unapproved. Do not assume platform share is revenue, all parts are supplier payable, or a tax amount/rate exists.

### 15.3 Journal templates

Notation: Dr = debit; Cr = credit. A = verified advance received, X = advance applied, G = invoice gross, F = verified final payment, E = excess advance. All variables are non-negative integer IRR.

**A. Verified advance receipt**

Only after server-side payment verification:

- Dr GATEWAY_CLEARING (or CASH_SETTLEMENT only after bank settlement evidence) = A
- Cr CUSTOMER_ADVANCE_LIABILITY = A

No technician wallet credit, commission posting, revenue recognition or settlement allocation occurs here.

**B. Apply an advance during invoice settlement**

For applied amount X:

- Dr CUSTOMER_ADVANCE_LIABILITY = X
- Cr INVOICE_SETTLEMENT_CLEARING = X

This consumes the advance liability exactly once and does not create another cash receipt.

**C. Receive final payment**

For verified final payment F:

- Dr GATEWAY_CLEARING (or CASH_SETTLEMENT after bank evidence) = F
- Cr INVOICE_SETTLEMENT_CLEARING = F

Before allocation, applied advance X plus verified final payment F must equal eligible invoice gross G. If not, do not post allocation; move settlement to reconciliation review.

**D. Allocate settled invoice gross**

After reconciliation, post one allocation journal:

- Dr INVOICE_SETTLEMENT_CLEARING = G
- Cr approved destination account lines whose sum is exactly G.

Destination lines and amounts must come from a versioned, owner-approved allocation policy. This document does not specify percentages, ordering, tax, parts treatment, hold/vesting or rounding.

**E. Excess advance**

If verified advances exceed invoice gross, apply only the amount needed to settle G. The remainder E stays in CUSTOMER_ADVANCE_LIABILITY. Do not allocate E to clearing, technician payable, platform revenue or any beneficiary.

**F. Refund of an unapplied advance**

After an authorized refund is provider-confirmed:

- Dr CUSTOMER_ADVANCE_LIABILITY = confirmed refund amount
- Cr GATEWAY_CLEARING / CASH_SETTLEMENT = confirmed refund amount, according to actual cash/clearing evidence.

If approved-but-unconfirmed refunds are to be recognized as a payable, that recognition event requires owner-approved policy. Do not reduce customer advance liability merely because a refund was requested.

**G. Refund after allocation**

Do not reuse template F. A post-allocation refund requires an approved clawback/negative-balance policy and compensating journals linked to the original allocation. Until then, keep it RECONCILIATION_REQUIRED; do not invent a debit to technician or platform and do not erase the original allocation.

### 15.4 Numerical control equations

For one invoice settlement:

- appliedAdvance + verifiedFinalPayment = invoiceGross
- sum(allocationCredits) = invoiceGross
- sum(allocationDebits) = invoiceGross
- sum(journalDebits) = sum(journalCredits) for every posted journal
- receivedAdvance = appliedAdvance + unappliedAdvance + confirmedAdvanceRefunds (with reversals separately linked and accounted for; never overwrite the original receipt)
- refundableBalance = verifiedReceipts - confirmedRefunds - amounts validly consumed by settlement, derived from immutable records and never client input.

If any equation fails, settlement remains unposted/reconciliation-required. Never force a balancing line to an arbitrary account.

### 15.5 Candidate persistence model

Names and fields are proposals; confirm D1 and PostgreSQL portability before schema work.

**LedgerAccount**
- id, stable unique code, neutral name, accountType, normalSide, active, timestamps.
- No arbitrary account creation from API input.
- Disabling an account must not break historical reads.

**LedgerJournal**
- id, unique journalCode, eventType, sourceType, sourceId, unique idempotencyKey, currency fixed to IRR for this contract, status (DRAFT/POSTED/REVERSED), effectiveAt, postedAt, reversalOfJournalId, policyVersion, createdBy, timestamps.
- Unique source-event identity where the event must post once.
- A posted journal is immutable; no direct update/delete endpoint.

**LedgerJournalLine**
- id, journalId, accountId, side (DEBIT/CREDIT), amountIrr integer, sourceRecordType, sourceRecordId, memo, createdAt.
- Positive safe integer amount; no floating-point or Decimal arithmetic in application accounting.
- Exactly one side per line. Journal equality is validated before POSTED.
- Index by account/time and source reference.

**CustomerAdvance**
- id, customer/user identity, job ID, original verified Payment/PaymentAttempt identity, receivedAmountIrr, appliedAmountIrr (derived/cache only), status, timestamps.
- Unique original receipt association; one receipt cannot create multiple advance roots.
- Original receipt is authoritative; never infer one from a Job boolean.

**AdvanceApplication**
- id, customerAdvanceId, immutable invoice snapshot/version ID, amountIrr, unique idempotencyKey, status, reversalOfApplicationId, actor/time.
- Active applications cannot exceed verified receipt or invoice remaining amount.
- Concurrency requires database uniqueness/conditional updates or a tested transaction/batch strategy.

**InvoiceSnapshot**
- Immutable invoice version/component snapshot, integer IRR totals, source provenance, pricing version, issue actor/time, supersedes/voids links.
- Never overwrite an issued snapshot.

**Settlement**
- Unique invoice snapshot reference, gross IRR, applied advance IRR, verified final payment IRR, allocation policy version, status and journal links.
- One effective settlement per invoice snapshot; adjustments require linked records.

**SettlementAllocation**
- Settlement ID, beneficiary role/identity, account ID, amount IRR, policy version, calculation-basis reference, journal line ID.
- Amounts are server-derived; sum must equal gross exactly.

**RefundAttempt / RefundEvent**
- Original receipt/payment identity, optional settlement/allocation identity, requested IRR amount, provider, idempotency key, provider refund identity, status, timestamps, sanitized error and confirmation reference.
- Request and provider confirmation are separate events. Only confirmed refunds affect confirmed-refund totals.
- Never store card PAN, CVV, OTP, credentials or unnecessary raw callback payload.

### 15.6 Transaction boundaries and D1/PostgreSQL parity

1. Provider network I/O is outside DB transactions. Persist attempt first, call provider, then persist result with a conditional state transition.
2. Advance receipt: verified Payment result, CustomerAdvance, journal header/lines and outbox event commit atomically using the repository's tested DB abstraction.
3. Advance application: application row, remaining-balance guard and journal posting are one atomic unit. Concurrent applications cannot overspend an advance.
4. Settlement: verify payment/advance inputs; create Settlement, allocation rows, balanced journals and outbox event atomically. Failure leaves no partial posted settlement.
5. Refund: persist attempt before provider call. Provider-confirmed refund event and corresponding journal are atomic and idempotent.
6. Do not assume Prisma interactive transactions behave identically in SQLite, D1 and PostgreSQL. Prove equivalent behavior with actual adapters and concurrency/replay tests before selecting persistence shape.
7. Avoid database triggers unsupported or inconsistent across providers. If journal balance cannot be enforced portably by DB constraints, enforce it in one trusted posting service plus immutable posted-state transition, and test that application roles cannot bypass it.

### 15.7 Wallet integration boundary

The new journal is the settlement-accounting source for invoice gross and beneficiary allocations. Existing Wallet / WalletTransaction / WalletLedger remain the technician spendable-balance subledger.

Only after an allocation policy approves a technician payable amount may a purpose-specific outbox event create the technician wallet escrow transaction. The event references the exact posted SettlementAllocation and is unique per allocation. Wallet credit and wallet-ledger entries are atomic and idempotent. Replay cannot create another credit.

Do not calculate wallet credit from Invoice.total, Job.netEarnings, Wallet.totalEarned or a prepay transaction. The authoritative amount is the approved technician allocation line. The former 12-hour legacy PREPAY hold/release rule has been removed; no new hold deadline is written. Historical `holdUntil` values are metadata only and must not trigger release while the Prisma/D1 release adapters remain paused.

### 15.8 Historical reconciliation and cutover

- Existing PREPAY transactions remain historical technician-wallet events; they are not automatically migrated to CustomerAdvance.
- Existing commission rows and wallet aggregates remain legacy evidence; do not reinterpret them as posted journals.
- Reconcile historical records by source receipt, payment/provider evidence, Job, Invoice, wallet transaction and wallet ledger identities.
- Classify each legacy record as verified, conflicting, incomplete, duplicate, simulator-only or unknown. Unknown/conflicting records remain quarantined and excluded from new calculations.
- New journal posting starts only for newly verified events after approved cutover. Historical opening balances require a separately approved, row-scoped, reversible reconciliation plan.
- No production data was inspected in this design phase; no claim is made about historical record counts or values.

### 15.9 Acceptance tests for the ledger boundary

- Reject zero, negative, fractional, unsafe integer, non-IRR, unverified and mismatched-provenance postings.
- Reject unbalanced and one-line journals; reject duplicate event/idempotency keys.
- Posted journal cannot be edited/deleted; reversal must link to original and balance.
- Advance receipt creates liability only once and no technician wallet/commission effect.
- Applying an advance twice, concurrently or to another invoice cannot consume more than the receipt balance.
- Settlement cannot post until verified applied advance + verified final payment equals gross.
- Allocation lines total gross and match the approved policy version.
- Excess advance remains customer liability and is never allocated.
- Refund request alone changes no confirmed-refund balance; provider confirmation is idempotent.
- Post-allocation refund is blocked for manual review until clawback policy is approved.
- Outbox replay creates one wallet credit per technician allocation.
- D1 and PostgreSQL tests produce equivalent outcomes under concurrency, retry, injected failure and rollback.


## 16. Implementation blueprint and schema corrections

This section refines the proposal after inspecting the current Prisma schema and the actual Prisma/D1 writers on the contract branch. It remains a design-only change.

### 16.1 Critical amount-type correction

The candidate field `amountIrr integer` in §15.5 must **not** be implemented as Prisma `Int`. Prisma `Int` maps to a signed 32-bit database integer on PostgreSQL and can overflow well below the repository's safe-integer IRR ceiling.

Preferred candidate:
- Use Prisma `BigInt` for persisted integer IRR journal amounts and balances, backed by SQLite/D1 INTEGER and PostgreSQL BIGINT.
- Keep the business contract bounded to `0 < amount <= Number.MAX_SAFE_INTEGER`; reject values outside that range even though the storage type can hold more.
- Convert to/from JavaScript `number` only through a single checked adapter; serialize API amounts as decimal strings where JSON BigInt serialization would otherwise fail.
- Prove Prisma SQLite, PrismaD1/D1 and PostgreSQL adapter parity before adopting this type. If the deployed adapter cannot safely support BigInt, use an explicitly bounded exact Decimal representation instead; never fall back to 32-bit Int or floating-point arithmetic.

Every journal line remains strictly positive and integer-valued. Debit/credit side is a separate enum, never encoded by a signed amount.

### 16.2 Existing schema constraints that shape the design

1. `Payment.invoiceId` is nullable but unique. It permits at most one Payment row per invoice, so it cannot represent an invoice paid by multiple verified receipts, a prepayment plus final payment, or partial payment attempts.
2. `PaymentGatewayLog` already records gateway, purpose, amount, status, reference, and optional `paymentId`; however, its purpose is a generic string and its callback payload is a raw string. It is not a normalized immutable receipt/application/refund model and must not be overloaded as one.
3. `Invoice.jobId` is unique and the Invoice has mutable component fields plus a status enum. It does not provide immutable issued versions or a void/reissue chain.
4. `Wallet` is technician-scoped (`technicianId @unique`); `WalletTransaction` and `WalletLedger` are wallet-scoped. Their relations cascade with Wallet deletion. They are unsuitable as platform-wide journal accounts and should not become the customer advance ledger.
5. Existing financial writers use both Prisma interactive transactions and D1 transactional batches with explicit compare-and-set / one-row assertions. The new posting service must follow this repository-specific pattern, not assume a generic transaction abstraction is automatically portable.
6. Existing prepay writes `Job.prepayPaid`, `platformCommission`, `netEarnings`, two wallet transactions, two wallet ledger rows and three wallet aggregates in one atomic unit. It does not create a `Payment` or provider-verified receipt. The route itself is a simulator and production-blocked. The consistency validator proves the internal record set only, not cash receipt.

### 16.3 Recommended domain boundaries

Do not force all events into the current `Payment` model. Introduce purpose-specific records with explicit identity:

- **PaymentAttempt**: a request to collect or refund funds; provider, purpose, idempotency key, amount, currency, lifecycle status and sanitized provider references. Attempt creation precedes network I/O.
- **PaymentReceipt**: immutable provider-verified incoming receipt; unique provider transaction identity; payer, purpose, amount, currency, verified timestamp and source attempt. A receipt is the authoritative root for an advance or invoice payment.
- **CustomerAdvance**: one liability root per verified advance receipt. It references the receipt and customer/job; its remaining balance is derived from immutable applications and reversals. A cached aggregate may exist only if transactionally maintained and reconcilable.
- **AdvanceApplication**: immutable consumption of part of one advance against one immutable invoice snapshot. Reversal is a separate linked record, not an update or deletion.
- **InvoiceSnapshot**: immutable version of all priced components, integer IRR amounts, pricing version, provenance and issue event. Void/reissue creates linked records; it never edits the issued snapshot.
- **Settlement**: one settlement attempt per invoice snapshot, including gross, verified advance applications, verified final receipts, approved policy version and posting state.
- **SettlementAllocation**: immutable, server-derived allocation rows linked to the posted journal lines. Beneficiary identities and amounts must be policy-derived, never client-supplied.
- **RefundAttempt / RefundConfirmation**: request and provider-confirmed result are separate events. The confirmation references the exact original receipt and provider refund identity. A timeout or ambiguous provider response stays pending/reconciliation-required, not refunded.

Existing `Payment` remains a compatibility/read model during transition. Do not remove its unique invoice relation or repurpose it until all consumers and historical dependencies have been inventoried. New multi-receipt flows must not be forced through that one-to-one constraint.

### 16.4 Posting service: single trusted boundary

Create one internal posting service (name provisional: `postBalancedJournal`) used by all financial event handlers. It must:

1. Validate event provenance, IRR currency, safe integer amounts, source identity and idempotency key.
2. Validate every line has one side and a positive amount; require at least two lines.
3. Sum debit and credit totals using exact integer arithmetic; reject if unequal.
4. Insert journal header and lines in one atomic transaction/batch.
5. Transition DRAFT to POSTED only after all validations and inserts succeed.
6. Make source-event/idempotency uniqueness part of the database write boundary; duplicate delivery returns the existing committed result or a deterministic conflict, never a second posting.
7. Prevent updates/deletes of posted journals through service permissions and API design. Corrections use linked reversal journals.
8. Emit outbox events in the same commit as the posted journal when a downstream wallet action is required.

A balance read must be derived from posted journal lines only. DRAFT, rejected, pending-provider, or reconciliation-required records never affect posted balances.

### 16.5 Event-to-journal execution order

| Business event | Required precondition | Journal effect | Wallet effect |
|---|---|---|---|
| Advance received | Provider verification succeeded; receipt identity unique | Dr gateway clearing / Cr customer advance liability | None |
| Advance applied | Receipt verified; invoice snapshot fixed; remaining balances guarded | Dr customer advance liability / Cr invoice settlement clearing | None |
| Final invoice payment received | Provider verification succeeded; receipt tied to invoice settlement | Dr gateway clearing / Cr invoice settlement clearing | None |
| Invoice settlement allocated | Applied advance + verified final receipts = invoice gross; allocation policy approved | Dr invoice settlement clearing / Cr approved destinations totaling gross | Only the technician allocation may enqueue a separate wallet escrow event |
| Excess advance retained | Verified receipt exceeds invoice amount | No allocation of excess; liability remains open | None |
| Advance refund confirmed | Provider confirms refund against original receipt | Dr customer advance liability / Cr gateway clearing (or cash settlement according to evidence) | None |
| Post-allocation refund | Explicit approved clawback/recovery policy and reconciled original allocation | Linked compensating journals only | No automatic technician debit until policy and recovery mechanism are approved |

The exact debit/credit account for provider settlement must reflect whether the provider has merely verified the payment or whether funds have reached the platform bank account. Do not label a provider-verified amount as bank-settled cash.

### 16.6 Required code and test work before schema implementation

Implementation should be split into independently reviewable steps:

1. Add pure integer/IRR journal validation helpers and exhaustive unit tests; no database changes.
2. Add adapter-level atomic posting tests for Prisma SQLite, D1 and PostgreSQL, including duplicate idempotency, concurrent posting, injected failure after each write and rollback.
3. Add schema models and migrations only after BigInt/Decimal adapter compatibility is proven.
4. Add verified receipt ingestion, with provider network calls outside DB transactions and idempotent verification.
5. Add customer advance receipt and application services; verify partial applications, concurrency, reversal and excess liability.
6. Add immutable invoice snapshot and void/reissue lifecycle; do not mutate issued invoice values.
7. Add settlement and allocation services only after beneficiary policy, rounding and parts/tax treatment are approved.
8. Add refund attempt/confirmation lifecycle; keep ambiguous outcomes in reconciliation review.
9. Add outbox-to-technician-wallet integration from an approved technician allocation only.
10. Add reconciliation reports and a feature-flagged cutover for new events; historical backfill remains a separate approved project.

### 16.7 Explicit blockers before money-affecting implementation

The following decisions are not answered by the two confirmed owner rules and must not be inferred:

- What exact invoice components form the allocation basis, and who receives each component?
- Whether/when a platform allocation is revenue or a payable, and the legal/accounting treatment.
- Whether tax applies, its basis, rounding, and who is responsible for it.
- Whether parts are paid to the technician, platform, or supplier; evidence required for supplier payables.
- Commission basis, rate, rounding and recognition event.
- Cancellation eligibility and any fee/refund consequences at each job/invoice state.
- Refund authorization roles, provider capabilities, retry window and handling of partial/ambiguous refunds.
- Post-allocation clawback and negative-balance recovery policy.
- Whether unused customer credit is refunded automatically, retained, or carried forward after a defined period.
- Any future technician hold/vesting duration and release trigger; the legacy 12-hour rule is removed and no replacement duration is approved.

Until these decisions are approved, the implementation can safely build pure validation, schema-neutral tests, and non-posting read/reconciliation tooling. It must not post beneficiary allocations, calculate a new commission, issue refunds, or move money.

### 16.8 Verification boundary

This refinement is based on repository source and schema at the PR head recorded in the PR metadata. It is not a production database inspection. No production data, provider receipts, bank settlement evidence, or historical row counts were accessed. No migration, runtime code change, provider activation, payout, refund, merge, or deployment was performed.

### 16.9 Follow-up source-to-domain mapping (2026-12-13)

This mapping is a repository-source audit against PR #259 head `beb9c9da21014dfd1996f986ddf117897094c67e` and synchronized containment PR #288 head `afbabcc5235b499c809a546bbf7cb4439189d914`. It is not a production-data inventory.

| Existing source | What it currently represents | Target domain boundary | Migration/compatibility rule |
|---|---|---|---|
| `Job.prepayPaid`, `prepayPaidAt` | Legacy boolean/time marker; not proof of provider receipt | Reconciliation signal only | Never convert this marker alone into a `PaymentReceipt` or `CustomerAdvance` |
| `Job.inspectionFee`, `travelFee` | Job-level fee values; source provenance and actual collection are not proven by the fields | Immutable pricing snapshot / expected amount | Treat as expected charge evidence, not cash received |
| `Job.platformCommission`, `netEarnings`, `holdUntil` | Legacy prepayment-time commission/net aggregates | Legacy wallet reconciliation inputs | Do not use as new commission policy or derive new allocations from them |
| `PaymentGatewayLog` | Gateway attempt metadata: amount, currency, purpose, status, reference, callback payload, verified timestamp and optional Payment link | Payment attempt + provider verification evidence | A row or callback payload alone is not a receipt; require server-side provider verification and exact payer/purpose/amount/order matching |
| `Payment` | Existing payment read model with a unique optional `invoiceId` | Compatibility projection over one or more immutable receipts | Preserve during transition; its one-to-one invoice constraint cannot represent multiple advance/final receipts or partial payments |
| `Wallet` | Mutable technician aggregates: balance, pending balance, lifetime earnings/commission/withdrawals | Derived wallet projection from approved technician allocation and payout journals | Do not credit it from a customer advance; reconcile existing aggregates separately |
| `WalletTransaction` | Legacy technician wallet transaction with gross/commission/net and status | Historical evidence only; future wallet projection | Preserve rows; do not reinterpret PREPAY as a customer receipt or new earning |
| `WalletLedger` | Technician-wallet balance delta snapshot, with before/after and optional job/payment reference | Historical wallet evidence; not a general double-entry journal | Do not reuse as the customer-advance liability ledger or as a balanced general ledger without a separate reviewed design |
| `PaymentOutboxEvent` | Generic delivery queue with event payload and idempotency key | Compatibility event transport | Do not assume it is atomically bound to a balanced posted journal; V2 posting outbox contract remains separate |
| `Invoice` | Mutable single invoice row with one gross `total`, no immutable version/application relation | Invoice snapshot/version + derived amount due | Preserve historical invoice values; new invoice versions and advance applications need explicit immutable identities |

#### Observed compatibility constraints

1. `Invoice.jobId` is unique, and `Payment.invoiceId` is unique. The present shape cannot safely model multiple receipts, partial final payments, invoice versioning or multiple advance applications without new persistence boundaries.
2. `PaymentGatewayLog.purpose` is an open string and `GatewayStatus.VERIFIED` is a local status. Neither by itself proves an externally verified receipt. The provider adapter currently exposes simulator behavior and sandbox adapters; production integration is not established by selecting an environment provider name.
3. `WalletTransaction` stores commission and technician net amounts, while `Wallet` stores mutable aggregates. This is structurally incompatible with treating an inspection/travel advance as technician income.
4. `WalletLedger` is scoped to a technician `Wallet`, with balance-before/after fields. It is not a customer subledger and does not provide the balanced debit/credit journal contract.
5. The existing `PaymentOutboxEvent` has a unique idempotency key and retry metadata, but the schema shown here does not bind it to a posted balanced journal, canonical envelope fingerprint or exact event-key set.
6. The current invoice and job status fields are operational lifecycle fields, not a substitute for invoice settlement, receipt verification, advance application or refund state.

#### Safe disposition of legacy evidence

- Keep all legacy `Job`, `PaymentGatewayLog`, `Payment`, `WalletTransaction`, `WalletLedger` and aggregate rows unchanged during containment.
- Mark any job with `prepayPaid = true` or any of the four legacy prepayment idempotency rows as reconciliation-required. PR #288 implements a fail-closed guard for invoice display/creation, estimate issuance and payment collection; it does not assert that a receipt or credit exists.
- Do not automatically reverse historical technician balances, commission aggregates or ledger deltas. First produce a read-only reconciliation report that correlates job, gateway attempt, payment, wallet transaction, ledger rows and any available external provider evidence.
- A historical record may be promoted to a verified receipt/advance only after the external provider evidence and all amount, currency, payer, purpose, order and duplicate checks are independently established. Otherwise it remains unresolved evidence and must not reduce a customer's amount due.
- No historical backfill, schema migration, provider call, wallet adjustment, payout, refund or money movement is authorized by this mapping.

#### Next implementation boundary

A schema-neutral read-only reconciliation report now exists at `scripts/audit-legacy-prepayments.sql` on PR #288, with a static safety-contract test at `tests/scripts/prepay-reconciliation-report.test.ts` and a synthetic SQLite/D1-compatible integration fixture at `tests/integration/prepay-reconciliation-report-sqlite.test.ts`. It correlates the Job marker, all four legacy wallet/ledger idempotency keys, invoice/payment links, and gateway attempts only through the schema's Payment linkage. It emits capped job/record identifiers, record families, statuses and presence metadata, not monetary values or direct personal identifiers; it is SELECT-only and does not promote any record to a verified receipt. The SQLite fixture covers all four SELECT statements and expected row-level relationships. Both the static SQL safety-contract test and the synthetic SQLite fixture passed in PR #288 CI at synchronized exact head `afbabcc5235b499c809a546bbf7cb4439189d914` (156 test files passed, 10 skipped; 1,373 tests passed, 30 skipped). PostgreSQL CI also passed on this head (166 test files and 1,403 tests). Docker E2E, including the OWASP ZAP baseline, passed on this head. This is CI/test evidence only: the report has not been executed against any real database, and no production data was accessed.


### 16.10 Synchronized containment verification (2026-12-14)

The containment branch PR #288 was synchronized with the latest PR #259 base by a history-preserving branch-sync merge commit. The resulting exact head is `afbabcc5235b499c809a546bbf7cb4439189d914`; its base is `beb9c9da21014dfd1996f986ddf117897094c67e`, and GitHub comparison reports zero commits behind. The PR remains open and Draft; the synchronization commit is not a release/main merge.

Exact-head CI evidence:

- CI: success — 156 test files passed, 10 skipped; 1,373 tests passed, 30 skipped.
- Production Readiness: success — dependency audit, hygiene, lint, typecheck, unit/integration tests, security audit and build.
- PostgreSQL CI: success — isolated ephemeral PostgreSQL migrations, read-only schema inventory, backup/restore rehearsal, TypeScript, 166 test files / 1,403 tests and build.
- Docker E2E: success — isolated Docker stack, PostgreSQL/Redis checks, OTP fail-closed probe, Playwright browser E2E, business HTTP flow, k6 smoke load and OWASP ZAP baseline.
- CodeQL, JavaScript/TypeScript analysis and Secret Scan: success.

The full 10/50/100 virtual-user load profile was skipped by its release-candidate-only condition and is not claimed as executed. PostgreSQL CI used an isolated ephemeral test database; it did not inspect production data. The SQL reconciliation report remains unexecuted against any real database. These checks do not constitute production verification or authorize merge, migration, deployment, provider activation, payout, refund or movement of funds.

The current PR #259 source head was separately checked at `beb9c9da21014dfd1996f986ddf117897094c67e`. Its current schema still has the compatibility constraints described in §16.2: one Payment per Invoice through unique `Payment.invoiceId`, one Invoice per Job through unique `Invoice.jobId`, generic `PaymentGatewayLog` attempt metadata, and technician-scoped Wallet/WalletTransaction/WalletLedger records. The PR #288 guards are containment, not the missing receipt/advance persistence implementation.

The SQL has not been run against any database. Before any execution, use an isolated staging clone with read-only credentials, record the database snapshot identifier and exact application SHA, and have the query reviewed against that clone's actual schema. Do not run it against production as part of this PR.

The synthetic SQLite/D1-compatible report fixture and PostgreSQL CI have passed. The report itself remains unexecuted against any real database. Before any execution, use an explicitly authorized isolated snapshot with read-only credentials, record its snapshot identifier and exact application SHA, and review the query against that snapshot's schema. Do not run it against production. The next engineering step is a schema-neutral receipt/advance persistence design review. Do not add application Prisma models or D1/PostgreSQL migrations until exact legacy-record mapping, adapter parity and owner-policy blockers have separate review.

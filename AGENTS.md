# MEKANIX Agent Working Rules

## Mandatory context gate

Before any work involving MEKANIX product design, UI/UX, brand, design tokens, pricing, commercial policy, money/currency, invoices, payments, receipts, prepayments, customer advances, technician wallets, withdrawals, settlement, journals, refunds, cancellation, financial data, or release readiness:

1. Read `docs/MEKANIX_SOURCE_OF_TRUTH.md` in full.
2. Read `docs/INDEX.md`.
3. Read the relevant detailed contract or audit linked from the source-of-truth document.
4. Refresh GitHub state: main SHA, active branch SHA, open PRs, linked issues, mergeability and exact-head workflow runs.
5. Search the current code, schema, migrations, tests, docs and historical PRs before proposing or creating a new implementation.

## No-duplicate-work rules

- The current consolidated financial/release candidate is PR #292 on `feat/financial-billing-case-phase-c`.
- Its dependent follow-ups are PR #294 (OTP/session/admin-login no-store) and PR #295 (CARE no-store).
- Do not create a parallel financial branch or duplicate PR while the existing stack can carry the work.
- Do not merge old/superseded PRs or copy their branches wholesale. Follow the selective reconciliation decisions in the source-of-truth document.
- BillingCase and the financial lifecycle must have one implementation source; do not create parallel models or competing ledgers.
- After every material design or financial change, update the source-of-truth document and the relevant detailed document with date, branch, PR/Issue, exact SHA, files changed, tests and remaining decisions.

## Financial safety

- Canonical unit is integer IRR and Persian display is Rial-only. Never introduce automatic Toman conversion.
- Never infer commission, tax, technician share, refund policy, cancellation fee, release timing or beneficiary split. Record unknown commercial policy as requiring owner approval.
- A redirect or unverified callback is not a payment receipt.
- Do not treat an unverified advance as customer credit, technician earnings or platform revenue.
- Preserve gross-first settlement, BillingCase/customer ownership, idempotency, atomicity, immutable evidence and fail-closed behavior.
- Historical financial data must not be relabelled, converted, backfilled or reconciled without a reviewed evidence-based plan and explicit authorization.

## Design safety

- Keep MEKANIX and HEAVIX identity related; use the actual approved logo/vector assets rather than redrawn substitutes.
- Preserve Persian RTL product copy, Iran Sans, mobile-first behavior, white/orange light visual direction, heavy-machinery priority and separate heavy/passenger flows.
- Do not let UI work silently change server-side financial calculations, currency, pricing policy or payment status.
- Search for existing components, assets and tokens before creating replacements.

## Operations and approvals

- A green workflow applies only to its exact commit and tested environment.
- Do not claim production readiness from CI alone.
- Do not merge, deploy, run production migrations, activate real providers, or move real money without explicit owner approval.
- Keep draft/release gates intact until the source-of-truth document's criteria are satisfied.

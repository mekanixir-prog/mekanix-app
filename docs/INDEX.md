# MEKANIX Engineering Documentation

> **Mandatory entry point:** Read [MEKANIX Source of Truth](MEKANIX_SOURCE_OF_TRUTH.md) before any design, UI/UX, pricing, financial, payment, wallet, settlement, refund, data-migration or release-readiness work. The root [AGENTS.md](../AGENTS.md) makes this a required working rule.

## Current project control

1. [MEKANIX Source of Truth](MEKANIX_SOURCE_OF_TRUTH.md) — canonical project/design guardrails, main and active PR branch topology, financial rules, approved rate card, implemented vs incomplete financial lifecycle, remaining blockers, no-duplicate-work policy and update template.
2. [Financial PR Overlap Reconciliation](FINANCIAL_PR_OVERLAP_RECONCILIATION.md) — historical file-level reconciliation; refresh against the current SHA before using it as live status.
3. [Financial BillingCase Phase C Decision](FINANCIAL_BILLING_CASE_PHASE_C_DECISION.md) — BillingCase identity and pre-invoice advance design.
4. [Financial Core Unification Plan](FINANCIAL_CORE_UNIFICATION_PLAN.md) — selected financial architecture and integration history.
5. [Release Gate — Current](RELEASE_GATE_CURRENT.md) — release gates; verify every claim against the current branch and exact workflow run.
6. [Release Checklist](RELEASE_CHECKLIST.md) — work to finish now versus services to activate shortly before launch.
7. [Production Deployment Runbook](PRODUCTION_DEPLOYMENT_RUNBOOK.md) — staging, configuration, deployment, smoke tests and rollback sequence.

## Financial source documents

- [Financial Unit Decision — 2026-12-05](FINANCIAL_UNIT_DECISION_2026-12-05.md) — owner-confirmed integer IRR and Rial-only contract.
- [Pricing Rate Card](PRICING_RATE_CARD.md) — approved baseline values, commercial guardrails and production gates.
- [Financial Record Provenance Contract](FINANCIAL_RECORD_PROVENANCE_CONTRACT.md) — UNVERIFIED / VERIFIED_IRR / QUARANTINED semantics.
- [Financial Receipt and Advance Schema](FINANCIAL_RECEIPT_ADVANCE_SCHEMA.md) — receipt and customer-advance model.
- [Invoice Settlement, Cancellation and Refund Contract](INVOICE_SETTLEMENT_CANCELLATION_REFUND_CONTRACT.md) — gross-first settlement and refund contract.
- [Ledger / Journal Posting Engine Contract](LEDGER_JOURNAL_POSTING_ENGINE_CONTRACT.md) — journal and posting rules.
- [Posting Envelope V2 Atomic Outbox Contract](POSTING_ENVELOPE_V2_ATOMIC_OUTBOX_CONTRACT.md) and [Orchestration Boundary](POSTING_ENVELOPE_V2_ORCHESTRATION_BOUNDARY.md).
- [Payment Lifecycle Contract](PAYMENT_LIFECYCLE_CONTRACT_2026-11-03.md).
- [Payment and Wallet Audit](AUDIT_PAYMENT_WALLET.md).
- [Financial API Flow Audit](FINANCIAL_API_FLOW_AUDIT_2026-11-02.md).
- [Financial Data Provenance Inventory](FINANCIAL_DATA_PROVENANCE_INVENTORY_2026-11-02.md).
- [Financial Unit Contract Audit](FINANCIAL_UNIT_CONTRACT_AUDIT_2026-11-02.md).

## Engineering, design and release documents

- [Architecture](ARCHITECTURE.md) and [Roadmap](ROADMAP.md).
- [Security Audit](AUDIT_SECURITY.md), [CI/CD Audit](AUDIT_CICD.md), [D1 / Prisma Audit](AUDIT_D1_PRISMA.md), [Cloudflare Build Audit](AUDIT_CLOUDFLARE_BUILD.md) and [QA Audit](AUDIT_QA.md).
- [Known Issues](KNOWN_ISSUES.md), [Production Readiness](PRODUCTION_READINESS.md), [Release Candidate Audit](RELEASE_CANDIDATE_AUDIT_2026-11-07.md), [Release Readiness Audit](RELEASE_READINESS_AUDIT.md) and [Testing and CI](TESTING_AND_CI.md).

## Evidence rules

- Audits are point-in-time reports. Always check the exact commit SHA and workflow run linked by the report.
- A green workflow proves only that the named workflow passed for its tested commit and environment. It does not prove production secrets, external providers, remote D1 state, DNS/TLS, live SMS, live payments or operational balances.
- Historical checklists and reports may contain successful staging/deployment claims from older commits. Do not treat them as current Go/No-Go evidence.
- Never run destructive Prisma commands or remote Production migrations without a reviewed plan, verified backup/restore path and explicit release approval.
- VPS/hosting, production domain/DNS/HTTPS, live SMS, live payment credentials and real transactions are intentionally deferred until shortly before launch.
- Update the source-of-truth document whenever a material design/financial decision, implementation, branch disposition, blocker or new staging/production verification occurs.

# Financial Ledger Outbox Operations

## Scope

The scheduled Worker calls one protected application endpoint. That endpoint first dispatches durable `FinancialPostingTask` rows (source record → ledger journal), then dispatches `LEDGER_JOURNAL_POSTED` Outbox events (ledger journal → audit consumer receipt). Neither stage initiates a payment, provider transfer, refund, payout, tax calculation or beneficiary allocation.

## Required configuration

1. Apply the additive SQLite/D1 migration history and PostgreSQL migration history, including `FinancialOutboxConsumerReceipt` and `FinancialPostingTask`.
2. Configure the application environment variable `MEKANIX_FINANCIAL_OUTBOX_DISPATCH_SECRET` with a cryptographically random secret of at least 32 characters.
3. Set the same secret on the Cloudflare Worker:
   ```sh
   wrangler secret put DISPATCH_SECRET --config wrangler.financial-ledger-outbox.toml
   ```
4. Replace `APP_BASE_URL` in `wrangler.financial-ledger-outbox.toml` with the exact staging application origin. The committed `.invalid` placeholder is deliberately rejected by the Worker.
5. Verify the Worker health endpoint reports `configured: true` and `configurationError: null`. A malformed URL, non-HTTPS URL, `.invalid` host, URL credentials/query/fragment or short/missing secret must report `configured: false` without throwing:
   ```sh
   curl https://<worker-host>/health
   ```
6. Deploy only to staging after code review:
   ```sh
   bun run deploy:financial-ledger-outbox:staging
   ```
7. Confirm a clean scheduled run appears in Worker observability logs. The Worker deliberately propagates failed HTTP responses, invalid JSON, configuration errors and newly created dead-letter records as failed scheduled invocations instead of swallowing them. Alert on `FINANCIAL_OUTBOX_DEAD_LETTER_CREATED`, `FINANCIAL_OUTBOX_DISPATCH_HTTP_*` and `FINANCIAL_OUTBOX_WORKER_CONFIGURATION_INVALID`; inspect both task and Outbox dead-letter rows before any replay.

## Source-posting task semantics

- Invoice issuance creates both an `INVOICE_ISSUED_GROSS` task and an `INVOICE_GROSS_SETTLED` task atomically with the Invoice/BillingCase transaction.
- Verified Zarinpal receipt ingestion creates an invoice-receipt or customer-advance-receipt task atomically with the verified receipt and its classification/application records.
- Same-BillingCase advance application creates its task atomically with the immutable application.
- The task dispatcher invokes the existing source builders and acknowledges a task only after it finds a matching POSTED journal with the exact source identity, event type, IRR currency and equal debit/credit totals matching the task's positive safe-integer IRR amount. The database rejects values above `9007199254740991`.
- Invoice gross settlement tasks wait until the canonical amount due is exactly zero and all required source journals are posted. A not-ready task is deferred for 15 minutes without consuming a failed-attempt count.
- Tasks use five-minute compare-and-set leases and bounded exponential retry. Invalid task identity is dead-lettered; exhausted retries become DEAD. Task source identity is immutable, deletion is prohibited, and a POSTED task cannot be reopened or reassigned.
- If the process crashes after a journal commits but before the task is acknowledged, the next worker call replays the same deterministic source key and then acknowledges the task.

## Outbox delivery semantics

- Compare-and-set leases prevent two workers from owning the same live lease.
- The consumer validates the SHA-256 digest of the canonical payload and checks the journal's POSTED state, event/source identity, BillingCase, IRR currency and equal debit/credit totals.
- The consumer receipt is unique by `eventKey + consumerName` and immutable. If a worker crashes after inserting the receipt but before acknowledging the Outbox row, the next attempt recognizes the same digest and completes delivery without a duplicate receipt.
- Transient failures retry with exponential backoff, capped at six hours. The eighth failed attempt or a permanent identity/digest error moves the event to `DEAD`.
- A lost lease cannot acknowledge another worker's event. The event becomes eligible again after lease expiry.

## Operational review

Inspect `LedgerOutboxEvent.state`, `attemptCount`, `nextAttemptAt`, `lastError`, `deliveredAt` and matching `FinancialOutboxConsumerReceipt` rows. `DEAD` events require investigation; do not edit immutable event payloads or consumer receipts. Fix the source/registry issue and use a reviewed replay procedure rather than rewriting ledger evidence.

## Not covered

The queue covers source records created after this migration is deployed. Legacy invoices, receipts and advance applications that predate task creation need a separately reviewed historical backfill/reconciliation. Refund/cancellation source tasks, allocation journals, owner-approved tax/commission/beneficiary policy and external Zarinpal Sandbox round-trip remain separate release gates.

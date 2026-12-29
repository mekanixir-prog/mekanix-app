# Financial Ledger Outbox Operations

## Scope

The scheduled Worker dispatches only `LEDGER_JOURNAL_POSTED` events. Its consumer verifies the committed journal and stores an immutable consumer receipt. It does not initiate a payment, provider transfer, refund, payout, tax calculation or beneficiary allocation.

## Required configuration

1. Apply the additive SQLite/D1 migration history and PostgreSQL migration history, including `FinancialOutboxConsumerReceipt`.
2. Configure the application environment variable `MEKANIX_FINANCIAL_OUTBOX_DISPATCH_SECRET` with a cryptographically random secret of at least 32 characters.
3. Set the same secret on the Cloudflare Worker:
   ```sh
   wrangler secret put DISPATCH_SECRET --config wrangler.financial-ledger-outbox.toml
   ```
4. Replace `APP_BASE_URL` in `wrangler.financial-ledger-outbox.toml` with the exact staging application origin. The committed `.invalid` placeholder is deliberately rejected by the Worker.
5. Verify the Worker health endpoint reports `configured: true`:
   ```sh
   curl https://<worker-host>/health
   ```
6. Deploy only to staging after code review:
   ```sh
   pnpm deploy:financial-ledger-outbox:staging
   ```

## Delivery semantics

- Compare-and-set leases prevent two workers from owning the same live lease.
- The consumer validates the SHA-256 digest of the canonical payload and checks the journal's POSTED state, event/source identity, BillingCase, IRR currency and equal debit/credit totals.
- The consumer receipt is unique by `eventKey + consumerName` and immutable. If a worker crashes after inserting the receipt but before acknowledging the Outbox row, the next attempt recognizes the same digest and completes delivery without a duplicate receipt.
- Transient failures retry with exponential backoff, capped at six hours. The eighth failed attempt or a permanent identity/digest error moves the event to `DEAD`.
- A lost lease cannot acknowledge another worker's event. The event becomes eligible again after lease expiry.

## Operational review

Inspect `LedgerOutboxEvent.state`, `attemptCount`, `nextAttemptAt`, `lastError`, `deliveredAt` and matching `FinancialOutboxConsumerReceipt` rows. `DEAD` events require investigation; do not edit immutable event payloads or consumer receipts. Fix the source/registry issue and use a reviewed replay procedure rather than rewriting ledger evidence.

## Not covered

This Worker is not the source-record reconciliation scanner. A durable scanner for invoices/receipts/advance applications whose source transaction committed but whose ledger journal did not is still a separate required release gate. The current callback/route retry paths remain idempotent, but they are not an automatic background recovery guarantee.

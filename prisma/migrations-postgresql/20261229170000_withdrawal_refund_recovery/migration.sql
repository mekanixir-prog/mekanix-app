-- Withdrawal refund recovery states and idempotent audit identity.
ALTER TYPE "WithdrawalStatus" ADD VALUE IF NOT EXISTS 'REFUND_PENDING';
ALTER TYPE "WithdrawalStatus" ADD VALUE IF NOT EXISTS 'RECONCILIATION_NEEDED';

ALTER TABLE "WithdrawalRequest"
  ADD COLUMN "refundIdempotencyKey" TEXT,
  ADD COLUMN "refundStartedAt" TIMESTAMP(3),
  ADD COLUMN "reconciliationReason" TEXT;

CREATE UNIQUE INDEX "WithdrawalRequest_refundIdempotencyKey_key"
ON "WithdrawalRequest"("refundIdempotencyKey");

CREATE INDEX "WithdrawalRequest_status_refundStartedAt_idx"
ON "WithdrawalRequest"("status", "refundStartedAt");

-- One and only one wallet refund ledger row may exist for a withdrawal.
-- Migration fails closed if historical duplicates are present.
CREATE UNIQUE INDEX "WalletLedger_refund_unique_per_withdrawal"
ON "WalletLedger"("referenceId")
WHERE "type" = 'REFUND' AND "referenceType" = 'Withdrawal';

-- Withdrawal refund recovery states and idempotent audit identity.
ALTER TABLE "WithdrawalRequest" ADD COLUMN "refundIdempotencyKey" TEXT;
ALTER TABLE "WithdrawalRequest" ADD COLUMN "refundStartedAt" DATETIME;
ALTER TABLE "WithdrawalRequest" ADD COLUMN "reconciliationReason" TEXT;

CREATE UNIQUE INDEX "WithdrawalRequest_refundIdempotencyKey_key"
ON "WithdrawalRequest"("refundIdempotencyKey");

CREATE INDEX "WithdrawalRequest_status_refundStartedAt_idx"
ON "WithdrawalRequest"("status", "refundStartedAt");

-- One and only one wallet refund ledger row may exist for a withdrawal.
-- Migration fails closed if historical duplicates are present.
CREATE UNIQUE INDEX "WalletLedger_refund_unique_per_withdrawal"
ON "WalletLedger"("referenceId")
WHERE "type" = 'REFUND' AND "referenceType" = 'Withdrawal';

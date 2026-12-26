#!/usr/bin/env bash
# Applies the actual SQLite/D1 additive financial migration to Wrangler local D1
# and verifies constraints using a test-only Worker. Never targets remote D1.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="$ROOT/wrangler.financial-core-schema-test.toml"
DB_NAME="mekanix-financial-core-schema-test"
PORT="${FINANCIAL_CORE_D1_TEST_PORT:-8795}"
LOG_FILE="$(mktemp)"
WORKER_PID=""

cd "$ROOT"
cleanup() {
  if [ -n "$WORKER_PID" ]; then
    kill "$WORKER_PID" 2>/dev/null || true
    wait "$WORKER_PID" 2>/dev/null || true
  fi
  bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
    --file tests/fixtures/financial-core-d1-cleanup.sql --yes >/dev/null 2>&1 || true
  rm -f "$LOG_FILE"
}
trap cleanup EXIT

echo "1) Create isolated parent fixtures in Wrangler local D1"
bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
  --file tests/fixtures/financial-core-d1-prerequisites.sql --yes

echo "2) Apply the exact committed SQLite/D1 application migration"
bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
  --file prisma/migrations/20261215000000_financial_receipts_advances/migration.sql --yes

echo "3) Seed legacy invoice-linked receipt/advance rows for forward-migration coverage"
bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
  --file tests/fixtures/financial-core-d1-pre-billing-case.sql --yes

echo "4) Apply the BillingCase forward migration"
bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
  --file prisma/migrations/20261216000000_financial_billing_cases/migration.sql --yes

echo "5) Start the test-only D1 constraint probe Worker"
CI=1 bunx wrangler@4.156.2 dev --local --config "$CONFIG" \
  --port "$PORT" --ip 127.0.0.1 --log-level warn >"$LOG_FILE" 2>&1 &
WORKER_PID=$!

READY=0
for _ in $(seq 1 60); do
  if curl --silent --fail "http://127.0.0.1:$PORT/health" | grep -q '"ok":true'; then
    READY=1
    break
  fi
  if ! kill -0 "$WORKER_PID" 2>/dev/null; then cat "$LOG_FILE"; exit 1; fi
  sleep 1
done
if [ "$READY" != "1" ]; then cat "$LOG_FILE"; echo "❌ Financial schema D1 Worker did not start"; exit 1; fi

echo "6) Verify pre-invoice advances, legacy backfill, applications, refunds, constraints and IRR bounds"
RESULT="$(curl --silent --show-error -X POST "http://127.0.0.1:$PORT/exercise")"
echo "D1 probe result: $RESULT"
grep -q '"ok":true' <<<"$RESULT"
grep -q '"maximumSafeIrrRoundTrip":"9007199254740991"' <<<"$RESULT"
grep -q '"sqliteStorageType":"integer"' <<<"$RESULT"
for check in preInvoiceAdvanceStored legacyBackfillPreserved duplicateReceiptRejected duplicateApplicationRejected duplicateAdvanceRejected duplicateSourceEventRejected duplicateGatewayLogRejected duplicateRefundRejected refundProviderPairConstraintRejected duplicateInvoicePaymentApplicationRejected nonPositiveRejected unsafeIntegerRejected wrongCurrencyRejected invalidPurposeRejected foreignKeyRejected receiptWrongCaseRejected receiptWrongOwnerRejected billingCaseWrongOwnerRejected billingCaseWrongInvoiceRejected billingCaseDeleteRejected advanceFromInvoiceReceiptRejected invoiceApplicationFromAdvanceRejected advanceApplicationCrossCaseRejected receiptImmutableRejected advanceImmutableRejected applicationImmutableRejected refundImmutableRejected billingCaseInvoiceImmutableRejected blankProviderRejected blankProviderReceiptIdRejected blankSourceEventKeyRejected blankVerificationEvidenceHashRejected blankAdvanceApplicationIdempotencyRejected blankInvoicePaymentIdempotencyRejected blankRefundIdempotencyRejected blankRefundEvidenceRejected; do
  grep -q "\"$check\":true" <<<"$RESULT"
done

echo "✅ Additive financial schema migration passed against isolated Wrangler local D1."

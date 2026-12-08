#!/usr/bin/env bash
# Runs the actual pure journal validator/canonicalizer through Wrangler's local D1 binding.
# Test-owned schema only; no remote D1, production data, or application migrations.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="$ROOT/wrangler.ledger-journal-test.toml"
DB_NAME="mekanix-ledger-journal-test"
PORT="${LEDGER_JOURNAL_D1_TEST_PORT:-8792}"
LOG_FILE="$(mktemp)"
WORKER_PID=""
TEMP_FILES=()

cd "$ROOT"
cleanup() {
  if [ -n "$WORKER_PID" ]; then
    kill "$WORKER_PID" 2>/dev/null || true
    wait "$WORKER_PID" 2>/dev/null || true
  fi
  bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
    --file tests/fixtures/ledger-journal-d1-cleanup.sql --yes >/dev/null 2>&1 || true
  rm -f "$LOG_FILE" "${TEMP_FILES[@]}"
}
trap cleanup EXIT

bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
  --file tests/fixtures/ledger-journal-d1-schema.sql --yes

CI=1 bunx wrangler@4.156.2 dev --local --config "$CONFIG" \
  --port "$PORT" --ip 127.0.0.1 --log-level warn >"$LOG_FILE" 2>&1 &
WORKER_PID=$!

READY=0
for _ in $(seq 1 60); do
  if curl --silent --fail "http://127.0.0.1:$PORT/health" | grep -q '"ok":true'; then
    READY=1
    break
  fi
  if ! kill -0 "$WORKER_PID" 2>/dev/null; then
    cat "$LOG_FILE"
    echo "❌ Local D1 Worker exited before becoming ready"
    exit 1
  fi
  sleep 1
done
if [ "$READY" != "1" ]; then
  cat "$LOG_FILE"
  echo "❌ Local D1 Worker did not become ready"
  exit 1
fi

post() {
  local key="$1" id="$2" amount="$3" fail_at="${4:-0}"
  local body
  printf -v body '{"draft":{"journalId":"%s","eventType":"ADVANCE_RECEIVED","sourceType":"PaymentReceipt","sourceId":"receipt-%s","idempotencyKey":"%s","currency":"IRR","financialUnitStatus":"VERIFIED_IRR","lines":[{"accountId":"gateway-clearing","side":"DEBIT","amountIrr":%s,"sourceRecordType":"PaymentReceipt","sourceRecordId":"receipt-%s"},{"accountId":"customer-advance-liability","side":"CREDIT","amountIrr":%s,"sourceRecordType":"PaymentReceipt","sourceRecordId":"receipt-%s"}]},"failAt":%s}' \
    "$id" "$id" "$key" "$amount" "$id" "$amount" "$id" "$fail_at"
  curl --silent --show-error --fail-with-body -H 'content-type: application/json' \
    -d "$body" "http://127.0.0.1:$PORT/post"
}

echo "1) Validate, canonicalize and persist an exact safe-integer balanced journal"
FIRST="$(post 'local-d1:exact' 'journal-exact' 9007199254740991)"
grep -q '"created":true' <<<"$FIRST"
grep -q '"status":"POSTED"' <<<"$FIRST"
SECOND="$(post 'local-d1:exact' 'journal-exact' 9007199254740991)"
grep -q '"created":false' <<<"$SECOND"
grep -q '"status":"POSTED"' <<<"$SECOND"
INSPECT="$(curl --silent --show-error "http://127.0.0.1:$PORT/inspect?key=local-d1:exact")"
grep -q '"amount":9007199254740991' <<<"$INSPECT"
grep -q '"status":"POSTED"' <<<"$INSPECT"

echo "2) Reject an unbalanced draft before D1 persistence"
INVALID_FILE="$(mktemp)"
TEMP_FILES+=("$INVALID_FILE")
INVALID_STATUS="$(curl --silent --output "$INVALID_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -d '{"draft":{"journalId":"journal-invalid","eventType":"ADVANCE_RECEIVED","sourceType":"PaymentReceipt","sourceId":"receipt-invalid","idempotencyKey":"local-d1:invalid","currency":"IRR","financialUnitStatus":"VERIFIED_IRR","lines":[{"accountId":"gateway-clearing","side":"DEBIT","amountIrr":100,"sourceRecordType":"PaymentReceipt","sourceRecordId":"receipt-invalid"},{"accountId":"customer-advance-liability","side":"CREDIT","amountIrr":99,"sourceRecordType":"PaymentReceipt","sourceRecordId":"receipt-invalid"}]}}' \
  "http://127.0.0.1:$PORT/post")"
test "$INVALID_STATUS" = "400"
grep -q 'UNBALANCED' "$INVALID_FILE"
INVALID_STATE="$(curl --silent --show-error "http://127.0.0.1:$PORT/inspect?key=local-d1:invalid")"
grep -q '"header":null' <<<"$INVALID_STATE"

echo "3) A pre-existing DRAFT with the same idempotency key must fail closed without appending lines"
INCOMPLETE_DRAFT='{"draft":{"journalId":"journal-incomplete","eventType":"ADVANCE_RECEIVED","sourceType":"PaymentReceipt","sourceId":"receipt-incomplete","idempotencyKey":"local-d1:incomplete","currency":"IRR","financialUnitStatus":"VERIFIED_IRR","lines":[{"accountId":"gateway-clearing","side":"DEBIT","amountIrr":800,"sourceRecordType":"PaymentReceipt","sourceRecordId":"receipt-incomplete"},{"accountId":"customer-advance-liability","side":"CREDIT","amountIrr":800,"sourceRecordType":"PaymentReceipt","sourceRecordId":"receipt-incomplete"}]}}'
curl --silent --show-error --fail-with-body -H 'content-type: application/json' \
  -d "$INCOMPLETE_DRAFT" "http://127.0.0.1:$PORT/seed-incomplete" >/dev/null
INCOMPLETE_FILE="$(mktemp)"
TEMP_FILES+=("$INCOMPLETE_FILE")
INCOMPLETE_STATUS="$(curl --silent --output "$INCOMPLETE_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' -d "$INCOMPLETE_DRAFT" \
  "http://127.0.0.1:$PORT/post")"
test "$INCOMPLETE_STATUS" = "409"
grep -q 'INCOMPLETE_EXISTING' "$INCOMPLETE_FILE"
INCOMPLETE_STATE="$(curl --silent --show-error "http://127.0.0.1:$PORT/inspect?key=local-d1:incomplete")"
grep -q '"status":"DRAFT"' <<<"$INCOMPLETE_STATE"
grep -Fq '"lines":[]' <<<"$INCOMPLETE_STATE"

echo "4) Conflicting payload with reused idempotency key"
CONFLICT_FILE="$(mktemp)"
TEMP_FILES+=("$CONFLICT_FILE")
CONFLICT_STATUS="$(curl --silent --output "$CONFLICT_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -d '{"draft":{"journalId":"journal-conflict","eventType":"ADVANCE_RECEIVED","sourceType":"PaymentReceipt","sourceId":"receipt-conflict","idempotencyKey":"local-d1:exact","currency":"IRR","financialUnitStatus":"VERIFIED_IRR","lines":[{"accountId":"gateway-clearing","side":"DEBIT","amountIrr":500,"sourceRecordType":"PaymentReceipt","sourceRecordId":"receipt-conflict"},{"accountId":"customer-advance-liability","side":"CREDIT","amountIrr":500,"sourceRecordType":"PaymentReceipt","sourceRecordId":"receipt-conflict"}]}}' \
  "http://127.0.0.1:$PORT/post")"
test "$CONFLICT_STATUS" = "409"
grep -q 'IDEMPOTENCY_CONFLICT' "$CONFLICT_FILE"

echo "5) Failure injection after each batch write must roll back all rows"
for point in 1 2 3 4; do
  key="local-d1:rollback:$point"
  id="journal-rollback-$point"
  fail_file="$(mktemp)"
  TEMP_FILES+=("$fail_file")
  response="$(post "$key" "$id" 700 "$point" 2>/dev/null || true)"
  grep -q 'BATCH_ROLLED_BACK' <<<"$response"
  state="$(curl --silent --show-error "http://127.0.0.1:$PORT/inspect?key=$key")"
  grep -q '"header":null' <<<"$state"
  grep -Fq '"lines":[]' <<<"$state"
done

echo "6) Concurrent duplicate requests must produce one committed journal"
CONCURRENT_FILES=()
PIDS=()
for n in $(seq 1 12); do
  output="/tmp/ledger-journal-d1-concurrent-$n.json"
  CONCURRENT_FILES+=("$output")
  TEMP_FILES+=("$output")
  (
    post 'local-d1:concurrent' 'journal-concurrent' 4294967296 >"$output"
  ) &
  PIDS+=("$!")
done
for pid in "${PIDS[@]}"; do wait "$pid"; done
CREATED_COUNT="$(grep -l '"created":true' "${CONCURRENT_FILES[@]}" | wc -l | tr -d ' ')"
test "$CREATED_COUNT" = "1"
CONCURRENT_STATE="$(curl --silent --show-error "http://127.0.0.1:$PORT/inspect?key=local-d1:concurrent")"
grep -q '"status":"POSTED"' <<<"$CONCURRENT_STATE"
grep -q '"amount":4294967296' <<<"$CONCURRENT_STATE"

echo "✅ Local D1 validator/canonicalizer + batch persistence contract passed."

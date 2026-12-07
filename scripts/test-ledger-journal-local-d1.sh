#!/usr/bin/env bash
# Runs a test-only journal posting Worker against Wrangler's isolated local D1.
# No production schema, remote D1 database, credentials, or money-movement code.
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
  local key="$1" id="$2" amount="$3" fingerprint="$4" extra="${5:-}"
  local body
  printf -v body '{"journalId":"%s","sourceId":"receipt-%s","idempotencyKey":"%s","fingerprint":"%s","amountIrr":%s%s}' \
    "$id" "$id" "$key" "$fingerprint" "$amount" "$extra"
  curl --silent --show-error --fail-with-body -H 'content-type: application/json' \
    -d "$body" "http://127.0.0.1:$PORT/post"
}

echo "1) Exact safe-integer persistence and duplicate replay"
FIRST="$(post 'local-d1:exact' 'journal-exact' 9007199254740991 'fingerprint-exact')"
grep -q '"created":true' <<<"$FIRST"
SECOND="$(post 'local-d1:exact' 'journal-exact' 9007199254740991 'fingerprint-exact')"
grep -q '"created":false' <<<"$SECOND"
INSPECT="$(curl --silent --show-error "http://127.0.0.1:$PORT/inspect?key=local-d1:exact")"
grep -q '"amount":9007199254740991' <<<"$INSPECT"
grep -q '"status":"POSTED"' <<<"$INSPECT"

echo "2) Conflicting payload with reused idempotency key"
CONFLICT_FILE="$(mktemp)"
TEMP_FILES+=("$CONFLICT_FILE")
CONFLICT_STATUS="$(curl --silent --output "$CONFLICT_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -d '{"journalId":"journal-conflict","sourceId":"receipt-conflict","idempotencyKey":"local-d1:exact","fingerprint":"different-fingerprint","amountIrr":500}' \
  "http://127.0.0.1:$PORT/post")"
test "$CONFLICT_STATUS" = "409"
grep -q 'IDEMPOTENCY_CONFLICT' "$CONFLICT_FILE"

echo "3) Failure injection after each batch write must roll back all rows"
for point in 1 2 3 4; do
  key="local-d1:rollback:$point"
  id="journal-rollback-$point"
  fail_file="$(mktemp)"
  TEMP_FILES+=("$fail_file")
  printf -v body '{"journalId":"%s","sourceId":"receipt-%s","idempotencyKey":"%s","fingerprint":"rollback-%s","amountIrr":700,"failAt":%s}' \
    "$id" "$id" "$key" "$point" "$point"
  status="$(curl --silent --output "$fail_file" --write-out '%{http_code}' \
    -H 'content-type: application/json' -d "$body" "http://127.0.0.1:$PORT/post")"
  test "$status" = "500"
  grep -q 'BATCH_ROLLED_BACK' "$fail_file"
  state="$(curl --silent --show-error "http://127.0.0.1:$PORT/inspect?key=$key")"
  grep -q '"header":null' <<<"$state"
  grep -Fq '"lines":[]' <<<"$state"
done

echo "4) Concurrent duplicate requests must produce one committed journal"
CONCURRENT_FILES=()
PIDS=()
for n in $(seq 1 12); do
  output="/tmp/ledger-journal-d1-concurrent-$n.json"
  CONCURRENT_FILES+=("$output")
  TEMP_FILES+=("$output")
  (
    post 'local-d1:concurrent' 'journal-concurrent' 4294967296 'fingerprint-concurrent' >"$output"
  ) &
  PIDS+=("$!")
done
for pid in "${PIDS[@]}"; do wait "$pid"; done
CREATED_COUNT="$(grep -l '"created":true' "${CONCURRENT_FILES[@]}" | wc -l | tr -d ' ')"
test "$CREATED_COUNT" = "1"
CONCURRENT_STATE="$(curl --silent --show-error "http://127.0.0.1:$PORT/inspect?key=local-d1:concurrent")"
grep -q '"status":"POSTED"' <<<"$CONCURRENT_STATE"
grep -q '"amount":4294967296' <<<"$CONCURRENT_STATE"

echo "✅ Wrangler local D1 runtime checks passed (batch atomicity, exact integer, idempotency, concurrency)."

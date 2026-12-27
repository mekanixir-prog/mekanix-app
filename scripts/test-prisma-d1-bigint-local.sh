#!/usr/bin/env bash
# Exercises @prisma/adapter-d1 against Wrangler's isolated local D1 runtime.
# Test-owned schema only; no remote D1, production data, or application migrations.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="$ROOT/wrangler.prisma-d1-bigint-test.toml"
DB_NAME="mekanix-prisma-d1-bigint-test"
PORT="${PRISMA_D1_BIGINT_TEST_PORT:-8793}"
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
    --file tests/fixtures/prisma-d1-bigint-cleanup.sql --yes >/dev/null 2>&1 || true
  rm -f "$LOG_FILE" "${TEMP_FILES[@]}"
}
trap cleanup EXIT

echo "1) Generate isolated Prisma Client with engineType=client"
DATABASE_URL="file:./prisma-d1-bigint-test.db" \
  bunx prisma generate --schema prisma/prisma-d1-bigint-test.prisma

echo "2) Create test-owned table in Wrangler local D1"
bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
  --file tests/fixtures/prisma-d1-bigint-schema.sql --yes

echo "3) Start Worker using the actual PrismaD1 adapter"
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
    echo "❌ PrismaD1 Worker exited before becoming ready"
    exit 1
  fi
  sleep 1
done
if [ "$READY" != "1" ]; then
  cat "$LOG_FILE"
  echo "❌ PrismaD1 Worker did not become ready"
  exit 1
fi

echo "4) Round-trip the maximum safe integer through PrismaD1"
MAX_SAFE='9007199254740991'
FIRST_FILE="$(mktemp)"
TEMP_FILES+=("$FIRST_FILE")
FIRST_STATUS="$(curl --silent --output "$FIRST_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -d '{"id":"max-safe","amountIrr":"9007199254740991","idempotencyKey":"prisma-d1:max-safe"}' \
  "http://127.0.0.1:$PORT/roundtrip")"
test "$FIRST_STATUS" = "200"
grep -q '"amountIrr":"9007199254740991"' "$FIRST_FILE"
grep -q '"runtimeType":"bigint"' "$FIRST_FILE"

echo "5) Verify persisted value in a separate Worker request"
READ_FILE="$(mktemp)"
TEMP_FILES+=("$READ_FILE")
READ_STATUS="$(curl --silent --output "$READ_FILE" --write-out '%{http_code}' \
  "http://127.0.0.1:$PORT/read?id=max-safe")"
test "$READ_STATUS" = "200"
grep -q '"amountIrr":"9007199254740991"' "$READ_FILE"
grep -q '"runtimeType":"bigint"' "$READ_FILE"

echo "6) Verify values above 32-bit range remain exact"
WIDE_FILE="$(mktemp)"
TEMP_FILES+=("$WIDE_FILE")
WIDE_STATUS="$(curl --silent --output "$WIDE_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -d '{"id":"above-int32","amountIrr":"4294967296","idempotencyKey":"prisma-d1:above-int32"}' \
  "http://127.0.0.1:$PORT/roundtrip")"
test "$WIDE_STATUS" = "200"
grep -q '"amountIrr":"4294967296"' "$WIDE_FILE"

echo "7) Verify database unique constraint is surfaced on duplicate idempotency key"
DUP_FILE="$(mktemp)"
TEMP_FILES+=("$DUP_FILE")
DUP_STATUS="$(curl --silent --output "$DUP_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -d '{"id":"duplicate-key","amountIrr":"1000","idempotencyKey":"prisma-d1:max-safe"}' \
  "http://127.0.0.1:$PORT/roundtrip")"
test "$DUP_STATUS" = "409"
grep -q 'UNIQUE_CONSTRAINT_ENFORCED' "$DUP_FILE"

echo "8) Reject values outside the approved JS safe-integer business bound"
BOUND_FILE="$(mktemp)"
TEMP_FILES+=("$BOUND_FILE")
BOUND_STATUS="$(curl --silent --output "$BOUND_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -d '{"id":"unsafe","amountIrr":"9007199254740992","idempotencyKey":"prisma-d1:unsafe"}' \
  "http://127.0.0.1:$PORT/roundtrip")"
test "$BOUND_STATUS" = "400"
grep -q 'INVALID_PROBE_INPUT' "$BOUND_FILE"

echo "✅ Actual PrismaD1 BigInt local-runtime checks passed."

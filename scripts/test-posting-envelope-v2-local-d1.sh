#!/usr/bin/env bash
# Exercises Posting Envelope V2 journal + outbox atomicity using Wrangler's
# actual local D1 binding. It applies the additive ledger migration only to an isolated local test DB; no remote DB is touched.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="$ROOT/wrangler.posting-envelope-v2-test.toml"
DB_NAME="mekanix-posting-envelope-v2-test"
PORT="${POSTING_ENVELOPE_V2_D1_TEST_PORT:-8794}"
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
    --file tests/fixtures/posting-envelope-v2-d1-cleanup.sql --yes >/dev/null 2>&1 || true
  rm -f "$LOG_FILE" "${TEMP_FILES[@]}"
}
trap cleanup EXIT

bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
  --file tests/fixtures/posting-envelope-v2-d1-schema.sql --yes
bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
  --file prisma/migrations/20261228080000_production_financial_ledger/migration.sql --yes
bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
  --file prisma/migrations/20261229120000_financial_outbox_consumer_receipt/migration.sql --yes
bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
  --file prisma/migrations/20261229130000_financial_source_posting_task/migration.sql --yes
bunx wrangler@4.156.2 d1 execute "$DB_NAME" --local --config "$CONFIG" \
  --file tests/fixtures/posting-envelope-v2-production-d1-failure.sql --yes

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
if [ "$READY" != "1" ]; then cat "$LOG_FILE"; echo "❌ D1 Worker did not start"; exit 1; fi

echo "0) Verify FinancialPostingTask immutable identity/delete guards on real local D1"
TASK_GUARDS="$(curl --silent --show-error --fail-with-body -X POST "http://127.0.0.1:$PORT/test-financial-posting-task-guards")"
grep -q '"identityImmutable":true' <<<"$TASK_GUARDS"
grep -q '"deleteImmutable":true' <<<"$TASK_GUARDS"
grep -q '"mutableLeaseAllowed":true' <<<"$TASK_GUARDS"

posting_key_for() {
  local key="$1"
  local encoded_source
  encoded_source="$(printf '%s' "source-event:$key" | sed 's/:/%3A/g')"
  printf 'posting-v2:%s' "$encoded_source"
}

encode_posting_key_for_url() {
  printf '%s' "$1" | sed 's/%/%25/g; s/:/%3A/g'
}

inspect() {
  local key="$1"
  local posting_key encoded
  posting_key="$(posting_key_for "$key")"
  encoded="$(encode_posting_key_for_url "$posting_key")"
  curl --silent --show-error "http://127.0.0.1:$PORT/inspect?postingKey=$encoded"
}

payload() {
  local key="$1" amount="$2" event_amount="$3"
  local posting_key encoded_posting_key
  posting_key="$(posting_key_for "$key")"
  encoded_posting_key="$(encode_posting_key_for_url "$posting_key")"
  printf '{"envelope":{"envelopeVersion":2,"canonicalSchemaVersion":2,"posting":{"postingKey":"%s","sourceEventKey":"source-event:%s","eventType":"INVOICE_SETTLEMENT","source":{"type":"InvoiceSnapshot","id":"invoice-%s","versionOrSnapshotId":"snapshot-%s-v1"},"currency":"IRR","financialUnitStatus":"VERIFIED_IRR","policy":{"policyId":"settlement-policy","policyVersionId":"settlement-policy-v3","policyContentDigest":"sha256:approved"},"reversalOfJournalId":null},"journal":{"lines":[{"lineNumber":1,"accountCode":"GATEWAY_CLEARING","side":"DEBIT","amountIrr":"%s","sourceRecordType":"PaymentReceipt","sourceRecordId":"receipt-%s"},{"lineNumber":2,"accountCode":"INVOICE_SETTLEMENT_CLEARING","side":"CREDIT","amountIrr":"%s","sourceRecordType":"PaymentReceipt","sourceRecordId":"receipt-%s"}]},"outbox":[{"eventKey":"outbox-v2:%s:0:SETTLEMENT_POSTED:v1","eventType":"SETTLEMENT_POSTED","eventSchemaVersion":1,"aggregateType":"Invoice","aggregateId":"invoice-%s","payload":{"amountIrr":"%s","journalRef":"journal-%s"}},{"eventKey":"outbox-v2:%s:1:TECHNICIAN_ALLOCATION_READY:v1","eventType":"TECHNICIAN_ALLOCATION_READY","eventSchemaVersion":1,"aggregateType":"Settlement","aggregateId":"settlement-%s","payload":{"allocationRef":"allocation-%s"}}]}}' \
    "$posting_key" "$key" "$key" "$key" "$amount" "$key" "$amount" "$key" \
    "$encoded_posting_key" "$key" "$event_amount" "$key" "$encoded_posting_key" "$key" "$key"
}

post() {
  local key="$1" amount="$2" fail_after="${3:-}"
  local body
  body="$(payload "$key" "$amount" "$amount")"
  if [ -n "$fail_after" ]; then
    body="${body%\}} ,\"failAfter\":$fail_after}"
  fi
  curl --silent --show-error --fail-with-body -H 'content-type: application/json' \
    -d "$body" "http://127.0.0.1:$PORT/post"
}

echo "1) Commit journal lines and all outbox events atomically"
FIRST="$(post 'local-d1:success' 9007199254740991)"
grep -q '"created":true' <<<"$FIRST"
grep -q '"status":"POSTED"' <<<"$FIRST"
grep -q '"lineCount":2' <<<"$FIRST"
grep -q '"outboxCount":2' <<<"$FIRST"

echo "2) Exact replay is a no-op; no duplicate journal or outbox rows"
SECOND="$(post 'local-d1:success' 9007199254740991)"
grep -q '"created":false' <<<"$SECOND"
STATE="$(inspect 'local-d1:success')"
EXPECTED_EVENT_KEY="outbox-v2:$(encode_posting_key_for_url "$(posting_key_for 'local-d1:success')"):0:SETTLEMENT_POSTED:v1"
grep -Fq "\"eventKey\":\"$EXPECTED_EVENT_KEY\"" <<<"$STATE"
test "$(grep -o '"eventKey"' <<<"$STATE" | wc -l | tr -d ' ')" = "2"
test "$(grep -o '"ordinal"' <<<"$STATE" | wc -l | tr -d ' ')" = "2"

echo "2b) Replay verifies exact persisted lines and Outbox payloads"
for target in line outbox; do
  key="local-d1:tampered:$target"
  post "$key" 910 >/dev/null
  posting_key="$(posting_key_for "$key")"
  curl --silent --show-error --fail-with-body -H 'content-type: application/json' \
    -d "{\"postingKey\":\"$posting_key\",\"target\":\"$target\"}" \
    "http://127.0.0.1:$PORT/tamper" >/dev/null
  replay_file="$(mktemp)"; TEMP_FILES+=("$replay_file")
  replay_body="$(payload "$key" 910 910)"
  replay_status="$(curl --silent --output "$replay_file" --write-out '%{http_code}' \
    -H 'content-type: application/json' -d "$replay_body" "http://127.0.0.1:$PORT/post")"
  test "$replay_status" = "500"
  grep -q 'PERSISTED_ENVELOPE_INVARIANT_VIOLATION' "$replay_file"
done

echo "2c) Reject a reversal that points to the adapter-generated journal identity"
REVERSAL_KEY="local-d1:self-reversal"
REVERSAL_POSTING_KEY="$(posting_key_for "$REVERSAL_KEY")"
REVERSAL_JOURNAL_ID="journal:$(encode_posting_key_for_url "$REVERSAL_POSTING_KEY")"
REVERSAL_BODY="$(payload "$REVERSAL_KEY" 920 920)"
REVERSAL_BODY="$(printf '%s' "$REVERSAL_BODY" | sed "s/\"reversalOfJournalId\":null/\"reversalOfJournalId\":\"$REVERSAL_JOURNAL_ID\"/")"
REVERSAL_FILE="$(mktemp)"; TEMP_FILES+=("$REVERSAL_FILE")
REVERSAL_STATUS="$(curl --silent --output "$REVERSAL_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' -d "$REVERSAL_BODY" "http://127.0.0.1:$PORT/post")"
test "$REVERSAL_STATUS" = "409"
grep -q 'JOURNAL_ID_CONFLICT' "$REVERSAL_FILE"
REVERSAL_STATE="$(inspect "$REVERSAL_KEY")"
grep -q '"header":null' <<<"$REVERSAL_STATE"

echo "3) Same posting key with changed journal or outbox payload is a conflict"
CONFLICT_FILE="$(mktemp)"; TEMP_FILES+=("$CONFLICT_FILE")
CONFLICT_BODY="$(payload 'local-d1:success' 700 700)"
CONFLICT_STATUS="$(curl --silent --output "$CONFLICT_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' -d "$CONFLICT_BODY" "http://127.0.0.1:$PORT/post")"
test "$CONFLICT_STATUS" = "409"
grep -q 'IDEMPOTENCY_CONFLICT' "$CONFLICT_FILE"

echo "4) Invalid balanced journal is rejected before any write"
INVALID_FILE="$(mktemp)"; TEMP_FILES+=("$INVALID_FILE")
INVALID_BODY="$(payload 'local-d1:invalid' 700 700)"
INVALID_BODY="$(printf '%s' "$INVALID_BODY" | sed '0,/"amountIrr":"700"/s//"amountIrr":"701"/')"
INVALID_STATUS="$(curl --silent --output "$INVALID_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' -d "$INVALID_BODY" "http://127.0.0.1:$PORT/post")"
test "$INVALID_STATUS" = "400"
grep -q 'UNBALANCED' "$INVALID_FILE"
INVALID_STATE="$(inspect 'local-d1:invalid')"
grep -q '"header":null' <<<"$INVALID_STATE"

echo "5) Existing incomplete DRAFT must not receive lines or outbox events on retry"
INCOMPLETE_BODY="$(payload 'local-d1:incomplete' 850 850)"
curl --silent --show-error --fail-with-body -H 'content-type: application/json' \
  -d "$INCOMPLETE_BODY" "http://127.0.0.1:$PORT/seed-incomplete" >/dev/null
INCOMPLETE_FILE="$(mktemp)"; TEMP_FILES+=("$INCOMPLETE_FILE")
INCOMPLETE_STATUS="$(curl --silent --output "$INCOMPLETE_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' -d "$INCOMPLETE_BODY" "http://127.0.0.1:$PORT/post")"
test "$INCOMPLETE_STATUS" = "409"
grep -q 'INCOMPLETE_EXISTING' "$INCOMPLETE_FILE"
INCOMPLETE_STATE="$(inspect 'local-d1:incomplete')"
grep -q '"status":"DRAFT"' <<<"$INCOMPLETE_STATE"
grep -Fq '"lines":[]' <<<"$INCOMPLETE_STATE"
grep -Fq '"outbox":[]' <<<"$INCOMPLETE_STATE"

echo "6) Inject failure after each of the six write boundaries; all rows roll back"
for point in $(seq 1 6); do
  key="local-d1:rollback:$point"
  response="$(post "$key" 800 "$point" 2>/dev/null || true)"
  grep -q 'BATCH_ROLLED_BACK' <<<"$response"
  state="$(inspect "$key")"
  grep -q '"header":null' <<<"$state"
  grep -Fq '"lines":[]' <<<"$state"
  grep -Fq '"outbox":[]' <<<"$state"
done

echo "7) Twelve concurrent retries create one journal and exactly two outbox events"
FILES=(); PIDS=()
for n in $(seq 1 12); do
  output="/tmp/posting-envelope-v2-d1-$n.json"; FILES+=("$output"); TEMP_FILES+=("$output")
  (post 'local-d1:concurrent' 4294967296 >"$output") &
  PIDS+=("$!")
done
for pid in "${PIDS[@]}"; do wait "$pid"; done
CREATED="$(grep -l '"created":true' "${FILES[@]}" | wc -l | tr -d ' ')"
test "$CREATED" = "1"
CONCURRENT="$(inspect 'local-d1:concurrent')"
grep -q '"status":"POSTED"' <<<"$CONCURRENT"
test "$(grep -o '"eventKey"' <<<"$CONCURRENT" | wc -l | tr -d ' ')" = "2"

echo "8) Production D1 adapter posts through the real ledger schema and replays exactly"
PROD_KEY="local-d1:production-success"
PROD_POSTING_KEY="$(posting_key_for "$PROD_KEY")"
PROD_ENCODED_KEY="$(encode_posting_key_for_url "$PROD_POSTING_KEY")"
PROD_BODY="$(payload "$PROD_KEY" 123456 123456)"
PROD_FIRST="$(curl --silent --show-error --fail-with-body -H 'content-type: application/json' -d "$PROD_BODY" "http://127.0.0.1:$PORT/production-post")"
grep -q '"status":"POSTED"' <<<"$PROD_FIRST"
PROD_SECOND="$(curl --silent --show-error --fail-with-body -H 'content-type: application/json' -d "$PROD_BODY" "http://127.0.0.1:$PORT/production-post")"
grep -q '"status":"REPLAYED"' <<<"$PROD_SECOND"
test "$(jq -r '.journalId' <<<"$PROD_FIRST")" = "$(jq -r '.journalId' <<<"$PROD_SECOND")"
PROD_STATE="$(curl --silent --show-error "http://127.0.0.1:$PORT/production-inspect?postingKey=$PROD_ENCODED_KEY")"
grep -q '"status":"POSTED"' <<<"$PROD_STATE"
test "$(grep -o '"eventKey"' <<<"$PROD_STATE" | wc -l | tr -d ' ')" = "2"

echo "9) Production D1 adapter rejects changed canonical content and stale guard proofs"
PROD_CONFLICT_BODY="$(payload "$PROD_KEY" 123457 123457)"
PROD_CONFLICT_FILE="$(mktemp)"; TEMP_FILES+=("$PROD_CONFLICT_FILE")
PROD_CONFLICT_STATUS="$(curl --silent --output "$PROD_CONFLICT_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' -d "$PROD_CONFLICT_BODY" "http://127.0.0.1:$PORT/production-post")"
test "$PROD_CONFLICT_STATUS" = "409"
grep -q 'IDEMPOTENCY_CONFLICT' "$PROD_CONFLICT_FILE"

STALE_KEY="local-d1:production-stale"
STALE_BODY="$(payload "$STALE_KEY" 555 555)"
STALE_BODY="${STALE_BODY%\}} ,\"suspendSourceProof\":true}"
STALE_FILE="$(mktemp)"; TEMP_FILES+=("$STALE_FILE")
STALE_STATUS="$(curl --silent --output "$STALE_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' -d "$STALE_BODY" "http://127.0.0.1:$PORT/production-post")"
test "$STALE_STATUS" = "422"
grep -q 'GUARD_PROOF_STALE' "$STALE_FILE"
STALE_STATE="$(curl --silent --show-error "http://127.0.0.1:$PORT/production-inspect?postingKey=$(encode_posting_key_for_url "$(posting_key_for "$STALE_KEY")")")"
grep -q '"header":null' <<<"$STALE_STATE"

echo "10) Production D1 batch rolls back header and lines if an outbox insert fails"
ROLLBACK_KEY="local-d1:production-rollback"
ROLLBACK_POSTING_KEY="$(posting_key_for "$ROLLBACK_KEY")"
ROLLBACK_ENCODED_KEY="$(encode_posting_key_for_url "$ROLLBACK_POSTING_KEY")"
ROLLBACK_EVENT_KEY="outbox-v2:${ROLLBACK_ENCODED_KEY}:0:SETTLEMENT_POSTED:v1"
curl --silent --show-error --fail-with-body -H 'content-type: application/json' \
  -d "{\"eventKey\":\"$ROLLBACK_EVENT_KEY\"}" "http://127.0.0.1:$PORT/production-fail" >/dev/null
ROLLBACK_BODY="$(payload "$ROLLBACK_KEY" 777 777)"
ROLLBACK_FILE="$(mktemp)"; TEMP_FILES+=("$ROLLBACK_FILE")
ROLLBACK_STATUS="$(curl --silent --output "$ROLLBACK_FILE" --write-out '%{http_code}' \
  -H 'content-type: application/json' -d "$ROLLBACK_BODY" "http://127.0.0.1:$PORT/production-post")"
test "$ROLLBACK_STATUS" = "500"
ROLLBACK_STATE="$(curl --silent --show-error "http://127.0.0.1:$PORT/production-inspect?postingKey=$ROLLBACK_ENCODED_KEY")"
grep -q '"header":null' <<<"$ROLLBACK_STATE"
grep -Fq '"lines":[]' <<<"$ROLLBACK_STATE"
grep -Fq '"outbox":[]' <<<"$ROLLBACK_STATE"

echo "✅ Posting Envelope V2 local D1 journal + outbox atomicity checks passed."

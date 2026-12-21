#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEPLOY_SCRIPT="$REPO_DIR/scripts/deploy-wallet-release-production.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
mkdir -p "$TMP_DIR/fake-evidence"

mkdir -p "$TMP_DIR/bin"
cat > "$TMP_DIR/bin/bun" <<'STUB'
#!/usr/bin/env bash
printf 'bun was invoked\n' >> "$WALLET_RELEASE_TEST_MARKER"
exit 99
STUB
chmod +x "$TMP_DIR/bin/bun"

export PATH="$TMP_DIR/bin:$PATH"
export WALLET_RELEASE_TEST_MARKER="$TMP_DIR/bun-invoked"

base_env=(
  WALLET_RELEASE_EVIDENCE_DIR="$TMP_DIR/fake-evidence"
  WALLET_RELEASE_EVIDENCE_PUBLIC_KEY_PEM=fake-public-key
  WALLET_RELEASE_EVIDENCE_PUBLIC_KEY_SHA256=$(printf 'a%.0s' {1..64})
  WALLET_RELEASE_ALLOWED_APPROVER_IDS=independent-reviewer
  WALLET_RELEASE_APPROVER_KEYS_JSON='{"independent-reviewer":{}}'
)

for missing in \
  WALLET_RELEASE_EVIDENCE_DIR \
  WALLET_RELEASE_EVIDENCE_PUBLIC_KEY_PEM \
  WALLET_RELEASE_EVIDENCE_PUBLIC_KEY_SHA256 \
  WALLET_RELEASE_ALLOWED_APPROVER_IDS \
  WALLET_RELEASE_APPROVER_KEYS_JSON
do
  output="$TMP_DIR/$missing.log"
  case_env=()
  for setting in "${base_env[@]}"; do
    [[ "$setting" == "$missing="* ]] || case_env+=("$setting")
  done
  if env -i PATH="$PATH" WALLET_RELEASE_TEST_MARKER="$WALLET_RELEASE_TEST_MARKER" "${case_env[@]}" ALLOW_WALLET_RELEASE_PRODUCTION_DEPLOY=YES WALLET_RELEASE_PRODUCTION_DATABASE_ID=production-database-id bash "$DEPLOY_SCRIPT" >"$output" 2>&1; then
    echo "Expected deployment guard to reject missing $missing" >&2
    exit 1
  fi
  if ! grep -Fq "protected evidence setting $missing is required" "$output"; then
    echo "Missing or unexpected rejection for $missing:" >&2
    cat "$output" >&2
    exit 1
  fi
  if [[ -e "$WALLET_RELEASE_TEST_MARKER" ]]; then
    echo "Deployment verifier was invoked despite missing $missing" >&2
    exit 1
  fi
done

output="$TMP_DIR/missing-database-id.log"
if env -i PATH="$PATH" WALLET_RELEASE_TEST_MARKER="$WALLET_RELEASE_TEST_MARKER" "${base_env[@]}" ALLOW_WALLET_RELEASE_PRODUCTION_DEPLOY=YES bash "$DEPLOY_SCRIPT" >"$output" 2>&1; then
  echo "Expected deployment guard to reject missing production database ID" >&2
  exit 1
fi
grep -Fq "WALLET_RELEASE_PRODUCTION_DATABASE_ID" "$output"
if [[ -e "$WALLET_RELEASE_TEST_MARKER" ]]; then
  echo "Deployment verifier was invoked without a production database ID" >&2
  exit 1
fi

output="$TMP_DIR/missing-opt-in.log"
if env -i PATH="$PATH" WALLET_RELEASE_TEST_MARKER="$WALLET_RELEASE_TEST_MARKER" "${base_env[@]}" WALLET_RELEASE_PRODUCTION_DATABASE_ID=production-database-id bash "$DEPLOY_SCRIPT" >"$output" 2>&1; then
  echo "Expected deployment guard to reject missing explicit opt-in" >&2
  exit 1
fi
grep -Fq "ALLOW_WALLET_RELEASE_PRODUCTION_DEPLOY=YES" "$output"
if [[ -e "$WALLET_RELEASE_TEST_MARKER" ]]; then
  echo "Deployment verifier was invoked without explicit opt-in" >&2
  exit 1
fi

# A signed approval is bound to HEAD. Ensure untracked or modified source
# cannot be deployed under that commit's approval.
DIRTY_REPO="$TMP_DIR/dirty-repo"
mkdir -p "$DIRTY_REPO/scripts"
cp "$DEPLOY_SCRIPT" "$DIRTY_REPO/scripts/deploy-wallet-release-production.sh"
cp "$REPO_DIR/wrangler.wallet-release.production.toml" "$DIRTY_REPO/wrangler.wallet-release.production.toml"
cp "$REPO_DIR/wrangler.toml" "$DIRTY_REPO/wrangler.toml"
git -C "$DIRTY_REPO" init -q
git -C "$DIRTY_REPO" config user.email "wallet-release-test@example.invalid"
git -C "$DIRTY_REPO" config user.name "Wallet release guard test"
git -C "$DIRTY_REPO" add .
git -C "$DIRTY_REPO" commit -qm "clean deploy fixture"
touch "$DIRTY_REPO/untracked-source.ts"

output="$TMP_DIR/untracked-source.log"
if env -i PATH="$PATH" WALLET_RELEASE_TEST_MARKER="$WALLET_RELEASE_TEST_MARKER" \
  "${base_env[@]}" ALLOW_WALLET_RELEASE_PRODUCTION_DEPLOY=YES \
  WALLET_RELEASE_PRODUCTION_DATABASE_ID=production-database-id \
  bash "$DIRTY_REPO/scripts/deploy-wallet-release-production.sh" >"$output" 2>&1; then
  echo "Expected deployment guard to reject an untracked source file" >&2
  exit 1
fi
grep -Fq "Git working tree must be clean" "$output"
if [[ -e "$WALLET_RELEASE_TEST_MARKER" ]]; then
  echo "Evidence verifier was invoked with an untracked source file" >&2
  exit 1
fi

rm "$DIRTY_REPO/untracked-source.ts"
printf '\n// modified after approval\n' >> "$DIRTY_REPO/scripts/deploy-wallet-release-production.sh"
output="$TMP_DIR/modified-source.log"
if env -i PATH="$PATH" WALLET_RELEASE_TEST_MARKER="$WALLET_RELEASE_TEST_MARKER" \
  "${base_env[@]}" ALLOW_WALLET_RELEASE_PRODUCTION_DEPLOY=YES \
  WALLET_RELEASE_PRODUCTION_DATABASE_ID=production-database-id \
  bash "$DIRTY_REPO/scripts/deploy-wallet-release-production.sh" >"$output" 2>&1; then
  echo "Expected deployment guard to reject modified tracked source" >&2
  exit 1
fi
grep -Fq "Git working tree must be clean" "$output"
if [[ -e "$WALLET_RELEASE_TEST_MARKER" ]]; then
  echo "Evidence verifier was invoked with modified tracked source" >&2
  exit 1
fi

# Git's index flags can hide worktree changes from ordinary git status.
git -C "$DIRTY_REPO" update-index --assume-unchanged scripts/deploy-wallet-release-production.sh
output="$TMP_DIR/assume-unchanged-source.log"
if env -i PATH="$PATH" WALLET_RELEASE_TEST_MARKER="$WALLET_RELEASE_TEST_MARKER" \
  "${base_env[@]}" ALLOW_WALLET_RELEASE_PRODUCTION_DEPLOY=YES \
  WALLET_RELEASE_PRODUCTION_DATABASE_ID=production-database-id \
  bash "$DIRTY_REPO/scripts/deploy-wallet-release-production.sh" >"$output" 2>&1; then
  echo "Expected deployment guard to reject assume-unchanged source" >&2
  exit 1
fi
grep -Fq "assume-unchanged or skip-worktree" "$output"
if [[ -e "$WALLET_RELEASE_TEST_MARKER" ]]; then
  echo "Evidence verifier was invoked with assume-unchanged source" >&2
  exit 1
fi

git -C "$DIRTY_REPO" update-index --no-assume-unchanged scripts/deploy-wallet-release-production.sh
git -C "$DIRTY_REPO" checkout -- scripts/deploy-wallet-release-production.sh
printf '\n// modified after approval\n' >> "$DIRTY_REPO/scripts/deploy-wallet-release-production.sh"
git -C "$DIRTY_REPO" update-index --skip-worktree scripts/deploy-wallet-release-production.sh
output="$TMP_DIR/skip-worktree-source.log"
if env -i PATH="$PATH" WALLET_RELEASE_TEST_MARKER="$WALLET_RELEASE_TEST_MARKER" \
  "${base_env[@]}" ALLOW_WALLET_RELEASE_PRODUCTION_DEPLOY=YES \
  WALLET_RELEASE_PRODUCTION_DATABASE_ID=production-database-id \
  bash "$DIRTY_REPO/scripts/deploy-wallet-release-production.sh" >"$output" 2>&1; then
  echo "Expected deployment guard to reject skip-worktree source" >&2
  exit 1
fi
grep -Fq "assume-unchanged or skip-worktree" "$output"
if [[ -e "$WALLET_RELEASE_TEST_MARKER" ]]; then
  echo "Evidence verifier was invoked with skip-worktree source" >&2
  exit 1
fi

# A clean operator checkout must deploy from a detached checkout of the
# approved commit, not from the mutable original worktree. The dry-run stub
# deliberately mutates the original source after snapshot creation; the final
# deploy stub must still see the committed source in its isolated worktree.
CLEAN_REPO="$TMP_DIR/clean-repo"
mkdir -p "$CLEAN_REPO/scripts" "$CLEAN_REPO/workers/wallet-release" "$CLEAN_REPO/src/lib"
cp "$DEPLOY_SCRIPT" "$CLEAN_REPO/scripts/deploy-wallet-release-production.sh"
cp "$REPO_DIR/scripts/verify-wallet-release-evidence.mjs" "$CLEAN_REPO/scripts/verify-wallet-release-evidence.mjs"
cp "$REPO_DIR/wrangler.wallet-release.production.toml" "$CLEAN_REPO/wrangler.wallet-release.production.toml"
cp "$REPO_DIR/wrangler.toml" "$CLEAN_REPO/wrangler.toml"
printf 'export const fixture = "fixture-original";\n' > "$CLEAN_REPO/workers/wallet-release/index.ts"
printf 'export const fixture = "module";\n' > "$CLEAN_REPO/src/lib/wallet-release-d1.ts"
git -C "$CLEAN_REPO" init -q
git -C "$CLEAN_REPO" config user.email "wallet-release-test@example.invalid"
git -C "$CLEAN_REPO" config user.name "Wallet release snapshot test"
git -C "$CLEAN_REPO" add .
git -C "$CLEAN_REPO" commit -qm "approved immutable deployment fixture"

cat > "$TMP_DIR/bin/bun" <<'STUB'
#!/usr/bin/env bash
printf 'bun|%s|%s\n' "$PWD" "$*" >> "$WALLET_RELEASE_TEST_MARKER"
exit 0
STUB
cat > "$TMP_DIR/bin/bunx" <<'STUB'
#!/usr/bin/env bash
printf 'bunx|%s|%s\n' "$PWD" "$*" >> "$WALLET_RELEASE_TEST_MARKER"
case "$*" in
  *"whoami"*)
    printf '%s\n' "$WALLET_RELEASE_PRODUCTION_ACCOUNT_ID"
    ;;
  *"--dry-run"*)
    printf '\n// changed only in mutable original checkout\n' >> "$WALLET_RELEASE_TEST_ORIGINAL_REPO/workers/wallet-release/index.ts"
    ;;
  *"deploy --config"*)
    grep -Fq 'fixture-original' "$PWD/workers/wallet-release/index.ts" || {
      echo "Deploy did not use the committed snapshot source" >&2
      exit 88
    }
    ;;
esac
exit 0
STUB
chmod +x "$TMP_DIR/bin/bun" "$TMP_DIR/bin/bunx"
: > "$WALLET_RELEASE_TEST_MARKER"
export WALLET_RELEASE_TEST_ORIGINAL_REPO="$CLEAN_REPO"
ACCOUNT_ID="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
output="$TMP_DIR/immutable-snapshot.log"
env -i PATH="$PATH" HOME="$HOME" WALLET_RELEASE_TEST_MARKER="$WALLET_RELEASE_TEST_MARKER" \
  WALLET_RELEASE_TEST_ORIGINAL_REPO="$CLEAN_REPO" \
  "${base_env[@]}" ALLOW_WALLET_RELEASE_PRODUCTION_DEPLOY=YES \
  WALLET_RELEASE_PRODUCTION_DATABASE_ID=f8dbaaf3-4c6b-40d5-9dce-ecaa839780e2 \
  WALLET_RELEASE_PRODUCTION_ACCOUNT_ID="$ACCOUNT_ID" \
  bash "$CLEAN_REPO/scripts/deploy-wallet-release-production.sh" >"$output" 2>&1 || {
    echo "Expected clean deployment to succeed using the detached approved checkout:" >&2
    cat "$output" >&2
    exit 1
  }
if ! grep -Fq 'bunx|/tmp/mekanix-wallet-release-deploy.' "$WALLET_RELEASE_TEST_MARKER"; then
  echo "Expected Wrangler stub to run from the isolated deployment checkout" >&2
  cat "$WALLET_RELEASE_TEST_MARKER" >&2
  exit 1
fi
if ! grep -Fq 'fixture-original' "$CLEAN_REPO/workers/wallet-release/index.ts" || \
   ! grep -Fq 'changed only in mutable original checkout' "$CLEAN_REPO/workers/wallet-release/index.ts"; then
  echo "Snapshot isolation regression test did not mutate the original checkout as expected" >&2
  exit 1
fi
if git -C "$CLEAN_REPO" worktree list --porcelain | grep -Fq "${TMPDIR:-/tmp}/mekanix-wallet-release-deploy."; then
  echo "Temporary deployment worktree registration was not cleaned up" >&2
  git -C "$CLEAN_REPO" worktree list --porcelain >&2
  exit 1
fi

echo "Production wallet Worker deploy guard rejects missing evidence, missing database ID, missing opt-in, untracked source, modified tracked source and hidden Git index states; clean deployments use a detached commit checkout isolated from subsequent mutations to the operator worktree."


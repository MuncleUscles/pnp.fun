#!/usr/bin/env bash
# Turnkey operator launch script for `MuncleUscles/rattle-json-ratchets` on `pnp.fun` (GenLayer Studionet 61999).
#
# Dry-run by default (`--dry-run`). Pass `--live` only when authorized to deploy Studionet contracts
# and push `MuncleUscles/rattle-json-ratchets` + `MuncleUscles/pnp.fun` (`ethpq.org` remains 100% untouched).
#
# Required env vars for `--live`:
#   ARENA_REPO            Path to `/Users/edgars/Dev/rattle-json-ratchets` (default: ../rattle-json-ratchets)
#   TRUSTED_RATCHET_IMAGE Pinned `ghcr.io/muncleuscles/rattle-json-ratchet-v1@sha256:...` digest
#   OPERATOR_KEY_FILE     Local Studionet operator private key file (0600)
#   VERIFIER_ADDRESS      EIP-55 verifier address for ResearchV6 constructor
#   EXECUTOR_ADDRESS      EIP-55 executor address for ResearchV6 constructor
#   VERIFIER_APP_ID       GitHub App ID for verifier
#   EXECUTOR_APP_ID       GitHub App ID for executor
set -euo pipefail

MODE="--dry-run"
if [[ "${1:-}" == "--live" ]]; then
  MODE="--live"
elif [[ "${1:-}" == "--dry-run" || -z "${1:-}" ]]; then
  MODE="--dry-run"
else
  echo "Usage: $0 [--dry-run | --live]" >&2
  exit 2
fi

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ARENA_REPO="${ARENA_REPO:-$(cd -- "$HERE/../rattle-json-ratchets" && pwd)}"

echo "==> [1/6] Checking repository cleanliness & ETHPQ zero-leak isolation..."
test -d "$ARENA_REPO/.open-math" || { echo "ERROR: Arena repo missing .open-math at $ARENA_REPO" >&2; exit 1; }

if grep -q 'rattle-json-ratchets' "$HERE/public/open/ethereum-pq.json"; then
  echo "FATAL: rattle-json-ratchets leaked into ethereum-pq.json! Aborting." >&2
  exit 1
fi

PROTOCOL_COMMIT="$(git -C "$HERE" rev-parse HEAD)"
POLICY_SHA="$(node -e '
  const fs = require("node:fs");
  const d = JSON.parse(fs.readFileSync(process.argv[1] + "/.open-math/open.json", "utf8"));
  process.stdout.write(d.policy.sha256);
' "$ARENA_REPO")"

echo "    Protocol repo:   $HERE @ $PROTOCOL_COMMIT"
echo "    Arena repo:      $ARENA_REPO"
echo "    Policy SHA-256:  $POLICY_SHA"

if [[ "$MODE" == "--dry-run" ]]; then
  echo "==> [DRY-RUN] Verifying scaffold & placeholder-address push guard..."
  LEDGER_NOW="$(node -e '
    const w = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    process.stdout.write(w["rattle-json-ratchets"].ledger);
  ' "$HERE/public/open/wallet-tracks.json")"
  INTAKE_NOW="$(node -e '
    const w = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    process.stdout.write(w["rattle-json-ratchets"].intake);
  ' "$HERE/public/open/wallet-tracks.json")"
  echo "    Current wallet-tracks.json ledger: $LEDGER_NOW"
  echo "    Current wallet-tracks.json intake: $INTAKE_NOW"
  if [[ "$LEDGER_NOW" == "0x1111111111111111111111111111111111111111" || "$INTAKE_NOW" == "0x2222222222222222222222222222222222222222" ]]; then
    echo "    [OK] Placeholder guard active: --live will deploy real Studionet ResearchV6 & WalletIntake contracts and refuse to push until both placeholders are replaced."
  fi
  echo "==> [DRY-RUN] All pre-launch invariants verified. Run with --live when ready to deploy."
  exit 0
fi

# --live mode requires clean git worktree in protocol repo and pinned GHCR image digest
git -C "$HERE" diff --quiet HEAD --
if [[ -n "$(git -C "$HERE" ls-files --others --exclude-standard)" ]]; then
  echo "ERROR: Untracked files in $HERE; commit changes before --live deployment." >&2
  exit 1
fi

: "${TRUSTED_RATCHET_IMAGE:?Set TRUSTED_RATCHET_IMAGE=ghcr.io/muncleuscles/rattle-json-ratchet-v1@sha256:...}"
: "${OPERATOR_KEY_FILE:?Set OPERATOR_KEY_FILE=/path/to/studionet-operator.key}"
VERIFIER_ADDRESS="${VERIFIER_ADDRESS:-0xd056cEFFE247A72EF263371B14F8c5ffec4B4D76}"
EXECUTOR_ADDRESS="${EXECUTOR_ADDRESS:-0xC39feB507D859Afce68BE44c5A792697174686bC}"
VERIFIER_APP_ID="${VERIFIER_APP_ID:-15368}"
EXECUTOR_APP_ID="${EXECUTOR_APP_ID:-15368}"

if [[ ! "$TRUSTED_RATCHET_IMAGE" =~ @sha256:[0-9a-f]{64}$ ]]; then
  echo "ERROR: TRUSTED_RATCHET_IMAGE must carry an immutable @sha256:<64-hex> digest." >&2
  exit 1
fi

JOURNAL_DIR="$(mktemp -d)"
trap 'rm -rf "$JOURNAL_DIR"' EXIT

echo "==> [2/6] Refreshing arena scaffold pinned to $PROTOCOL_COMMIT..."
node "$HERE/scripts/build-rattle-json-ratchets-scaffold.mjs" "$ARENA_REPO" "$PROTOCOL_COMMIT"
POLICY_SHA="$(node -e '
  const d = JSON.parse(require("node:fs").readFileSync(process.argv[1] + "/.open-math/open.json", "utf8"));
  process.stdout.write(d.policy.sha256);
' "$ARENA_REPO")"

CONSTRUCTOR_JSON="$JOURNAL_DIR/constructor.json"
node --input-type=module - "$ARENA_REPO" "$CONSTRUCTOR_JSON" "$VERIFIER_ADDRESS" "$EXECUTOR_ADDRESS" "${UPGRADER_ADDRESS:-0xCf2497c49C2eb7702515757ED0B7aff97aCdcF51}" <<'NODE'
import fs from 'node:fs';
import { loadOpenProblem, openNativeConfiguration } from './src/open-research.mjs';
const [arenaRepo, out, verifier, executor, upgrader] = process.argv.slice(2);
const depPath = `${arenaRepo}/.open-math/open-deployment.json`;
const dep = JSON.parse(fs.readFileSync(depPath, 'utf8'));
Object.assign(dep, { verifier, executor, upgrader });
fs.writeFileSync(depPath, JSON.stringify(dep, null, 2) + '\n');
const problem = loadOpenProblem(arenaRepo);
const cfg = openNativeConfiguration(problem);
fs.writeFileSync(out, JSON.stringify(cfg, null, 2) + '\n');
NODE

echo "==> [3/6] Deploying ResearchV6 ledger on GenLayer Studionet (chainId 61999)..."
LEDGER_JOURNAL="$JOURNAL_DIR/ledger-journal.json"
node "$HERE/scripts/manage-open.mjs" deploy "$CONSTRUCTOR_JSON" "$LEDGER_JOURNAL" --send
LEDGER_ADDR="$(node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).contract)' "$LEDGER_JOURNAL")"
LEDGER_TX="$(node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).hash)' "$LEDGER_JOURNAL")"

echo "==> [4/6] Stamping ResearchV6 ($LEDGER_ADDR) into arena .open-math/open-deployment.json..."
node - "$ARENA_REPO/.open-math/open-deployment.json" "$LEDGER_ADDR" "$LEDGER_TX" "$PROTOCOL_COMMIT" "$VERIFIER_ADDRESS" "$EXECUTOR_ADDRESS" "${UPGRADER_ADDRESS:-0xCf2497c49C2eb7702515757ED0B7aff97aCdcF51}" "$EXECUTOR_APP_ID" "$VERIFIER_APP_ID" "$POLICY_SHA" <<'NODE'
const fs = require('node:fs');
const [file, contract, deploymentTx, protocolCommit, verifier, executor, upgrader, appId, verifierAppId, policyHash] = process.argv.slice(2);
const dep = JSON.parse(fs.readFileSync(file, 'utf8'));
Object.assign(dep, {
  contract,
  deploymentTx,
  protocolCommit,
  verifier,
  executor,
  upgrader,
  appId: Number(appId),
  verifierAppId: Number(verifierAppId),
  policyHash,
});
fs.writeFileSync(file, JSON.stringify(dep, null, 2) + '\n');
NODE

echo "==> [5/6] Deploying WalletIntake bound to ResearchV6 ($LEDGER_ADDR)..."
INTAKE_JOURNAL="$JOURNAL_DIR/intake-journal.json"
node "$HERE/scripts/manage-wallet-intake.mjs" deploy "$ARENA_REPO" "$INTAKE_JOURNAL" --send
INTAKE_ADDR="$(node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).contract)' "$INTAKE_JOURNAL")"

node - "$ARENA_REPO/.open-math/wallet-intake.json" "$HERE/public/open/wallet-tracks.json" "$LEDGER_ADDR" "$INTAKE_ADDR" "$POLICY_SHA" <<'NODE'
const fs = require('node:fs');
const [intakeFile, tracksFile, ledger, intake, policy] = process.argv.slice(2);
const wi = JSON.parse(fs.readFileSync(intakeFile, 'utf8'));
wi.contract = intake;
wi.ledger = ledger;
wi.policyHash = policy;
fs.writeFileSync(intakeFile, JSON.stringify(wi, null, 2) + '\n');

const tracks = JSON.parse(fs.readFileSync(tracksFile, 'utf8'));
tracks['rattle-json-ratchets'] = { ledger, intake, policy, origin: 'https://pnp.fun' };
fs.writeFileSync(tracksFile, JSON.stringify(tracks, null, 2) + '\n');
NODE

echo "==> [6/6] Final placeholder guard check..."
if grep -qE '0x1111111111111111111111111111111111111111|0x2222222222222222222222222222222222222222' \
  "$HERE/public/open/wallet-tracks.json" \
  "$ARENA_REPO/.open-math/open-deployment.json" \
  "$ARENA_REPO/.open-math/wallet-intake.json"; then
  echo "FATAL: Placeholder contract addresses remain! Refusing to proceed." >&2
  exit 1
fi

if [[ "${CONFIGURE_GITHUB:-0}" == "1" ]]; then
  GH_REPO="${GH_ARENA_REPO:-MuncleUscles/rattle-json-ratchets}"
  echo "==> [GitHub] Configuring repository variables & 'protocol' environment on $GH_REPO..."
  gh api -X PUT "repos/$GH_REPO/environments/protocol" >/dev/null
  for kv in \
    "RATCHET_V1_IMAGE=$TRUSTED_RATCHET_IMAGE" \
    "OPEN_INTAKE_CAP=enforce" \
    "OPEN_INTAKE_FAILURE_LOCKOUT=enforce" \
    "OPEN_INTAKE_UNCREDITED_POOL=100" \
    "OPEN_PREFLIGHT_SLOTS=2" \
    "OPEN_PREVERIFY_SLOTS=1" \
    "OPEN_WORKER_ACT_ON_ACCEPTED=1" \
    "OPEN_WORKER_BUDGET_MINUTES=180" \
    "OPEN_WORKER_CONCURRENCY=3" \
    "OPEN_WORKER_CREDIT_AFTER_FINALITY=1" \
    "OPEN_WORKER_PIPELINE=1" \
    "OPEN_WORKER_READ_AHEAD=1" \
    "OPEN_WORKER_SHORT_RECEIPTS=1"; do
    gh variable set "${kv%%=*}" --repo "$GH_REPO" --body "${kv#*=}"
  done
  echo "    Set 13 repo variables and ensured 'protocol' environment on $GH_REPO."
  echo "    Ensure environment secrets VERIFIER_SIGNING_KEY, EXECUTOR_SIGNING_KEY, STUDIO_API_KEY are set on 'protocol'."
fi

echo "SUCCESS: ResearchV6 ($LEDGER_ADDR) and WalletIntake ($INTAKE_ADDR) deployed and stamped."
echo "Next: run 'npm test' in $HERE, configure RATCHET_V1_IMAGE=$TRUSTED_RATCHET_IMAGE + 'protocol' secrets on MuncleUscles/rattle-json-ratchets (or rerun with CONFIGURE_GITHUB=1), and push main + research."

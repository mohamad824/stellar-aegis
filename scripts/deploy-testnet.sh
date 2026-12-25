#!/usr/bin/env bash
# Deploy a NEW instance of the Aegis Soroban evidence anchor to Stellar
# TESTNET and anchor one evidence hash (deployment + invocation), then
# read it back (verification). Wraps scripts/deploy-aegis-anchor.mjs.
#
# The existing, already-deployed instance does NOT need this script:
#   contract  CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB
#   anchor tx 721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44
#             (ledger 6427279)
# Verify that instance read-only with scripts/verify-testnet-anchor.sh.
# Running this script with --execute creates a DIFFERENT contract ID.
#
# Usage:
#   scripts/deploy-testnet.sh                 # dry run: plan only, no tx
#   scripts/deploy-testnet.sh --verify-only   # verify existing instance
#   scripts/deploy-testnet.sh --execute       # deploy NEW testnet instance
#   scripts/deploy-testnet.sh --build --execute
#                                             # build wasm first, then deploy
#
# Environment (optional, passed through; secrets are never printed):
#   AEGIS_ANCHOR_SECRET   deployer/submitter secret (S...). If unset, an
#                         ephemeral keypair is generated in memory and
#                         Friendbot-funded; the secret is discarded, so
#                         the new instance is frozen after one anchor.
#   AEGIS_ANCHOR_WASM     wasm path (default: contracts/aegis-anchor/
#                         target/wasm32v1-none/release/aegis_anchor.wasm)
#   AEGIS_EVIDENCE_HASH   64-hex hash to anchor (default: chain.head of
#                         docs/TESTNET-EVIDENCE-10.json)
#   AEGIS_NETWORK_CONTEXT label stored with the anchor (default "testnet")
#   AEGIS_RPC_URL         default https://soroban-testnet.stellar.org
#
# Testnet only: the network passphrase is pinned to testnet in
# scripts/deploy-aegis-anchor.mjs; this script cannot target mainnet.
set -eu

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

EXECUTE=0
BUILD=0
VERIFY_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --execute) EXECUTE=1 ;;
    --build) BUILD=1 ;;
    --verify-only) VERIFY_ONLY=1 ;;
    -h|--help)
      sed -n '2,34p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "deploy-testnet: unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

if [ "$VERIFY_ONLY" = "1" ]; then
  exec scripts/verify-testnet-anchor.sh
fi

WASM="${AEGIS_ANCHOR_WASM:-contracts/aegis-anchor/target/wasm32v1-none/release/aegis_anchor.wasm}"

if [ "$BUILD" = "1" ]; then
  # soroban-sdk 30 contracts must be built with stellar-cli v30+
  # (`stellar contract build`), per the SDK release notes.
  if ! command -v stellar >/dev/null 2>&1; then
    echo "deploy-testnet: stellar-cli v30+ is required to build (soroban-sdk 30)" >&2
    exit 2
  fi
  echo "Building anchor wasm (contracts/aegis-anchor, stellar contract build)..."
  (cd contracts/aegis-anchor \
    && PATH="$HOME/.cargo/bin:$PATH" stellar contract build)
fi

if [ "$EXECUTE" != "1" ]; then
  cat <<EOF
Dry run — no transaction will be sent.

Existing testnet instance (already deployed; verify it read-only):
  contract  CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB
  anchor tx 721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44 (ledger 6427279)
  verify:   scripts/verify-testnet-anchor.sh
  explorer: https://stellar.expert/explorer/testnet/contract/CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB

--execute would, on Stellar TESTNET only:
  1. deployment  upload wasm ($WASM), create contract with the
                 deployer as the single authorized submitter;
  2. invocation  anchor one evidence hash (default: chain.head of
                 docs/TESTNET-EVIDENCE-10.json) via anchor(...);
  3. verification read get()/count() back over RPC simulation and
                 check a duplicate anchor is rejected in simulation.
It creates a NEW contract ID; it does not modify the instance above.
Without AEGIS_ANCHOR_SECRET the deployer key is ephemeral and
discarded, freezing the new instance after its first anchor.

Re-run with --execute to deploy a new instance.
EOF
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo "deploy-testnet: node is required (see package.json engines)" >&2
  exit 2
fi
if [ ! -d node_modules/@stellar/stellar-sdk ]; then
  echo "deploy-testnet: dependencies not installed; run: npm ci" >&2
  exit 2
fi
if [ ! -f "$WASM" ]; then
  echo "deploy-testnet: wasm not found: $WASM" >&2
  echo "Build it first: scripts/deploy-testnet.sh --build --execute" >&2
  exit 2
fi

echo "Deploying a NEW Aegis anchor instance to Stellar TESTNET..." >&2
echo "Existing instance CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB is not modified." >&2
exec node scripts/deploy-aegis-anchor.mjs

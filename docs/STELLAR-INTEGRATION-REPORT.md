<!-- docs-consistency: v1
status: current
commit: 752e457
timestamp: 2026-12-25T20:26:34Z
reproduction: npm run verify:differential -- --testnet && npm run demo:60-7
result: testnet read-back PASS ledger 6434451, SDP 7.2.0 operator-run local deployment SUCCESS, demo 7 steps SIMULATION; pilot 0, reviewer 0
validation: operator-run
-->

# Stellar integration report (26 Dec 2026)

Evidence classification used throughout: REAL TESTNET (Stellar testnet
ledger evidence), LOCAL INTEGRATION (real engines/stores on one host),
SIMULATION (deterministic fixtures), MOCK (labelled test doubles).
Author-run and CI results only: independent reviewer 0, external
operator pilot 0, production deployment 0. Nothing here is an audit,
customer adoption, or production-readiness claim.

## REAL TESTNET evidence
- Operator-run local SDP 7.2.0 deployment: disbursement payment
  SUCCESS, Horizon testnet successful at ledger 6434451;
  Praesidium smoke mapped 1/1 and ledger-verified 1/1
  (docs/SDP-LIVE-DEPLOYMENT-20261225.md). Not a third-party tenant,
  not production, SDP UI not run.
- Differential `--testnet` read-back of that hash: PASS this run.
- Prior operator-run testnet workflows: operator-100 (100/100
  settled exactly once), pilot-validation 15/15 scenarios
  (docs/PILOT-EVIDENCE.md), Soroban anchor + Evidence Registry
  testnet contracts. All operator-run; pilot operator 0.

## LOCAL INTEGRATION / SIMULATION
- SDK differential (offline), SDP adapter mapping regression tests
  against upstream-shaped JSON, demo:60-7 seven steps SIMULATION
  (valid GO, duplicate BLOCKED, UNKNOWN held, blind retry REFUSED,
  fixture ledger SETTLED, receipt VERIFIED, tampered REJECTED) in
  ~9-15 ms; `--testnet` adds read-only anchor read-back only.
- x402/MPP adapters remain mapping-only; no facilitator/peer
  interop claimed. Freighter path not tested with a physical wallet.

## Boundary
Praesidium complements SDP/SDK/Horizon/RPC/wallets; it never holds
keys, signs, or submits. UNKNOWN is never blind-retried; a hash or
digest alone is never settlement proof.

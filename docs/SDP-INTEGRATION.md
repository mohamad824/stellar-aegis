# SDP Integration — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 5725d22
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && node --test test/ecosystem.test.mjs && npm run compare:ecosystem
result: ecosystem-native assurance layer operator-run; SDP adapter mapping-and-local-engine, not tested against an actual SDP deployment; pilot 0, independent reviewer 0
validation: operator-run
-->

Status: **optional adapter implemented as mapping-and-local-engine;
NOT tested against an actual SDP deployment. No direct-integration
claim is made.**

`createSdpAdapter({ policy, guard })` in `src/ecosystem.mjs`:

1. `receiveInstruction(sdpPayment, context)` — maps an SDP-shaped
   payment (`id`, `distributionAccount`, `receiver`, `asset`,
   `amount`, `memo`) to a Praesidium payment instruction with an
   independent payment identity, evaluates operator policy, reserves
   cross-system idempotency, and issues a single-use execution
   authorization only on ALLOW + reservation.
2. `observeOutcome(instruction, outcome, prior)` — classifies a
   duplicate transaction hash separately from a duplicate business
   instruction.
3. `reconcileAndReceipt(instruction, ledgerEvidence)` — independent
   reconciliation plus a verifiable receipt.

SDP internals are not modified. SDP keeps disbursement creation,
channel accounts, retry, and submission. To claim direct integration,
a future run must execute this adapter against a real SDP environment
(testnet tenant, real payment lifecycle) and publish the evidence;
until then the honest label above stands.

# Core Workflow — VALIDATE → PROTECT → RECOVER → VERIFY

<!-- docs-consistency: v1
status: current
commit: 646d028
timestamp: 2026-12-25T10:40:00Z
reproduction: npm run demo:core && npm test
result: synchronized to anchor 646d028; JS 421 pass / 0 fail / 18 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

How can a payment operator safely execute, recover, and
independently verify every payout without accidentally paying twice?

1. **VALIDATE** — policy engine checks destination, asset, network,
   amount, approvals (fingerprint-bound, role-separated); missing
   evidence fails closed with an explained DENY.
2. **PROTECT** — cross-system idempotency reserves the stable
   payment identity (single winner under concurrency); execution
   authorization is single-use, bound to the exact instruction.
   The operator's signer keeps the keys; Praesidium never signs.
3. **RECOVER** — UNKNOWN outcomes are investigated by hash against
   ledger evidence, never blindly retried; settled / failed /
   pending / unverified are distinct states.
4. **VERIFY** — Prove payment outcomes with verifiable evidence: reconciliation compares instruction vs ledger;
   the verifiable receipt is tamper-evident and offline-checkable.
   A valid digest alone never proves payment — matching ledger
   evidence does.

Demo (SIMULATED, five scenarios: valid, duplicate, UNKNOWN,
settled, tampered): `npm run demo:core`.
Real testnet: `npm run operator:100`, `npm run pilot:validation`.

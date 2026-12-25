# Value Proposition — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 1c32d35
timestamp: 2026-12-25T09:07:43Z
reproduction: npm ci && npm run demo:market-fit && npm run judge:path
result: market-fit transformation at anchor 1c32d35; JS 397 pass / 0 fail / 18 skipped operator-run; pilot 0, independent reviewer 0, no customer validation claimed
validation: operator-run
-->

**Never Lose Track of a Stellar Payment.**

Prevent unsafe payouts, reduce duplicate payment risk, resolve uncertain
transaction outcomes, and independently verify settlement.

| Benefit | Operator outcome | Evidence |
|---|---|---|
| Prevent duplicate payout attempts | Nobody is paid twice on retry | idempotency-bound reservation; duplicate rejected in judge:path and operator-100 |
| Recover uncertain outcomes | UNKNOWN resolved by hash, never blind-retry | recovery state machine; testnet UNKNOWN resolved in operator-100 |
| Verify settlement | Receipts check offline without trusting us | RIVF Python verifier, `./verify.sh` |

Measurable in a pilot: blocked-before-signing count, duplicate attempts stopped,
UNKNOWN resolution time, reconciliation exceptions, integration time. None of
these customer metrics exist yet: **pilot 0**. SAFE/GO is not a guarantee.

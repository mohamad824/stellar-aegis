<!-- docs-consistency: v1
status: historical
commit: 3a6c643
timestamp: 2026-12-26T04:08:00Z
reproduction: PostgreSQL tests in test/postgres-final-hardening.test.mjs (CI markers JS PG IDENTITY CONFLICTS EXECUTED, JS PG FAILURE-RECONNECT EXECUTED); npm run demo:60-7; JS 569 pass / 0 fail / 31 skipped
result: PG connection termination/reconnect/restart/tx-rollback proven, four receipt identity conflicts rejected separately, production startup fails closed without explicit multi-operator/strict; pilot 0, independent reviewer 0
validation: operator-run
historical-reason: dated stage report at anchor 3a6c643 (26 Dec 2026); superseded as current claim by anchor 9797949 truth audit, body preserved as dated evidence
-->

# PostgreSQL failure, identity conflicts, strict deployment (26 Dec 2026)

## 1. PostgreSQL failure testing

New test `failure: connection terminated, reconnect, restart, tx
recovery` in `test/postgres-final-hardening.test.mjs` (CI marker
`JS PG FAILURE-RECONNECT EXECUTED`, required — no silent skip):

- Committed reservation on a dedicated pool; its backend is killed
  server-side (`pg_terminate_backend`): the in-flight query rejects,
  the pool reconnects, and a duplicate of the committed payout is
  still blocked.
- An uncommitted transaction on a severed connection rolls back —
  the probe row is absent afterwards (transaction recovery).
- Restart: the pool is ended and a brand-new pool (process-restart
  equivalent) still blocks the duplicate, reads the reservation,
  and the hash chain verifies.

Verified locally against embedded PostgreSQL (20/20 in the file)
and required in CI. This is failure testing of the store, not
production HA: automated failover/promotion remains manual and
unproven, as stated in SECURITY.md.

## 2. Identity conflict testing

New test `identity conflicts: payment/ledger/idempotency/digest
each rejected separately` (CI marker `JS PG IDENTITY CONFLICTS
EXECUTED`). Against one registered receipt, four variants each
colliding on exactly one identity are rejected with the specific
reason: paymentId, ledger operation (tx hash + operation index),
sender+idempotency key, and exact digest replay. Rejected variants
burn nothing — their fresh identities remain claimable afterwards.
This complements the 8-process same-paymentId race fixed earlier
today (`JS PG RECEIPT RACE EXECUTED`).

## 3. Strict deployment enforcement

`assertProductionDeployment()` in `src/deployment-mode.mjs`, wired
into REST server construction (`createAegisServer`): when a
deployment declares itself production (`PRAESIDIUM_PRODUCTION=1` or
`NODE_ENV=production`), startup refuses unless an explicit
`multi-operator`/`strict` mode is configured
(`PRAESIDIUM_DEPLOYMENT_MODE`). Omitted mode, explicit
single-operator, unknown mode, and strict-default-without-explicit
config all fail closed with `PRODUCTION_DEPLOYMENT_MODE_REQUIRED`.
Outside production it is a no-op; the permissive local default
keeps its structured high-severity warnings. Regression tests in
`test/deployment-mode-strict.test.mjs`.

## 4. End-to-end demo

`npm run demo:60-7` — one marketplace payout flow, labelled
SIMULATION: preflight GO + reserved → duplicate BLOCKED → UNKNOWN
outcome held → blind retry REFUSED → ledger evidence SETTLED
(fixture) → sealed receipt VERIFIED → tampered receipt REJECTED.
`--testnet` adds a read-only read-back of the existing Soroban
anchor hash (real testnet evidence, commitment only — not
settlement of the demo payment). Real testnet settlement evidence
lives in `npm run operator:100` and the x402 live run (ledger
6443840); the demo never conflates the two.

## 5. Market fit

- **Target user:** marketplace payout operators paying many sellers
  repeatedly on Stellar (then payroll/remittance/batch operators).
- **Loss prevented:** a payout that times out or returns UNKNOWN
  is retried blindly and the seller is paid twice; or a settlement
  is claimed that never landed. Duplicate payouts are direct,
  unrecoverable cash loss; uncertain outcomes freeze operations
  teams in manual reconciliation.
- **Why Praesidium in the Stellar ecosystem:** Stellar settles
  payments; SDP disburses them; wallets sign them. None of them
  owns the operator-side assurance question — "was this exact
  payout already reserved, did it actually settle, and can I prove
  it without trusting my own database?" Praesidium complements
  SDK/Horizon/Soroban/SDP with duplicate prevention, UNKNOWN
  recovery without blind retry, and ledger-backed verifiable
  receipts. No custody, no keys, never signs, never submits.

Honest limits unchanged: pilot operator 0, independent reviewer
0, security audit none, WTP unmeasured, not production-ready,
production HA unproven. JS 569 pass / 0 fail / 31 skipped
(PostgreSQL suites execute in CI).

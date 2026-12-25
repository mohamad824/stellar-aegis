# SDP Integration — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: b296bb5
timestamp: 2026-12-25T10:30:00Z
reproduction: npm ci && node --test test/ecosystem.test.mjs test/score95-blockers.test.mjs && node scripts/sdp-live-smoke.mjs
result: SDP adapter field mapping verified against upstream SDP source schema backend@1766011; live smoke NOT RUN against real tenant; pilot 0, independent reviewer 0
validation: operator-run
-->

Status: **optional adapter, mapping-and-local-engine, field mapping
verified against upstream SDP source schema; NOT tested against an
actual SDP deployment. No direct-integration claim is made.**

Correction found 25 Dec 2026: the first adapter assumed a flat
invented shape (`distributionAccount`, `receiver`, asset string)
that real SDP never emits. `mapSdpPayment` now maps the real SDP
Payment JSON verified in `stellar-disbursement-platform-backend`
@1766011 (`internal/data/payments.go`): `id`, `amount`, `status`
(DRAFT/READY/PENDING/PAUSED/SUCCESS/FAILED/CANCELED),
`stellar_transaction_id`, `asset{code,issuer}`,
`receiver_wallet{stellar_address,stellar_memo}`, `sender_address`,
`external_payment_id`. `classifySdpOutcome` never allows blind
retry; SDP SUCCESS without a transaction id is UNVERIFIED, and
SUCCESS with one still requires ledger verification.

`createSdpAdapter({ policy, guard })` in `src/ecosystem.mjs`:

1. `receiveInstruction(sdpPayment, context)` — maps a real SDP
   payment to a Praesidium instruction with independent payment
   identity, evaluates policy, reserves cross-system idempotency,
   issues single-use authorization only on ALLOW + reservation.
2. `observeSdpOutcome(sdpPayment)` / `observeOutcome(...)` —
   outcome classification; duplicate transaction hash kept
   separate from duplicate business instruction.
3. `reconcileAndReceipt(instruction, ledgerEvidence)` — independent
   reconciliation plus a verifiable receipt.

## Path to a real deployment test

Local SDP deployment assessed 25 Dec 2026: SDP requires Docker
v20.10+ (or Kubernetes/Helm) and 4GB+ RAM; the current VM has
neither Docker/Go nor the free RAM, so no local deployment was
faked. On any suitable host: run SDP's testnet setup wizard
(`make setup` in the SDP backend repo), create a tenant and a
disbursement, then:

```
SDP_BASE_URL=https://your-sdp.example SDP_API_TOKEN=... \
  node scripts/sdp-live-smoke.mjs
```

The smoke is read-only (lists payments, maps them through the
adapter) and exits 2 NOT RUN without `SDP_BASE_URL`. Only a green
run against a real tenant upgrades the label above.

SDP internals are not modified. SDP keeps disbursement creation,
channel accounts, retry, and submission.

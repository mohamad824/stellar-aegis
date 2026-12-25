# SDP Integration — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: e34bf11
timestamp: 2026-12-25T10:30:00Z
reproduction: npm ci && node --test test/ecosystem.test.mjs test/score95-blockers.test.mjs && node scripts/sdp-live-smoke.mjs
result: SDP adapter tested against actual SDP 7.2.0 testnet deployment 25 Dec 2026 (operator-run local); payment SUCCESS ledger 6434451; smoke mapped 1/1 ledgerVerified 1/1; pilot 0, independent reviewer 0
validation: operator-run
-->

Status: **optional adapter, mapping-and-local-engine, tested
against an actual SDP deployment** — SDP 7.2.0 run operator-local
on testnet 25 Dec 2026 (official image binary extracted without a
Docker daemon + embedded PostgreSQL; tenant provisioned, real
disbursement paid 1 XLM, SUCCESS at ledger 6434451, Praesidium
smoke mapped 1/1 with Horizon ledger verification). Not a
third-party tenant, not production. Full record:
[SDP-LIVE-DEPLOYMENT-20261225.md](SDP-LIVE-DEPLOYMENT-20261225.md).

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

## Reproduce against a real deployment

SDP's documented path is Docker v20.10+ (or Kubernetes/Helm) and
4GB+ RAM. The 25 Dec 2026 run used a lighter feasible path on a
VM without Docker/Go: official image layers extracted via the
registry API, static binary run directly, embedded PostgreSQL —
see the deployment record above. On any SDP tenant (yours or a
partner's), with a read token:

```
SDP_BASE_URL=https://your-sdp.example SDP_API_TOKEN=... \
  node scripts/sdp-live-smoke.mjs
```

The smoke is read-only (lists payments, maps them through the
adapter, verifies every SDP SUCCESS hash against Horizon) and
exits 2 NOT RUN without `SDP_BASE_URL`.

SDP internals are not modified. SDP keeps disbursement creation,
channel accounts, retry, and submission.

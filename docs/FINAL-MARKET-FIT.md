# Final Market Fit — Stellar Praesidium

<!-- docs-consistency: v1
status: historical
commit: 7666097
timestamp: 2026-12-25T12:27:00Z
reproduction: node scripts/market-fit-demo.mjs && node scripts/readiness-gate.mjs
result: positioning defensible vs official SDP docs; pilot 0, WTP not measured, JS 430 pass
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

**Positioning:** Payment Assurance Infrastructure for Marketplace
Payouts on Stellar. Praesidium is an assurance and reconciliation
layer around existing payment workflows (SDP, SDK, Horizon/RPC,
wallets, signers). It replaces none of them, holds no keys, never
signs, never submits.

## The operator problem
A marketplace payout run pays hundreds of sellers. Three failures
cost money and support time: (1) a recipient who cannot receive
(no account, no trustline, wrong asset); (2) a duplicate payout
from a retried batch, a second system, or a manual re-send;
(3) an UNKNOWN outcome — the submission response timed out, so the
operator does not know whether money moved. Retrying blindly can
pay twice; waiting strands the seller. Official Horizon guidance
confirms the ambiguity is real: a 504 timeout is a warning, not a
failure, and the client must poll the transaction hash
(https://developers.stellar.org/docs/data/apis/horizon/api-reference/errors/error-handling,
checked 25 Dec 2026).

## What existing Stellar infrastructure already solves (verified)
SDP is a bulk-disbursement platform with payment statuses
DRAFT/READY/PENDING/PAUSED/SUCCESS/FAILED/CANCELED, status history,
`external_payment_id`, `stellar_transaction_id`, asset and receiver
wallet objects, and retry of FAILED payments
(https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/user-interface/payments
and https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/api-reference/retrieve-a-payment
and https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/api-reference/retry-payments,
checked 25 Dec 2026). SDP troubleshooting documents
`op_no_trust` / `op_underfunded` / `op_no_destination` handling
(https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/troubleshooting).
Praesidium claims none of that as missing.

| Capability | Existing Stellar infrastructure | Praesidium |
|---|---|---|
| Payment infrastructure | SDP disbursements, channel accounts, TSS submission, Horizon/RPC | Integrates; never submits |
| Payment preflight | SDP receiver/asset handling; Horizon error codes after submission | Unified pre-signing assurance decision (GO/RISKY/WILL FAIL + repair plan) |
| Duplicate protection | SDP payment identity inside SDP; retry only for FAILED | Cross-system idempotency across the operator's own systems before signing |
| UNKNOWN recovery | SDP status/history + tx id; Horizon hash polling | Explicit fail-closed state machine; UNKNOWN never reissued blindly |
| Settlement verification | Ledger + Horizon are the source of truth | Independent evidence verification: tx-to-payment binding, amount/destination/asset match, offline receipt |

## Where the added value is — and is not
Defensible: one assurance decision before signing across systems
the operator already runs; duplicate protection that spans a
marketplace backend, SDP, and manual recovery; UNKNOWN handling
that refuses blind retry; audit evidence a third party can verify
offline. Not claimed: disbursement operations, custody, signing,
submission, receiver onboarding, or market demand.

## Assumptions and limitations
Pilot operator count **0**, independent reviewer **0**,
willingness-to-pay **not measured** (25 Dec 2026). Frequency and
cost of duplicate/UNKNOWN incidents in real marketplaces are
unproven here; the 500-payment demo is SIMULATED
(`npm run demo:market-fit`). Outreach sent is not a pilot.

# Feature Inventory — Product Focus Consolidation (25 Dec 2026)

<!-- docs-consistency: v1
status: current
commit: 7bc9f5d
timestamp: 2026-12-26
reproduction: npm run demo:core && npm test
result: synchronized to anchor 7bc9f5d; JS 611 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

One product: **Stellar Praesidium — Payment Assurance Infrastructure
for Stellar.** Prevent duplicate Stellar payouts, resolve uncertain
payment outcomes, and prove settlement with ledger-backed evidence.
Primary customer: marketplace payout operators; secondary: payroll,
remittance, batch disbursement. Not a replacement for Stellar, SDP,
wallets/signers, or submission infrastructure.

## A. CORE — six capabilities under three pillars

| Capability | Pillar | Where it lives |
|---|---|---|
| Payment Policy Engine (validation is Protect's first step) | PROTECT | `src/ecosystem.mjs evaluatePolicy`, `src/validate.mjs`, Rust kernel (`crates/`) |
| Cross-System Idempotency | PROTECT | `CrossSystemIdempotencyGuard`, DuplicateGuard stores (memory/file/SQLite/PostgreSQL) |
| Execution Authorization | PROTECT | `ExecutionAuthorizationGate`, signing gate, durable authorization registry, operator key registry |
| UNKNOWN Recovery | RECOVER | `src/recovery-machine.mjs`, `src/persistent-recovery.mjs`, recovery engines |
| Ledger Reconciliation | RECOVER → VERIFY | `reconcileIndependent`, dual-Horizon, `src/ledger-settlement.mjs` |
| Verifiable Receipt | VERIFY | `issueVerifiableReceipt` / `verifyVerifiableReceipt`, evidence receipt, RIVF Python verifier |

That is the whole product surface: PROTECT prevents duplicate/unsafe
payouts, RECOVER resolves uncertain outcomes without blind resubmission,
VERIFY proves settlement from ledger evidence. Everything below is
supporting or internal machinery, not a separate product or pillar.

## B. SUPPORTING / INTERNAL (not product identity)
Operator CSV batch (`src/operator.mjs`), REST + HMAC webhooks,
anomaly HOLD (feeds policy, never authorizes), Merkle receipt batches
(receipt aggregation), recovery fencing, observability, benchmark,
live/judge demos, market-fit 500-seller simulation, pilot/WTP/readiness
instruments. Internal module names for these mechanisms are engineering
provenance only.

## C. EXPERIMENTAL (optional adapters, not product identity)
SDP adapter (deployment-tested vs real SDP 7.2.0 testnet tenant,
operator-run local, 25 Dec 2026; not third-party/production),
x402 adapter (mapping + live testnet facilitator settle 26 Dec 2026), MPP adapter (mapping-only), Soroban
evidence anchor (testnet), Freighter path (not physical-wallet tested).

## D. REDUNDANT / CONSOLIDATED
Anomaly detection, recovery fencing, Merkle aggregation, risk scoring,
and payment-status tracking are consolidated conceptually under the six
core capabilities above; no module was deleted (dependency and
security analysis: each carries tested invariants), but the public
product surface is one workflow — PROTECT → RECOVER → VERIFY, with
validation as Protect's first step (`npm run demo:core`,
docs/CORE-WORKFLOW.md). Historical dated reports are preserved as
records, not current claims.

## Honest status
Pilot operator 0 (outreach sent to Flyn and Payd 25 Dec 2026, no
reply yet), independent reviewer 0, paid customer 0, WTP not
measured, production use none. Product-market fit is NOT claimed.

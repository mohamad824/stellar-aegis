# Feature Inventory — Product Focus Consolidation (25 Dec 2026)

<!-- docs-consistency: v1
status: current
commit: 646d028
timestamp: 2026-12-25T10:40:00Z
reproduction: npm run demo:core && npm test
result: synchronized to anchor a07e01d; JS 512 pass / 0 fail / 18 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

One product: **Stellar Praesidium — Payment Assurance Infrastructure
for Stellar.** Prevent duplicate Stellar payouts, resolve uncertain
payment outcomes, and prove settlement with ledger-backed evidence.
Primary customer: marketplace payout operators; secondary: payroll,
remittance, batch disbursement. Not a replacement for Stellar, SDP,
wallets/signers, or submission infrastructure.

## A. CORE (six capabilities, retained)
1. Payment Policy Engine — `src/ecosystem.mjs evaluatePolicy`,
   `src/validate.mjs`, Rust kernel (`crates/`), GateCheck preflight.
2. Cross-System Idempotency — `CrossSystemIdempotencyGuard`,
   DuplicateGuard stores (memory/file/SQLite/PostgreSQL).
3. UNKNOWN Recovery — `src/recovery-machine.mjs`,
   `src/persistent-recovery.mjs`, SettleBack engines.
4. Ledger Reconciliation — `reconcileIndependent`, dual-Horizon,
   `src/ledger-settlement.mjs`.
5. Verifiable Receipt — `issueVerifiableReceipt` /
   `verifyVerifiableReceipt`, evidence receipt, RIVF Python verifier.
6. Execution Authorization — `ExecutionAuthorizationGate`,
   signing gate, durable authorization registry, operator key registry.

## B. SUPPORTING
Operator CSV batch (`src/operator.mjs`), REST + HMAC webhooks,
Sentinel anomaly HOLD (feeds policy, never authorizes), Proof
Network Merkle batches (receipt aggregation), Recovery Intelligence
(fencing for recovery), observability, benchmark, live/judge demos,
market-fit 500-seller simulation, pilot/WTP/readiness instruments.

## C. EXPERIMENTAL (optional adapters, not product identity)
SDP adapter (deployment-tested vs real SDP 7.2.0 testnet tenant,
operator-run local, 25 Dec 2026; not third-party/production),
x402 adapter (mapping + live testnet facilitator settle 26 Dec 2026), MPP adapter (mapping-only), Soroban
evidence anchor (testnet), Freighter path (not physical-wallet tested).

## D. REDUNDANT / CONSOLIDATED
Sentinel, Recovery Intelligence, Proof Network, risk scoring, and
payment-status tracking are consolidated conceptually under the six
core capabilities above; no module was deleted (dependency and
security analysis: each carries tested invariants), but the public
product surface is now one workflow — VALIDATE → PROTECT → RECOVER
→ VERIFY (`npm run demo:core`, docs/CORE-WORKFLOW.md). Historical
dated reports are preserved as records, not current claims.

## Honest status
Pilot operator 0 (outreach sent to Flyn and Payd 25 Dec 2026, no
reply yet), independent reviewer 0, paid customer 0, WTP not
measured, production use none. Product-market fit is NOT claimed.

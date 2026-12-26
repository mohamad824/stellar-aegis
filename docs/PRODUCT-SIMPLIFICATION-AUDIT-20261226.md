# Product Simplification Audit — 26 Dec 2026

<!-- docs-consistency: v1
status: historical
commit: c9d24b0
timestamp: 2026-12-26
reproduction: npm test && node scripts/docs-consistency.mjs
result: dated report; JS 584 pass / 0 fail / 31 skipped operator-run at anchor c9d24b0; pilot 0, no independent reviewer
validation: operator-run
historical-reason: dated stage report, counts describe this stage only
-->

Mode: audit first, then staged surface changes. **No module was deleted.**
Dependency check showed the internal names are load-bearing (e.g.
`recovery-intelligence.mjs` is imported by `auto-failover.mjs`,
`fault-injection.mjs`, `recovery-metrics.mjs`; `sentinel.mjs` /
`proof-network.mjs` are public exports in `src/index.mjs` with their own
test suites), so removal would break security paths and the public API
for zero user benefit. Simplification therefore happens at the product
surface: one product, three pillars.

## Three pillars (user-facing)

1. **PROTECT — prevent duplicate payments.** Validation, idempotency,
   replay protection, authorization, duplicate-execution prevention and
   the signing gate. (The internal VALIDATE stage remains; it is step
   one inside Protect, not a separate product.)
2. **RECOVER — resolve uncertain payments.** UNKNOWN handling, safe
   recovery, reconciliation, retry protection.
3. **VERIFY — prove settlement.** Ledger verification, Soroban receipt
   anchoring, evidence, receipt integrity, audit trail. (Merkle proofs
   are an evidence implementation detail, not a feature.)

Positioning (canonical, used in README / landing / judge guide):
"Stellar Praesidium is payment assurance infrastructure for marketplace
payout operators. It prevents duplicate payments, safely recovers
uncertain transactions, and verifies Stellar settlements."
Praesidium complements SDP, wallets, signers and Horizon; it replaces
none of them, holds no keys, never signs, never submits.

## Module classification (46 files in src/)

| Class | Modules | Treatment |
|---|---|---|
| CORE (three pillars) | validate, signing-gate, payment-intent, operator-auth, deployment-mode, recovery-machine, persistent-recovery, ledger-settlement, evidence-receipt, verifier, independent-verifier, horizon, flow, assurance, chain, rest, operator, stores/*, shared-registry, hashchain-store | Kept; security-critical |
| INTERNAL (needed, not a feature) | sentinel, sentinel-outcomes, proof-network, recovery-intelligence, recovery-metrics, claim-consistency, sha256, capability, observability, operator-key-registry | Kept; removed from judge-facing language earlier, names stay internal |
| OPTIONAL (deployment-specific) | auto-failover, distributed2, dual-horizon, ecosystem, integrations, external-payment-adapter, batch, market-fit, self-service-pilot, top5, benchmark, simulator12, fault-injection, demo, live-demo | Kept; documented as deployment/demo capability, not pillars |
| REDUNDANT | None safely removable today | Candidates for future merge (demo/live-demo/simulator12 overlap) require dependency + test migration first; not deleted blind |

Rust kernel: kept — it is the decision kernel with its own test suite
(62 pass), a real security responsibility, not decoration.
PostgreSQL registry: infrastructure layer. Multi-host/HA: deployment
capability, not proof of production HA. Soroban anchor: part of Verify.

## What changed in this pass

- README, landing page and judge guide present **PROTECT → RECOVER →
  VERIFY**; validation is described inside Protect.
- Dashboard: three pillar cards (Protect Payments / Recover Payments /
  Verify Settlement), section headings renamed to match, simple display
  statuses (PROTECTED / PROCESSING / NEEDS REVIEW / RECOVERED /
  VERIFIED / FAILED) mapped as labels only — internal safety semantics
  (UNKNOWN, blocked, unverified) are unchanged.
- Canonical positioning sentence synchronized across README, landing
  and judge guide.
- 60-second demo unchanged and re-verified: `npm run judge:path`
  (duplicate blocked → UNKNOWN held → settlement verified), plus the
  browser flow and dashboard guided scenario, all labelled SIMULATION
  where simulated.

## Honest limits (unchanged)

Pilot operator 0, independent reviewer 0, security audit 0,
willingness-to-pay not measured, not production-ready, shared
PostgreSQL is not proof of production HA. No feature was added; no
security control was weakened; no test was removed.

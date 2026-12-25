<!-- docs-consistency: v1
status: current
commit: 752e457
timestamp: 2026-12-25T20:26:34Z
reproduction: npm run adversarial:exceptional -- --write
result: 15/15 classes PASS, property 500/500, fuzz 112 attempts 0 crash 0 permissive; pilot 0, reviewer 0
validation: operator-run
-->

# Adversarial test report (26 Dec 2026)

Evidence classification used throughout: REAL TESTNET (Stellar testnet
ledger evidence), LOCAL INTEGRATION (real engines/stores on one host),
SIMULATION (deterministic fixtures), MOCK (labelled test doubles).
Author-run and CI results only: independent reviewer 0, external
operator pilot 0, production deployment 0. Nothing here is an audit,
customer adoption, or production-readiness claim.

Runner: `scripts/adversarial-exceptional.mjs` over production
engines (guard, authorization gate, signed approvals, receipts, key
registry, dual-Horizon, SDP adapter) — no reimplemented logic.
Every class reports PASS only when executable checks demonstrate
the prevention; exit is nonzero on any FAIL including property/fuzz.

Result: **15/15 PASS** in ~2.1 s; property 500/500 mutations
refused (seeded mulberry32, deterministic); fuzz 112 attempts,
0 crashes, 0 permissive verdicts. Per-class check counts and labels
(LOCAL INTEGRATION, one SIMULATION fixture class) are in
docs/ADVERSARIAL-TEST-REPORT.json. CI gate: ci.yml
fuzz-regression job runs this runner on every push.

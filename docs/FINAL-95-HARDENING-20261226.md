# Final 9.5 Hardening — Audit & Consolidation (26 Dec 2026)

<!-- docs-consistency: v1
status: historical
historical-reason: dated report (26 Dec 2026); counts/anchor are that stage, superseded by PG-FAILURE-IDENTITY-STRICT-20261226.md (JS 530, anchor 1f65954)
commit: 0233a8f
timestamp: 2026-12-26
reproduction: npm run judge:ready9 && npm run demo:60-7 && npm run pilot:sim && ./verify.sh
result: workflow mapped, evidence freshness gate, PG CI benchmark, honest HA/ENOSPC labels; JS 529 pass / 0 fail / 20 skipped
validation: operator-run
-->

Author-run self-validation. Pilot 0, independent reviewer 0, security
audit 0, not production-ready. 9.5 is an engineering target, not a
guaranteed judge score.

## Workflow (seven stages, one product)

VALIDATE (GateCheck preflight GO/RISKY/WILL_FAIL/UNVERIFIED) →
AUTHORIZE (signed payment intent + approval bound to exact envelope)
→ EXECUTE (unsigned handoff to operator signer; Praesidium never
signs or submits) → MONITOR (Horizon polling, not real-time) →
RECONCILE (ledger evidence vs reservation, stroop-exact) → RECOVER
(UNKNOWN held, investigated by hash, blind retry refused) → VERIFY
(signed receipt, hash-chain, standalone/Python verifier, Soroban
anchor optional).

## What this round changed

- Evidence freshness: `docs/JUDGE-READY-9-RESULTS.json` regenerated
  2026-12-26T02:41:06Z, after the crash/restart fix (d86ba52,
  02:11 UTC); pass=true from computed assertions. Docs gate now
  rejects generated evidence older than its generator script.
- PostgreSQL reliability: backup/restore/recovery logical-export
  test plus a PostgreSQL reserve benchmark (n=100, p50/p95/p99 from
  actual timings; CI run 51885783096 measured p50=0.97 ms, p95=1.15 ms, p99=1.24 ms) — CI numbers,
  separate from the in-process benchmark, not a production SLO.
- Honest labels everywhere: simulated disk-full ENOSPC is
  simulation, not physical disk validation. Production HA does not
  exist yet: promotion is manual, automated failover is not
  implemented (fencing tested in chaos, not automated in
  production), two-VM chaos is not HA. Pilot/reviewer/audit 0.

## Adversarial assertion audit

No hardcoded `pass: true` remains in the judge-ready or adversarial
scripts; every scenario PASS is computed from actual results
(crash SIGKILL records/hash-chain, restore field-by-field,
tampered/truncated restore FAIL). Python verifier 11/11 suites,
88 checks, blind 80/80 per seed.

## Complexity audit

43 JS modules, each carrying a tested invariant (FEATURE-INVENTORY
core/supporting/optional/deferred). No module removed this round:
removal candidates were re-checked and each backs a security
invariant or a judge surface; x402/MPP/Soroban anchor stay optional
adapters. Complexity is reduced at the surface (one workflow, one
demo, one canonical count/anchor), not by deleting tested code.

## Market demo, measured (simulation)

`npm run pilot:sim` 26 Dec 2026: 512 rows imported in 4.95 ms,
SAFE 495 / BLOCKED 17 in 13.38 ms, 12 duplicates prevented,
reconciliation 490 SETTLED_VERIFIED / 2 FAILED_ON_LEDGER /
3 MISSING_EVIDENCE held, total 53.14 ms. Simulation, operator-run;
pilot operator count 0, feedback none received.
`npm run demo:60-7`: PROBLEM → PROTECTION → RECOVERY →
SETTLEMENT_PROOF in 9 ms, labelled SIMULATION.

## Stellar integration

SDP deployment operator-run local 7.2.0 testnet SUCCESS ledger
6434451; x402 live testnet settle ledger 6443840; Horizon
settlement verification exact; Soroban evidence anchor optional.
Praesidium complements SDP/SDK/Horizon/wallets, never replaces
them, holds no keys, never signs or submits.

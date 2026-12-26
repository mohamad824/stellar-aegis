# Final Engineering Audit — Stellar Praesidium (26 Dec 2026)

<!-- docs-consistency: v1
status: current
commit: 769aa72
timestamp: 2026-12-26T10:10:00Z
reproduction: npm test && npm run bench:critical && node scripts/market-evidence.mjs
result: synchronized to anchor 769aa72; JS 611 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

Operator-run audit of the actual repository at HEAD `b3913f4`
(anchor `769aa72`). Not an independent audit. Pilot operators: 0.
Independent reviewers: 0. Security audits: 0.

## Findings and remediation this pass

| # | Severity | Finding | Remediation |
|---|---|---|---|
| 1 | P1 docs | No root `QUICKSTART.md` / `INTEGRATION.md`; seven primary docs incomplete, ecosystem boundary scattered | Added both; linked from README + docs/INDEX; ecosystem diagram + who-provides-what table in INTEGRATION.md |
| 2 | P1 tests | Parity vectors cover fixed cases; no property-based invariant layer over generated inputs | Added `test/property-invariants.test.mjs` (seeded, deterministic): exactly-one reservation per idempotency key (200 trials), distinct keys never block, settlement never proven under 500 field mutations, lifecycle determinism/terminal-safety |
| 3 | P2 evidence | Benchmark methodology/results not in one current place | Re-ran `npm run bench:critical` (below); local decision cost only |
| 4 | P2 market | Market evidence needed a fresh transparent read | Re-ran `scripts/market-evidence.mjs`: external pilot 0 / reviewer 0 / audit 0 / WTP NOT_MEASURED; self-produced demo time-to-first-value ~5.1s labelled operator-run simulation |

## Verified already-strong (no change, re-checked)

- Rust/JS parity: 10,000 shared deterministic vectors, 8 categories,
  same file runs in JS and Rust CI; disagreement fails CI.
- GitHub Actions: every third-party action pinned by full SHA;
  top-level `permissions:` present in all 18 workflows.
- Signing authorization A/B/C, strict-mode opt-in, PostgreSQL-shared
  scope and HA non-claim consistent under the semantic docs gate.
- Three pillars only on judge surfaces; VALIDATE internal to PROTECT.

## Benchmark (operator-run, local, 26 Dec 2026)

Environment: Node v24.22.1, AMD EPYC 9D25 x4, 8 GiB, commit `b3913f4`.
Method: `npm run bench:critical`, in-process, no network/Horizon/
PostgreSQL/signing. Not production capacity or payment latency.

| Path | p50 | p95 | p99 | Throughput |
|---|---|---|---|---|
| validate_assurance | 24.0µs | 39.7µs | 63.5µs | 41,642/s |
| duplicate_guard_reserve | 11.4µs | 25.1µs | 36.8µs | 87,885/s |
| receipt_seal_verify | 246µs | 584µs | 793µs | 4,063/s |
| reconcile_1000_intents | 789µs | 1,639µs | 1,958µs | 1,267/s |

## Remaining limitations (unchanged, honest)

- Market validation is the largest weakness: pilot 0, reviewer 0,
  audit 0, WTP not measured. CI success is not adoption evidence.
- Shared PostgreSQL across hosts is not proof of production HA;
  automated failover controller is tested in-process with a durable
  fencing authority, not with a real multi-host orchestrator.
- Semantic docs gate is rule/concept-based, not NLP or formal proof.
- `npm audit` could not run in this environment (registry policy
  403); dependency audit evidence comes from CI supply-chain workflow.
- Payment-operation verification only; path payments/create-account
  not claimed universally. MPP mapping-only.

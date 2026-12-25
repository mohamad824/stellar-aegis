# P2 — Performance benchmarking + competition UI/demo (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: c4af1a2
timestamp: 2026-12-25T04:52:00Z
reproduction: npm run bench -- --write && npm run bench:check && npm test
result: JS 336 pass / 0 fail / 18 skipped (was 333/0/18 at c4af1a2); bench:check PASS; demo flow verified in headless Chromium desktop+mobile; pilot 0, independent reviewer 0
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Operator-run. Pilot 0, independent reviewer 0, traction 0/0, not
production-ready — unchanged. Video held by Zul, BUIDL untouched.
P0/P1 code was not reworked; the only touches outside P2 surfaces
are one stale test assertion (`Median (ms)` → `p50 (ms)` in
`test/dx-rest-sdk-mcp.test.mjs`) and added dashboard assertions.

## Real gaps found (checked before building)

Benchmarking already existed (`src/benchmark.mjs`,
`demo/bench-v2.mjs`, `scripts/bench-elite.mjs`, weekly/manual
Performance workflow) — but:

1. `docs/BENCHMARKS.md` was a historical snapshot from 24 Dec
   (commit `2480274`), predating P0/P1. None of the P0/P1 critical
   paths were measured: signed certificate, authenticated
   approval/policy, persistent recovery, dual-Horizon, shared
   signing-burn registry, tenant/idempotency REST reserve, signing
   gate consume, validate verdict, evidence bundle verify.
2. No p50 naming (median only), no commit SHA / OS release in the
   recorded environment, no warmup exclusion, no `--write`/
   `--check`/`--json` on the CLI, no `npm run bench` script, and
   no regression ceilings anywhere.
3. The demo page led with cards and a simulator button; a judge
   had to assemble Validate → Execute → Recover → Verify
   themselves. No P0/P1 surface, no benchmark numbers, and
   `DEMO.md` still claimed 308 tests.

## 1. Performance benchmarking

One reproducible command regenerates the report from an actual run:

```sh
npm run bench -- --write   # full run -> docs/BENCHMARKS.md
npm run bench              # full run, print only
npm run bench:check        # quick run + loose p95 ceilings, exit 1 on breach
node bin/aegis.mjs benchmark [--quick] [--json] [--write] [--out <path>] [--check]
```

16 scenarios: the 7 pre-existing (reserve race same/distinct keys,
reconcile 1k/5k, receipt seal/verify, recovery plan, batch
analysis) plus 9 critical-path scenarios — `validate_assurance_1000`,
`signed_certificate_issue_verify_200`,
`approval_policy_issue_verify_200`,
`signing_gate_reserve_verify_consume_50`,
`shared_burn_registry_file_100` (lock + fsync per burn),
`persistent_recovery_track_reconcile_50` (fsync per mutation),
`dual_horizon_corroborate_100` (injected fake fetch),
`rest_reserve_tenant_idempotent_100` (handler in-process),
`evidence_bundle_verify_100x10`. Each reports p50/p95/p99 +
throughput (records/s from p50), one warmup iteration excluded,
and a correctness check column (race winners / verified count) so
a fast wrong answer is visible. Environment recorded: Node, CPU,
platform/arch, OS release, memory, commit SHA (HEAD at run time,
`unknown` if git is absent — never invented), timestamp.
`docs/BENCHMARKS.md` now carries the Documentation Consistency
Gate header (`status: historical`, reproduction command,
`validation: operator-run`).

Measured run (2026-12-25T04:45:17Z, Node v24.22.1, linux/x64 OS
release 7.0.0-58-generic, AMD EPYC 9D25 126-Core Processor 4 cores
visible, 7.8 GiB, commit `c4af1a2`) — full table in
`docs/BENCHMARKS.md`; headline rows:

| Scenario | Records | p50 (ms) | p95 (ms) | p99 (ms) | Throughput (/s) | Check |
|---|---:|---:|---:|---:|---:|---|
| concurrent_reserve_same_key | 100 | 1.094 | 1.706 | 1.852 | 91,406 | 1 winner |
| validate_assurance_1000 | 1000 | 22.644 | 29.392 | 41.559 | 44,163 | 1000 verified |
| signing_gate_reserve_verify_consume_50 | 50 | 14.964 | 21.742 | 40.657 | 3,341 | 50 verified |
| signed_certificate_issue_verify_200 | 200 | 64.733 | 80.236 | 81.856 | 3,090 | 200 verified |
| approval_policy_issue_verify_200 | 200 | 117.419 | 135.556 | 138.522 | 1,703 | 200 verified |
| shared_burn_registry_file_100 | 100 | 12.003 | 15.343 | 16.988 | 8,331 | 100 verified |
| persistent_recovery_track_reconcile_50 | 50 | 18.421 | 33.331 | 34.147 | 2,714 | 50 verified |
| dual_horizon_corroborate_100 | 100 | 3.152 | 4.619 | 4.689 | 31,723 | 100 verified |
| rest_reserve_tenant_idempotent_100 | 100 | 5.076 | 10.068 | 13.318 | 19,701 | 100 verified |
| evidence_bundle_verify_100x10 | 1000 | 161.478 | 177.614 | 193.83 | 6,193 | 1000 verified |

Honest scope, stated in the generated doc: operator-run, single
process, synthetic deterministic fixtures, in-memory guard except
file-backed scenarios labelled as such, no real
network/Horizon/PostgreSQL (dual-Horizon fake fetch; REST
handler-only, HTTP transport excluded). Not production capacity,
not an SLO, not multi-host behaviour. The operator keypair used
for Ed25519 scenarios is generated in-process per run and
discarded; no key material is written or logged.

CI safety: `bench:check` ceilings (`BENCH_P95_CEILINGS_MS`) sit
roughly an order of magnitude above observed p95 — gross
algorithmic regressions trip, shared-runner variance does not. It
was added to the existing Performance workflow, which is
manual/weekly only; main CI never runs it, so pushes cannot go
red from benchmark variance. Correctness checks (exactly 1 race
winner, verified == records) fail the check regardless of speed.

## 2. Competition UI/demo

`index.html` rebuilt around the judge's first 60 seconds, same
production modules, no external assets (fast load), no hardcoded
outcomes:

- Hero with shield mark, tagline, and honest chips (version,
  336 pass / 0 fail / 18 skipped, judge path 4/4, pilot 0 /
  reviewer 0 / traction 0/0, repo link).
- **60-second flow**: one button runs Validate (GO computed live)
  → Execute (same payout again → `WILL_FAIL (DUPLICATE_SEEN)`)
  → Recover (UNKNOWN → DRAFT reissue refused by the state
  machine, UNKNOWN → RECOVERY allowed) → Verify (hash chain
  verifies; one forged character fails). Stages light up in
  sequence with per-stage measured compute time; simulation
  fixtures labelled; terminal equivalent (`npm run judge:path`)
  stated beside it.
- P0/P1 cards (signed certificates, approvals/policy, persistent
  recovery, dual Horizon, shared burn registry, tenants +
  idempotency), labelled operator-run.
- Measured benchmark table (throughputs from the run above) with
  environment, scope limits, and link to `docs/BENCHMARKS.md`.
- Existing surfaces kept and restyled: 12-scenario simulator,
  real testnet evidence (10 scenarios), verification portal,
  live Horizon check; honest-limits panel and footer links
  (repo, judge briefing, portal, evidence, benchmarks).
- Mobile: flow stacks vertically, tables scroll horizontally,
  buttons full-width; `prefers-reduced-motion` honoured;
  focus-visible outlines kept.

Verified visually in headless Chromium (desktop 1280px, mobile
390px) including an auto-clicked flow run: all four stages
completed with live verdicts (GO → duplicate WILL_FAIL → reissue
refused → chain ok=true, forged ok=false). Numbers synced:
README, CLAIMS, TEST-RESULTS, JUDGE-BRIEFING, DEMO (was stale at
308), index.html all read 336 pass / 0 fail / 18 skipped.
`docs/BUIDL-DRAFT.md` deliberately untouched per instruction — it
still says 308 and needs Zul's own update before any submission.

## Tests

- Before: 333 pass / 0 fail / 18 skipped at `c4af1a2`.
- After: **336 pass / 0 fail / 18 skipped** (+3 in
  `test/benchmark-p2.test.mjs`: summarize percentiles,
  ceiling/correctness check behaviour, quick-run P0/P1 coverage +
  gated markdown). Dashboard assertions extended in-place.
- `npm run bench:check`: PASS (~3.4 s quick run).
- `npm run judge:path` and docs-consistency gate re-run before
  commit (results in the commit/CI record).

## Residual limits

Benchmarks describe this JS layer on one shared VM with synthetic
fixtures; real Horizon latency, HTTP transport, PostgreSQL, and
multi-host behaviour are explicitly excluded and unmeasured here.
Demo flow evidence is a labelled simulation; real proof remains
the testnet evidence file + portal. Pilot/reviewer/traction
remain 0; nothing here is production capacity or an SLO.

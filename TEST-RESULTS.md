# Test results — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: c9d24b0
timestamp: 2026-12-25T20:40:00Z
reproduction: git clone https://github.com/mohamad824/stellar-praesidium && npm ci && npm run judge:path && npm run judge && npm test && cargo test --manifest-path rust/Cargo.toml
result: synchronized to anchor c9d24b0 (operator key rotation/revocation registry, append-only hash-chained, pinned registry admin, proof of possession; operator-run ceremony drill 19/19 + multi-host strengthening verdict 16/16 + live dual-Horizon); JS 584 pass / 0 fail / 31 skipped; Rust 62 pass / 0 fail; judge:path 4/4 PASS; judge 8 PASS / 1 UNVERIFIED / 0 FAIL; pilot 0, independent reviewer 0
validation: operator-run
-->

**Canonical current count (26 Dec 2026, anchor `c9d24b0`, re-run
`npm test`): JS 584 pass / 0 fail / 31 skipped; Rust 62 pass / 0 fail.**
Every other count in this file is a dated historical checkpoint,
labelled as such in its section heading — not the current result.

Operator-run results, **not independent validation**: no independent
reviewer, no security audit, customer pilot 0 (25 Dec 2026).
Machine-readable companion:
[docs/INDEPENDENT-VALIDATION.json](docs/INDEPENDENT-VALIDATION.json).
Reviewer package: [docs/INDEPENDENT-VALIDATION.md](docs/INDEPENDENT-VALIDATION.md).
One-command reproduction: `npm run validate` (expected judge:path
4/4 PASS, JS suite: 584 pass / 0 fail / 31 skipped, Rust 62 pass /
0 fail, exit 0, `validation-report.json` written; see
[docs/REVIEWER-RESULT-TEMPLATE.md](docs/REVIEWER-RESULT-TEMPLATE.md)
and its publication checklist).

## Final consistency & release hardening — 26 Dec 2026 (current)

Operator-run re-verification at baseline `21bc9d7` / anchor
`c9d24b0`: `npm test` JS 584 pass / 0 fail / 31 skipped (skipped =
PostgreSQL/environment-gated, executed in CI, never counted as
passed), Rust 62 pass / 0 fail, judge:path 4/4 PASS. PostgreSQL
regression: CI run 51907077531 all jobs success (required EXECUTED
markers) + Database Integrity dispatch run 51912239612 success
(receipt race/storm/barrier-32/identity conflicts/crash-mid-register/
fencing authority/multi-process markers present). Signing
authorization A/B/C, strict-mode opt-in default, and failover
wording synchronized across the sync set; `npm run validate`
verifier step fixed to pin the sample head externally (unanchored
run is UNANCHORED by design). Report:
docs/FINAL-CONSISTENCY-RELEASE-20261226.md. Pilot 0, independent
reviewer 0, not production-ready; video held, BUIDL not submitted.

## Production failure expansion + final judge demo — 26 Dec 2026 (current)

Operator-run (docs/PRODUCTION-FAILURE-AND-JUDGE-DEMO-20261226.md):
one-host multihost chaos **48/48 PASS** locally and in CI run
51877068480 (S9 gray blackhole fail-closed, S10 thundering herd
exactly 1/20 winner, S11 same-node SIGKILL crash recovery
lost=0/14 dup=0/14; first CI dispatch 51876363581 FAILED 47/48 on
S8 async failback, root-caused and fixed — synchronous standby
names re-set on the promoted primary, `sync=sync`); physical
two-runner-VM chaos dispatch run **51876357366 PASS** (chassis/AZ
anti-affinity not guaranteed). Judge demo `npm run demo:60-7 --
--testnet`: one flow PROBLEM → PROTECTION → RECOVERY →
SETTLEMENT_PROOF, 7 SIMULATION steps (wrong-amount ledger
evidence rejected in step 5) + TESTNET anchor read-back VERIFIED
(ledger 6427279, proves commitment only, not demo settlement),
~1.1 s. Pilot 0, independent reviewer 0, not production-ready;
manual promotion only at that stage (automated failover controller + PostgreSQL fencing authority landed later the same day; still no production HA).

## Eliminate Top5 gaps at `a538a07` — 26 Dec 2026 (current)
Evidence provenance manifest (23 artifacts, sha256/commit/timestamp/
environment/classification, INDEPENDENT label forbidden, stale hashes
fail the docs gate + CI), per-request CPU/PostgreSQL/network
benchmarks with raw samples and repeated runs (PostgreSQL section
SKIPPED_NO_POSTGRES locally, MEASURED in CI; network MEASURED
read-only Horizon testnet; mapping-only baseline is a simulation,
not SDP), multi-host security boundary + distributed failure tests
(exactly-one-winner across instances/processes, replay after
restart, fencing failover), Stellar end-to-end report compiled only
from committed testnet evidence, buyer-problem mapping + pilot
evaluation plan + market-fit ROI over labelled assumptions, judge
30-second clarity, final readiness gate with clean-room mode.
Operator-run; pilot 0, independent reviewer 0, not production-ready.

## Historical: final competition hardening at `5529e69` — 25 Dec 2026 (superseded; counts below are that stage's)
## Historical: market-fit final refinement at `0224292` — 25 Dec 2026 (superseded; counts below are that stage's)
Headline at that stage (superseded; canonical was 489 at a later stage and is stated in the header above for the current anchor), operator-run, pilot 0, independent reviewer 0:
JS suite at final-competition-hardening stage: 391 pass / 0 fail / 18 skipped, Rust 62 pass / 0 fail
(re-run during this docs sync: `npm test` 512 tests, 512 pass / 0
fail / 18 skipped; `cargo test --manifest-path rust/Cargo.toml`
62 pass / 0 fail). Anchor `5529e69` ("Final competition hardening:
durable signing authorization registry, pilot feedback/timing,
MPP/x402 audit+E2E (JS 397)"), over `666511d` (JS 365,
historical): (1) durable signing authorization registry —
unsigned authorization is in-process only; a signed authorization
(pinned authorizer key, nonce + expiry) registered in
`FileSigningAuthorizationRegistry` may be consumed exactly once
cross-process on one host/shared filesystem, not multi-host; a
serialized token alone never authorizes signing; replay, expiry,
revocation and registry corruption fail closed
(`test/signing-authorization-durable.test.mjs`). (2) Pilot kit
structured feedback + operator-reported integration-time
measurement — pilot 0, no feedback or timing data exists yet
(docs/PILOT-KIT.md). (3) MPP/x402 audit + fixture E2E — both
adapters mapping-only, no wire protocol, facilitator client, or
peer interop; fixture E2E is simulation-only
(docs/MPP-X402-AUDIT-20261225.md). Unchanged evidence: Rust↔JS
parity 10,000 vectors, PostgreSQL races 8/32/100/200 clients in
CI, dual-Horizon and two-VM limits in the historical sections
below. Video held by Zul; BUIDL not submitted.

## Live dual-Horizon + judge testnet E2E — 25 Dec 2026 (historical, superseded by the 5529e69 section above; counts below are that stage's)

Operator-run; pilot 0, independent reviewer 0. JS suite: 365 pass /
0 fail / 18 skipped (+3 evidence-guard tests in
`test/dual-horizon-live.test.mjs`; +6 from key-ceremony/multi-host
at `6283e03`). Item 5: `node scripts/dual-horizon-live.mjs` PASS
7/7 against real independent endpoints read-only — testnet SDF +
Tatum and mainnet SDF + LOBSTR + Tatum agree exactly; disagreement
(misconfigured-network) and unavailable (wrong-port) fault
injections fail closed UNKNOWN/UNVERIFIED, settling nothing
(docs/DUAL-HORIZON-LIVE-20261225.md). Item 6:
`node scripts/judge-testnet-e2e.mjs` PASS 20/20 — one testnet path
success (ledger 6431135) -> duplicate rejected (exactly one
payment) -> UNKNOWN investigated by hash (6431138, zero reissues)
-> missing-trustline recovery settles once (corrected 6431143);
every stage settled only on dual-source proof, and
`node scripts/verify-judge-e2e.mjs` refetched all 7 recorded
hashes from both testnet sources PASS
(docs/JUDGE-TESTNET-E2E-20261225.md). Video held; BUIDL untouched.

## Operator key rotation/revocation + reviewer package — 25 Dec 2026 (historical, superseded by the 5529e69 section above; counts below are that stage's)

JS suite: 397 pass / 0 fail / 18 skipped (was 336/0/18 at
`3ebeb92`; +8 regression tests in
`test/operator-key-rotation.test.mjs`, all passing). New
`src/operator-key-registry.mjs`: append-only hash-chained registry
signed by a pinned admin key covering Signed Proof Certificate
issuers and Evidence Registry authorizers — register/rotate require
proof of possession, rotation preserves pre-rotation documents and
refuses post-rotation use of the old key, revocation refuses the
compromise window (fully retroactive when unknown), tampered or
unpinned registries fail closed; file-backed variant with the
shared cross-process lock. Reviewer package refreshed:
INDEPENDENT-VALIDATION.md (key-registry section, publication
checklist), REVIEWER-RESULT-TEMPLATE.md (current counts +
publication checklist), `npm run validate` now starts with
`judge:path` and states current expected counts. README honest-
limits burn-registry line corrected (shared burn registry exists;
authorization remains in-process). Verified this run, operator-run:
`npm test` 344/0/18 exit 0, `npm run judge:path` 4/4 PASS,
`npm run demo` exit 0, `npm run docs:check` 0 failed. Physical
two-VM chaos strengthened run 51739053477 (verdict 16/16,
standby 63/63, duplicate=0, lostAcked=0/18, lostSyncAcked=0/10,
3 partition cycles, fencing epoch 1→2; over run 51722520659
13/13) with its stated anti-affinity limit; one-host failover-back
38/38 (docs/MULTIHOST-STRENGTHENING-20261225.md). Pilot 0,
independent reviewer 0; operator-run ceremony drill with ephemeral keys run 25 Dec 2026 (19/19, testnet-anchored, docs/KEY-ROTATION-CEREMONY-20261225.md), not a production ceremony.

Semantic documentation gate (25 Dec 2026, same anchor `4fbcdfa`,
JS 344 unchanged): `SEMANTIC_CLAIMS` in
`scripts/docs-consistency.mjs` now checks the meaning of key
claims across the living sync set + JSON (key registry, burn
scope, in-process signing authorization, dual-Horizon limits,
two-VM/anti-affinity limits, pilot/reviewer/audit/production
status, reviewer package), not only headers/counts. It caught
real contradictions the header gate missed — SECURITY.md and
docs/INDEPENDENT-VALIDATION.json still denied that the shipped
key registry existed (JSON also
`product.currentCommit f051500`), JUDGE-BRIEFING still called
multi-host behaviour "simulated on one VM", README presented
one-server simulation as the whole PostgreSQL evidence — failed
`checked=76 passed=18 exempt=49 failed=9` before the docs fix and
passes `checked=76 passed=27 exempt=49 failed=0` after it, with
injected-contradiction fixture tests in
`test/docs-consistency.test.mjs` (8/8, suite count unchanged) and
CI enforcement in the docs-consistency workflow. Reviewer package
refreshed to one command + expected output + template/publication
checklist (docs/REVIEWER-RESULT-TEMPLATE.md); independent
reviewer remains 0. Operator-run; pilot 0, independent
reviewer 0.

## Historical: Synchronization + clean-clone validation at `2c23fd5` — 25 Dec 2026 (superseded; counts below are that stage's)

JS suite: 336 pass / 0 fail / 18 skipped. This entry synchronizes
this report to commit `2c23fd5` ("P0: sync independent-validation
package to f051500 (JS 336, P0/P1/P2, two-VM chaos, signing
boundary)"); the docs-consistency header above previously cited the
stale `c4af1a2`. The P0/P1/P2 entries below remain the per-stage
records (318 → 333 → 336).

Clean-clone validation, operator-run 25 Dec 2026 12:11–12:13 WIB:
fresh `git clone https://github.com/mohamad824/stellar-praesidium.git`
into an empty `/tmp` directory (HEAD verified
`2c23fd53ab835e8f1bee0316be7f024ba2442132`, no pre-existing
`node_modules` or build cache), Node v24.22.1, npm 10.9.4,
cargo/rustc 1.100.1 (`~/.cargo/bin`). Exact results:

| Step | Command | Exit | Result |
|---|---|---|---|
| Clone | `git clone https://github.com/mohamad824/stellar-praesidium.git` | 0 | HEAD `2c23fd5` |
| Install | `npm ci` | 0 | 58 packages added, lockfile-exact |
| Judge path | `npm run judge:path` | 0 | 4/4 PASS (local simulation, offline, nothing signed/submitted/settled) |
| Judge 60s | `npm run judge` | 0 | 8 PASS / 1 UNVERIFIED / 0 FAIL (scenario 9 anchor read-only, UNVERIFIED offline — not a pass) |
| JS suite | `npm test` | 0 | 354 tests: 336 pass / 0 fail / 18 skipped / 0 cancelled / 0 todo (18 PostgreSQL suites skip without a server; they run in CI) |
| Rust kernel | `cargo test --manifest-path rust/Cargo.toml` | 0 | 62 pass / 0 fail / 0 ignored |

Operator-run clean clone, still **not independent validation**:
pilot 0, no independent reviewer, not production-ready. A reviewer
repeating the commands above on the same commit and publishing the
result — pass or fail — is the independent validation this project
does not yet have.

## Historical: P2 performance benchmarking + competition demo — 25 Dec 2026 (superseded; counts below are that stage's)

JS suite: 336 pass / 0 fail / 18 skipped (was 333/0/18 at `c4af1a2`;
+3 benchmark tests in `test/benchmark-p2.test.mjs`, all passing).
Critical-path benchmark one command (`npm run bench -- --write` →
docs/BENCHMARKS.md, p50/p95/p99 + throughput, environment recorded,
operator-run synthetic fixtures; loose-ceiling `bench:check` in the
manual/weekly Performance workflow only) and a 60-second
Validate → Execute → Recover → Verify live-engine flow at the top of
the demo page. Full report:
[docs/P2-BENCHMARK-DEMO-20261225.md](docs/P2-BENCHMARK-DEMO-20261225.md).
Operator-run; pilot 0, independent reviewer 0.

## Historical: P1 dual Horizon / shared burn / tenants / idempotency — 25 Dec 2026 (superseded; counts below are that stage's)

JS suite at that checkpoint: 333 pass / 0 fail / 18 skipped (was 318/0/18 at `298c04a`;
+15 P1 regression tests in
`test/p1-dual-shared-tenant-idempotency.test.mjs`, all passing).
Dual-Horizon corroboration (disagreement = UNKNOWN/UNVERIFIED),
cross-process shared signing-burn registry, REST tenant isolation
with per-tenant 429, and Idempotency-Key enforcement on
`POST /v1/reserve`. Full report:
[docs/P1-DUAL-SHARED-TENANT-IDEMPOTENCY-20261225.md](docs/P1-DUAL-SHARED-TENANT-IDEMPOTENCY-20261225.md).
Operator-run; pilot 0, independent reviewer 0.

## Historical: P0 authenticated surfaces — 25 Dec 2026 (superseded; counts below are that stage's)

JS suite at that checkpoint: 318 pass / 0 fail / 18 skipped (was 308/0/18; +10 P0
regression tests in `test/p0-authenticated.test.mjs`, all passing).
Signed Proof Certificate (Ed25519, unsigned issuance refused),
Authenticated Approval & Policy (signed, bound, expiring,
replay-checked across restarts; signed policies fail closed), and
Persistent Recovery Autopilot (atomic hash-chained state file,
UNKNOWN resumes without reissue, tamper fails closed). Full report:
[docs/P0-AUTHENTICATED-20261225.md](docs/P0-AUTHENTICATED-20261225.md).
Operator-run; pilot 0, independent reviewer 0.

## Historical: Ultimate testing — 25 Dec 2026 (superseded; counts below are that stage's)

JS suite at that checkpoint: 308 pass / 0 fail / 18 skipped
(PostgreSQL suites run in CI
against a real server). Pilot 0, no independent reviewer, not
production-ready.

- **Differential parity 10,000**: generator expanded 625 → 1,250 per
  category x 8 (same seed 0x2545F491), CI floor raised 5,000 →
  10,000 in both parity steps. JS 11/11 and Rust 9/9, marker
  `PARITY VECTORS EXECUTED: 10000 cases` both sides. Note: the
  generator is sequential, so doubling the first category shifts
  later draws — the 10,000 are deterministic but the old 5,000 are
  not a subset.
- **Bounded fuzz, JS** (`test/fuzz-bounded.test.mjs`, seeds
  xdr:714261 receipt:781335 api:2705 misc:12648430): 20,200
  executions (XDR 1,200x3 parsers + 300 diagnosis, receipt 3,400,
  API 2,400, misc parsers 10,500), marker duration 793ms standalone
  / 2,001ms inside the full suite. Invariants: no uncontrolled
  throw, no REST 500, malformed input never verifies/settles.
- **Bounded fuzz, Rust** (`rust/tests/fuzz_bounded.rs`, seed
  714261): 15,100 executions (evidence JSON mutations 4,000,
  amount/payout 8,000, receipt fields 3,000, marker slice 100).
- **Coverage-guided fuzz** (cargo-fuzz 0.13.2, nightly
  1.103.0-nightly, `rust/fuzz`): 486,387 runs in 31s,
  seed 714261, no crash. CI job `rust-fuzz-nightly` runs 60s.
- **Defects found by fuzz and fixed with regression tests**:
  type-confused receipts verified via String() coercion and
  `verifyReceipt` threw on non-iterable `recoveryActions`;
  REST answered 500 for null/malformed bodies on
  validate/reserve/gate/recover/reconcile/receipt/settlement;
  `validatePaymentInput(null)`, `verifySettlement` null op,
  `verifyChain([null])`, `importAndVerifyChain('null')`,
  `verifyEvidence` null chain/bundle entries threw;
  empty chain evidence reported VERIFIED (now INCOMPLETE).
- **Rust gates**: cargo test 62 passed / 0 failed / 0 ignored;
  nextest 0.9.154: 62 run, 62 passed, 0 skipped; fmt check clean;
  clippy --all-targets -D warnings clean; llvm-cov 0.9.4 lines
  81.59% / regions 79.11% / functions 87.45%; cargo-deny 0.22.3
  advisories/bans/licenses/sources ok; cargo-audit 0.23.0 kernel
  lockfile 85 deps 0 vulnerabilities. Contracts lockfile at that
  checkpoint: 215 deps, 2 vulnerabilities transitive via
  soroban-sdk 26 (RUSTSEC-2026-0387 crypto-bigint,
  RUSTSEC-2026-0620 curve25519-dalek) + 11 warnings. Update
  25 Dec 2026: soroban-sdk bumped to 30.1.0 (Dependabot PR #5,
  contract tests 8/8, redeployed testnet
  `CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB`,
  anchor ledger 6427279); heapless warnings gone, lockfile now
  227 deps with the same 2 host/test-only vulnerabilities + 2
  unmaintained warnings — both crates are cfg(not(wasm))
  soroban-env-host dependencies and never enter the deployed
  wasm (`cargo deny` on the wasm32v1-none graph: advisories ok,
  gated in CI). No patched release exists inside soroban-sdk
  30.1.0; see docs/TOOLS.md.
- **Mutation**: JS 22/23 killed (95.7%) on first run; survivor
  `fencing-restore-resurrection-allowed` was masked by the
  holder-swap guard — same-holder unfence regression added, then
  1/1 killed on re-run. cargo-mutants 27.1.0 bounded verdict
  slice: 7 caught, 1 unviable, 0 missed (full kernel lists 1,229
  mutants; per-module slices are the feasible bound).

## Historical: Distributed 2.0 / Sentinel outcomes / Proof stages — 25 Dec 2026 (superseded; counts below are that stage's)

At that checkpoint: 251 pass / 0 fail / 16 skipped. Pilot 0, no
independent reviewer, not production-ready.

- **Distributed 2.0 sweep** (`node demo/distributed2-outcomes.mjs`):
  180 runs (5 seeds × 3/5/7 nodes × 20/50 payouts × 6 scenarios),
  RECOVERED 150 / HELD_SAFE 30 / VIOLATION 0, duplicate settlements 0
  (2,157 attempts prevented), lost 0/6,300, consistency violations 0,
  reconciliation 500/500, dangerous false reissues 0. Single-host
  simulation, logical clock — not multi-host proof.
  docs/DISTRIBUTED2-SENTINEL-OUTCOMES.md.
- **Sentinel outcomes**: 180 labelled cases, false ALLOW 0, attack
  HOLD 90/90, unassessable held 40/40, benign ALLOW 50/50 (false
  HOLD 0; payroll burst ALLOWs via dispersed-payroll shape
  exemption, concentrated/dispersed-large/new-recipient/sustained
  shapes still HOLD per test/sentinel2.test.mjs). Synthetic corpus,
  not field precision/recall.
- **Proof stages**: 8-stage staged verifier; unanchored =
  internally-consistent-only; sync signatures UNKNOWN, async Ed25519
  verified (real keypair test, forged signature INVALID).
- **Negative auth**: invalid apiKey throws at construction; 401
  before body parse on the wire; byte-accurate body cap.
- **Fail-closed fixes with regression tests**: fencing equal-token
  restore resurrection, duplicate-voter quorum/ack inflation,
  ambiguous ledger success flag, ahead-of-committed replica,
  future primary heartbeat, regular-payroll false HOLD.
- **Benchmarks**: `node demo/bench-v2.mjs --write` re-run actual
  (12 workloads incl. sentinel2_batch_100, sentinel_outcomes_180,
  proof_staged_package_1024, distributed2_sweep_12) —
  docs/BENCHMARKS-V2.md.
- **Claim consistency**: headline counts and honest limits gated
  across README/CLAIMS/TEST-RESULTS/competitive doc by test.

## Historical: Elite engineering — 25 Dec 2026 (superseded; counts below are that stage's)

Sentinel + Proof Network (Merkle) + Recovery Intelligence + fault injection: JS **196 pass / 0 fail / 16 skipped** (PostgreSQL in CI), new suites 52/52. Fault suite (seed aegis-1): duplicate settlements 0, lost 0, consistency violations 0, stale-replica NO_SAFE_STANDBY. Simulation labelled, not multi-host production proof.

## Historical: CI run 51674362880 fix — 25 Dec 2026 (superseded; counts below are that stage's)

Root cause: commit `aa595fe` grew parity vectors 1,200 → 2,000 but
`.github/workflows/ci.yml` still grepped the stale marker
`PARITY VECTORS EXECUTED: 1200 cases`; all 8 Rust parity tests passed
(marker printed `2000 cases`), the grep exited 1. Reproduced locally
with the exact CI step. Fix: CI derives the expected count from
`test-vectors/parity-vectors.json` (floor 5,000), requires the JS and
Rust EXECUTED markers plus non-zero pass / zero skipped-ignored
summaries. Edge regression added both languages (malformed, missing,
boundary, overflow, duplicate, UNKNOWN); it exposed an amount-overflow
parity gap — JS `payoutWellFormed` now caps stroops at the Stellar
int64 ceiling, matching Rust `Payout::is_well_formed`.
Reproduce: `node --test test/parity-vectors.test.mjs` and
`cargo test --manifest-path rust/Cargo.toml --test parity_vectors -- --nocapture`.

## ELITE transformation — 25 Dec 2026 (supersedes final below)

| Suite | Result |
|---|---|
| JS | **142 pass / 0 fail / 16 skipped** (PostgreSQL in CI) |
| Rust kernel | **57 pass / 0 fail**, parity marker `PARITY VECTORS EXECUTED: 2000 cases` |
| Soroban anchor contract | **8 pass / 0 fail**; deployed testnet `CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB`, anchor tx `721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44` (docs/SOROBAN-ANCHOR.md) |
| TypeScript | `npm run typecheck` exit 0 (types/aegis.d.ts, 149+15 exports declared) |
| Python verifier tooling | 7/7 (`tools/test_verify_evidence.py`) |
| Elite demo | `node demo/elite-demo.mjs` exit 0, labelled simulation |

Go deliberately not added; Python is verification tooling only
(docs/GO-PYTHON-EVALUATION.md). Pilot 0, no independent reviewer.

---
## FINAL result (historical, superseded by ELITE above) — commit `f6191f9` (merge PR #4 to main, 25 Dec 2026)

These are the current, authoritative numbers. Every older number in
this file is a historical stage result (timeline below), not the
final state.

| Suite | Command | Final result |
|---|---|---|
| JS | `npm test` | **123 pass / 0 fail / 16 skipped** (16 PostgreSQL tests skip without `AEGIS_PG_URL`; they run in CI) |
| Rust kernel | `cargo test --manifest-path rust/Cargo.toml` | **57 pass / 0 fail** |
| PostgreSQL (CI, real server) | `rust-postgres` job | JS 16/16 + Rust 15/15, EXECUTED markers required |
| CI on main | run 51658706873 | success (CodeQL + Pages also success) |

Verified 25 Dec 2026 by re-running `npm ci && npm test` (123/0/16)
and `cargo test` (57/0) on `f6191f9` locally, plus the green CI run
above. Operator-run — still not independent validation.

### How the numbers grew (historical stages, oldest first)

| Stage | Commit / branch | JS | Rust | Note |
|---|---|---|---|---|
| Clean-clone + CodeQL fix | `fec9863` | 67 pass | 43 pass | "Latest run" section below |
| TOP5 upgrade | main, 24 Dec | 88/88 | 48/48 | Monitor, simulator, portal added |
| Top-5 final hardening Fase 1–5 | branch `top5-final-hardening` | 96 pass / 16 skipped | 48/48 | Settlement/binding/PostgreSQL/recovery |
| Fase 6–11 = final | merged as `f6191f9` | **123 pass / 16 skipped** | **57/57** | Parity, verifier, testnet-10, dashboard |

---
## Historical: clean-clone run at `fec9863` (JS 67 / Rust 43 — superseded by final above)

- Date: 24 Dec 2026, 19:50 WIB (2026-12-24T12:50Z)
- Commit validated: `fec9863` (CodeQL `js/stack-trace-exposure`
  fix on top of Task C `39e09f4`; Task C started at `feea156`,
  base before it `345bd66`)
- Method: fresh `git clone https://github.com/mohamad824/stellar-praesidium`
  into an empty directory, then `npm ci` (42 packages, lockfile-exact),
  `npm test`, `cargo test --manifest-path rust/Cargo.toml` — no
  pre-existing `node_modules` or build cache carried over.
- Environment: local VM, Node v24.22.1, npm 10.9.4, cargo 1.100.1
  (`~/.cargo/bin`), offline fixtures — no live Horizon, no keys,
  nothing signed or submitted. Operator-run clean clone, still
  **not independent validation**.

| Suite | Command | Result |
|---|---|---|
| JS (all) | `npm test` | **67 pass / 0 fail / 0 skipped** (66 at Task C; +1 REST stack-trace-exposure regression) |
| JS signing + recovery states | `node --test test/signing-and-recovery-states.test.mjs` | **21 pass / 0 fail** |
| Rust kernel | `cargo test --manifest-path rust/Cargo.toml` | **43 pass / 0 fail** (evidence_verifier 10, final_hardening 7, kernel 20, p0_regression 2, signing_recovery_states 4) |
| Rust format | `cargo fmt --manifest-path rust/Cargo.toml -- --check` | clean |
| Rust lint | `cargo clippy --manifest-path rust/Cargo.toml --all-targets -- -D warnings` | clean |
| Demo (simulated) | `node bin/aegis.mjs demo` | runs; labelled SIMULATED, nothing signed/submitted/settled |
| PostgreSQL integration | `AEGIS_PG_URL=postgres://... cargo test --manifest-path rust/Cargo.toml --features postgres` | **not run in this local verification** (no PostgreSQL server in this environment). 13 tests in `rust/tests/postgres_store.rs`, run in CI against a real server. Do not read this table as a local PG pass. |

## Historical: What the Task C tests prove (superseded; counts below are that stage's)

Signing (`test/signing-and-recovery-states.test.mjs`):

- Control: untampered reserved plan passes, authorizes one signing.
- Tamper after validation rejected: destination, amount (up/down by
  1 stroop), asset, memo changed/dropped.
- Smuggled operations rejected: second payment, `accountMerge`,
  `setOptions` signer, `manageData`.
- Account binding: envelope source ≠ signer, payout sender ≠ signer,
  missing signer.
- Sequence binding: envelope sequence ≠ `sequenceUsed+1`, stale
  account sequence, missing sequence metadata (UNVERIFIED).
- Network binding: testnet plan fails mainnet-pinned gate and vice
  versa; relabeling the plan passphrase does not help.
- Fee binding: inflated fee rejected; explicit operator cap passes.
- Already-signed and fee-bump envelopes refused as fresh handoffs;
  malformed XDR fails closed.
- Reservation binding: none / forged / duplicated / other-plan /
  settled reservation ID, no guard — all DO NOT SIGN.
- No bypass: forged `{ok:true}`, JSON-serialized verdict, tampered
  envelope at the wallet, missing authorization — wallet never called.
- Duplicate signing: same envelope refused under a re-issued
  authorization; concurrent attempts yield exactly one signing;
  wallet failure burns the envelope fail-closed.
- Wallet network pin mismatch refused; empty/XDR-less plans never
  pass vacuously; duplicate envelope/sequence inside a plan refused;
  recovery-plan trustline + reissue envelopes bind, tampered
  trustline asset refused.

Recovery states (JS + Rust mirror `rust/tests/signing_recovery_states.rs`, 4 tests):

- Six states explicit: NOT_SUBMITTED / SUBMITTED / PENDING /
  CONFIRMED / FAILED / UNKNOWN.
- Uncertain never CONFIRMED: lookup error, not-found without
  maxTime, unknown-if-submitted, hash mismatch, successful tx with
  wrong-amount / missing / ambiguous / wrong-memo operation evidence,
  record without `successful` flag — all UNKNOWN, never retryable.
  Ambiguous identical operations confirm only with a bound index.
- Tracker: legal path to CONFIRMED, duplicate submission refused,
  terminal states sticky, UNKNOWN holds until ledger proof or proven
  expiry, no path back to NOT_SUBMITTED, bare observation cannot
  confirm/fail.
- Detector legacy statuses map onto explicit states.

Bugs found by these tests and fixed in the same change: duplicate
supplied reservation IDs passed the gate; a plan without `steps`
crashed the gate instead of failing closed; `buildUnsigned` used
`100 * ops` as the SDK *base* fee (quadratic overpay on multi-op
plans) — now base fee 100/op.

## Historical: Pre-existing suites (unchanged claims, re-run above) (superseded; counts below are that stage's)

Property tests (deterministic seeds), XDR fuzz corpus (500 mutations),
adversarial gate/recovery/settlement/receipt tests, fault injection,
replay/idempotency, 100-payment recovery simulation, receipt
cross-language digest vector, REST/MCP/SDK surface tests — all inside
the 67 JS / 43 Rust counts above. PostgreSQL races/settlement/
partition simulation: CI-only in this verification (see table).

## Reproduce

```
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium
npm ci && npm test
cargo test --manifest-path rust/Cargo.toml
cargo fmt --manifest-path rust/Cargo.toml -- --check
cargo clippy --manifest-path rust/Cargo.toml --all-targets -- -D warnings
node bin/aegis.mjs demo   # simulated; no network/keys/signing
```

Publish your result — pass or fail — with the exact commit and
outputs. That publication is the independent validation this project
does not yet have.

## Historical: TOP5 upgrade results (24 Dec 2026, operator-run) (superseded; counts below are that stage's)
- JS 88/88 (`npm test`), Rust 48/48 (`cargo test`), fmt/clippy
  (-D warnings, postgres feature) clean, rustdoc clean.
- New: top5-assurance 12, top5-adversarial 7, top5-parity 2 (JS);
  Rust top5_parity 5 incl. 1,000-case property sweep.
- PostgreSQL suite incl. new PG CHAIN NO-FORK marker runs in CI
  against real PostgreSQL (not run locally: no PG/docker on this VM).
- Testnet 5 scenarios hashes re-verified on Horizon; chain verifier
  CLI exit 0 on docs/TESTNET-EVIDENCE.json.
- npm audit endpoint error locally (network); CI dependency-audit job
  is authoritative. No independent reviewer; pilot 0.

Clean-clone (workspace clone, npm ci): JS 88/88, Rust 48/48. First attempt in /tmp failed from tmpfs disk-full, not code.

## Historical: Top-5 final hardening (Fase 1–5, branch `top5-final-hardening`, 24 Dec 2026) (superseded; counts below are that stage's)

Operator-run, not independent validation; pilot 0. Audit + plan:
[docs/TOP5-FINAL-HARDENING-AUDIT.md](docs/TOP5-FINAL-HARDENING-AUDIT.md).

- **Fase 2 settlement:** production path is
  `markSettledVerified(reservationId, ledgerEvidence)` only (JS sync,
  JS PostgreSQL async, Rust `mark_settled_verified_evidence`); the
  test-only unverified settle is no longer called from `src`.
  Evidence binds network/hash/success/ledger/operation-index/sender/
  destination/asset/amount-to-1-stroop/memo+memo-type, must be fresh
  (≤10 min) and operation-complete; forged/mismatch/ambiguous/
  partial/stale/expired-lease/other-reservation evidence refused,
  record untouched. One evidence identity settles at most one
  reservation (DB UNIQUE in SQLite/PostgreSQL JS+Rust); replay is
  idempotent; timestamp + evidence digest stored. Horizon fetch
  fail-closed: timeout/404/5xx/malformed/partial pagination/
  cross-origin pagination never settle.
- **Fase 3 binding:** reservations bind sender/destination/asset/
  amount/memo/idempotency-key plus network, plan digest, envelope
  digest, operation index, receipt digest; final gate and settlement
  enforce them; settled identity cannot re-reserve; expired lease
  cannot settle or authorize.
- **Fase 4 PostgreSQL:** JS store reserve takes an advisory xact
  lock per identity/similarity (no-key race closed); verified
  settlement row-locks + unique evidence identity; fork-proof chain
  append/verify. Rust store gains binding columns, evidence unique
  index, settled-at timestamp. Concurrency on a real server:
  8/32/100/200-client reserve races (JS + Rust), multi-process,
  settle/release races, 64-writer chain — exactly one winner, no
  duplicate/fork/double-release/lost update.
- **Fase 5 recovery repository:** PostgreSQL-backed lifecycle
  NOT_SUBMITTED→…→UNKNOWN and FAILED→…→REISSUE_ELIGIBLE→
  REISSUE_PROPOSED with atomic audited transitions (row lock +
  version CAS), hash-chained per-case audit, receipt digest per
  action, actionKey lost-response replay, restart→UNKNOWN
  fail-closed, UNKNOWN never reissues, max-1 proposal enforced by
  count + partial unique index. Crash mid-transaction rolls back.

Results (local, 24 Dec 2026): JS `npm test` 96 pass / 0 fail /
16 skipped (PostgreSQL suite skips without `AEGIS_PG_URL`);
JS PostgreSQL suite 16/16 against a real local PostgreSQL server;
Rust 48/48; Rust PostgreSQL suite 15/15 against the same server
(incl. 200-client race + evidence binding/reuse); fmt + clippy
(`--features postgres -D warnings`) clean. CI `rust-postgres` job
now also runs the JS PostgreSQL suite with EXECUTED-marker checks
(30 Rust + 14 JS markers). Bounds: one PostgreSQL server,
multi-client/multi-process simulation — not production
multi-server/partition/failover/replication/clock-skew proof;
Horizon evidence in tests is fixture-based, no live settlement;
no independent reviewer.

## Historical: Fase 6–11 (branch `top5-final-hardening`, 24 Dec 2026, operator-run) (superseded; counts below are that stage's)

- **Parity (Fase 6):** 1,200 shared vectors (8×150) pass in JS
  (`test/parity-vectors.test.mjs` 9/9) and Rust
  (`rust/tests/parity_vectors.rs` 8/8, marker
  `PARITY VECTORS EXECUTED: 1200 cases`); generator drift check in CI.
- **Verifier (Fase 7):** `test/verifier.test.mjs` 9/9 — all five
  statuses, duplicate/missing/tamper/replay/network/head; sample
  bundle verifies in Rust kernel, tamper/wrong-network rejected.
- **Testnet (Fase 8):** `demo/testnet-demo-10.mjs` executed against
  real testnet: 10 scenarios, 6 proven settlements, all
  reservation-bound with evidence digest, chain head
  `39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467`;
  hashes spot-checked on Horizon. `test/testnet-evidence-10.test.mjs` 4/4.
- **Dashboard (Fase 9):** `test/dashboard.test.mjs` 5/5 — production
  module imports, no hardcoded outcomes, browser modules free of
  Node/SDK/Buffer imports; pages + modules serve HTTP 200 locally.
- **Full suites (Fase 10), local:** JS `npm test` 123 pass / 0 fail /
  16 skipped (PostgreSQL without `AEGIS_PG_URL`); Rust 57/57;
  `cargo fmt --check`, clippy `--all-targets --features postgres
  -D warnings`, rustdoc `-D warnings` clean. Property/fuzz/
  adversarial/race/crash suites are part of the above (seeded
  deterministic; no coverage-guided fuzzing claimed).
- **Clean clone:** fresh clone of the branch, `npm ci`, JS 123 pass /
  16 skipped, Rust parity 8/8. Local `npm audit` endpoint blocked by
  registry policy and `cargo-audit` not installed locally — both run
  in CI `dependency-audit` (green, below).
- **CI:** run 51596801379 all jobs success — JS Node 22.13.0 + 24,
  rust-kernel, rust-postgres (real PostgreSQL, EXECUTED markers),
  parity-differential, dependency-audit (npm + cargo audit),
  fuzz-regression. CodeQL runs on the PR to main.
- **Bounds:** one PostgreSQL server simulation (not multi-host/
  failover); testnet only, ephemeral accounts; pilot 0; no
  independent reviewer/audit; not production-ready.

## Historical: Four workstreams — 25 Dec 2026 (operator-run) (superseded; counts below are that stage's)

1. **Multi-host chaos** (`node scripts/multihost-chaos.mjs`, docs/MULTIHOST-CHAOS-20261225.md): 30/30 PASS — partition, replica lag, primary SIGKILL + promote, split-brain fencing; duplicate=0, lost-sync-acked=0. Two PostgreSQL processes on ONE host — not physical multi-host.
2. **Continuous Evidence Registry** (docs/CONTINUOUS-EVIDENCE-REGISTRY.md): aegis-anchor v2 contract tests 12/12; testnet contract CDDVQY3WGY6JFXFZIO6BYKL4J4AFJK2KMYANQCJNUF27WCUONSUOZLD7, rotation + append + public reads verified, old-authorizer/duplicate rejected (simulation). Proof instance frozen (ephemeral secrets discarded).
3. **Documentation Consistency Gate** (`node scripts/docs-consistency.mjs`, CI workflow): every report carries SHA/timestamp/reproduction/result/operator-run status; stale current reports rejected.
4. **Testnet payment pilot** (`node scripts/testnet-pilot.mjs`, docs/TESTNET-PILOT-20261225.md): PASS 24/24 — happy path, duplicate rejected (exactly one payment), lost-response UNKNOWN investigated by hash, fresh-process UNKNOWN recovery, missing-trustline failure -> recovery -> corrected payment settled. Operator-run; external pilot count remains 0.

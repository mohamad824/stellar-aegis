# Ultimate Adversarial Testing — Evidence Package (2026-12-25)

<!-- docs-consistency: v1
status: historical
commit: 291a3b81249223580a3146b4cfda9703fdbdf971
timestamp: 2026-12-25
reproduction: commands recorded in body and detail docs (TOOLS.md, ULTIMATE-SECURITY-TOOLS.md, CHAOS-PERF-TASKC-20261225.md)
result: JS 266 pass / 0 fail / 16 skipped final; detail results in body
validation: operator-run
historical-reason: dated report (2026-12-25); kept as evidence, superseded by later reports where applicable
-->

Base commit `291a3b81249223580a3146b4cfda9703fdbdf971`; environment: Linux x86_64, 4 vCPU, 7.8 GiB shared VM, Node 24.22.1, cargo/rustc 1.100.1. Detail: `docs/TOOLS.md`, `docs/ULTIMATE-SECURITY-TOOLS.md`, `docs/CHAOS-PERF-TASKC-20261225.md`. Machine-readable: `docs/MACHINE-READABLE-RESULTS.json`.

## Results (actual runs)
- JS suite final: **266 pass / 0 fail / 16 skipped** (282; skipped = PostgreSQL-gated locally, run in CI + embedded PG locally 16/16 JS, 15/15 Rust). Typecheck OK.
- Rust: **62 passed / 0 failed / 0 ignored**; fmt clean; clippy `--all-targets --features postgres -D warnings` clean; nextest 62/62.
- Differential parity: **10,000 vectors** (8×1,250, seed 0x2545F491) JS 11/11 + Rust 9/9, EXECUTED markers, CI floor 10,000.
- Fuzz bounded: JS 20,200 executions; Rust stable 15,100; cargo-fuzz nightly **486,387 runs / 31s**, no crash.
- Coverage (cargo-llvm-cov): lines 81.59%, regions 79.11%, functions 87.45% — coverage is not correctness proof.
- Mutation: JS 22/23 first run, survivor fixed + regression 1/1 killed; cargo-mutants verdict slice 7 caught / 1 unviable / 0 missed (full kernel 1,229 mutants, slice is the feasible bound).
- Security scans: osv 0 vuln (npm 78 + rust 84), cargo-audit kernel 0/85, cargo-deny ok, trivy 0, grype 0, semgrep 0 after annotation, gitleaks no leaks. **Contracts lockfile: 2 RUSTSEC vulns** (crypto-bigint RUSTSEC-2026-0387, curve25519-dalek RUSTSEC-2026-0620, transitive via soroban-sdk 26 at that time; superseded 25 Dec: SDK 30.1.0 + redeploy, RUSTSEC remain host/test-only upstream).
- Chaos: Distributed2 180 runs, violations/duplicate/lost 0 (single-host simulation); Toxiproxy latency/partition fail-closed, heal exactly-once; PG terminate mid-tx rollback; SQLite kill-9 integrity ok.
- Testnet: anchor VERIFIED 12/12 live, contract `CCXOM627Y7ZQSOPPMMUPNAVW5TVWOFBTSSUKFAM2R3U37BSEKHLV7XHI`, ledger 6425129; 15 scenarios labeled REAL/SIM/FAULT-INJECTION all as expected post-fix.
- Performance k6 v1.4.2 (contention-bound shared VM): 10VU 699.8 rps p99 71.8ms; 100VU 632.5 rps p99 815.9ms; 1000VU 655.8 rps p99 2,194ms; error 0. Bottleneck: synchronous SQLite guard; REST has no async PG guard path yet.
- Frontend Playwright: console errors 0 post-fix, contrast ≥12.26:1, mobile 360px no overflow. No `/metrics` endpoint (log-based metrics only).

## Defects found & fixed (each with regression)
Receipt type-confusion coercion bypass; REST 500 on malformed bodies → 400; empty evidence chain VERIFIED → INCOMPLETE; empty reserve plan vacuous 200 → 409; PostgresChainStore pool transaction spread (32 concurrent: 9 ok → 32/32); PG pool idle-error crash; assurance GO on malformed sequence/memo/fee/amount; zero observability → structured JSON logs + request-id; multi-instance guard silent per-process → shared SQLite + warning; **rate limiting added (429), nosniff/no-store headers, duplicate Authorization 400, request/header timeouts** (pen-test findings F2/F4/F5/F6).

## Tools provided (versions in docs/TOOLS.md + ULTIMATE-SECURITY-TOOLS.md)
cargo-nextest 0.9.154, cargo-audit 0.23.0, cargo-deny 0.22.3, cargo-llvm-cov 0.9.4, cargo-mutants 27.1.0, cargo-fuzz 0.13.2, semgrep 1.190.0, trivy 0.77.0, grype 0.124.0, osv-scanner 2.8.1, gitleaks 8.30.1, syft 1.58.0 (SBOM CycloneDX 355 components), cosign v3.1.7, k6 v1.4.2, Playwright-core 1.66.1 + Chromium, Toxiproxy 2.12.0, embedded PostgreSQL 19.0.
Not runnable here, with reasons: Testcontainers 12.2.3 (no docker/podman runtime in VM), npm audit (egress proxy 403; compensated osv/trivy/grype + CI), cosign keyless (no OIDC identity in VM), semgrep Pro (login), ZAP/Burp/Nuclei/Chaos Mesh/Litmus/Pumba (no docker/K8s; Toxiproxy + fault-injection cover the feasible subset), Miri/sanitizers/AFL++/Honggfuzz/Jazzer (not run; cargo-fuzz libFuzzer covers parser fuzzing).

## Workflows
12 separate scheduled/dispatch workflows added under `.github/workflows/` (rust-quality, rust-security, javascript-quality, differential-testing, fuzzing, database-integrity, distributed-chaos, stellar-testnet, api-security, performance, independent-verification, supply-chain-security) plus existing ci.yml (now incl. rust-tools + rust-fuzz-nightly jobs) and CodeQL.

## Ten remaining weaknesses (ranked)
1. Contracts transitive RUSTSEC vulns — needs soroban-sdk upgrade + redeploy decision. (High)
2. Pilot/reviewer/traction zero — external evidence gap, not code. (High, competition)
3. Multi-host production unproven — single-host simulation only. (High)
4. REST guard synchronous SQLite bottleneck; no async PG guard path. (Medium)
5. Single shared bearer = single tenant; no per-operator identity/scopes. (Medium)
6. Digest seals are hashes, not signatures; no trust anchor for certificates. (Medium)
7. DB writer is trust boundary: direct JSON record rewrite undetected by check(). (Medium)
8. No /metrics endpoint; log-based observability only. (Low)
9. Authorization in-process; external wallet control not claimed. (Low)
10. Video held + BUIDL not submitted — judge-visible package incomplete until Zul releases. (Competition)

## Assessment
Security/correctness/reliability: strong, fail-closed, independently reproducible. Production readiness: **not yet** (items 1–5). Top-5 competitiveness: technically credible contender; outcome hinges on external evidence + video/submit, not more code. No result above is fabricated; simulations are labeled simulations.

# Benchmarks TOP5 — Rust vs JS, identical inputs (24 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 902e935
timestamp: 2026-12-24
reproduction: node demo/bench.mjs
result: Rust vs JS benchmark table in body (24 Dec 2026 run)
validation: operator-run
historical-reason: benchmark snapshot from actual run at stated timestamp; regenerate with reproduction command
-->

Hardware: AMD EPYC 9D25 (4 cores visible), Node v24.22.1, cargo 1.100.1
(release). Commands: `node demo/bench.mjs`,
`cargo run --release --manifest-path rust/Cargo.toml --bin bench`.
Dataset: 1,000 chain entries payload {n:i}, atMs base 1766534400000;
100 iterations. Throughput = batches/sec (batch size in name).

| Workload | Median ms | p95 | p99 | Batches/s |
|---|---:|---:|---:|---:|
| JS chain append ×1000 | 6.89 | 13.16 | 41.70 | 145 |
| JS chain verify ×1000 | 4.76 | 8.02 | 9.07 | 210 |
| JS validateAssurance ×1000 | 7.49 | 17.66 | 23.06 | 133 |
| Rust chain hash ×1000 | 5.66 | 49.55 | 68.98 | 177 |
| Rust aggregate_risk ×10000 | 0.026 | 0.039 | 0.224 | 38,301 |

Honest reading: SHA-256 dominates chain hashing in both languages;
Rust median is ~18% lower but p95/p99 worse on this shared VM (noise,
4 vCPU) — no manufactured gain claimed. Decision logic (aggregate)
is negligible cost either side. JS append copies the array each entry
(O(n²) memory moves) yet stays comparable at n=1000.
Existing JS suite benchmarks: docs/BENCHMARKS.md (reservation,
reconciliation 1k/5k, receipt seal/verify, recovery plan).
PostgreSQL: correctness races in CI (8/32/100 clients), not a
throughput benchmark; no PG latency claim. Limitations: single VM,
shared CPU, no network/Horizon in these numbers, not production capacity.

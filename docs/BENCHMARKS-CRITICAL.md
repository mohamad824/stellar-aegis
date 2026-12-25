# Benchmarks — critical paths (actual run)

<!-- docs-consistency: v1
status: current
commit: cefdc9a
timestamp: 2026-12-25T19:44:41.033Z
reproduction: npm run bench:critical -- --write
result: critical-path p50/p95/p99/throughput/memory/error measured in the recorded run; environment in body; pilot 0, not production capacity
validation: operator-run
-->

Measured 2026-12-25T19:44:41.033Z at commit `cefdc9ad138652f8584f39cdd671bdc4b1f1e4ba` on Node v24.22.1,
linux x64 (kernel 7.0.0-58-generic), AMD EPYC 9D64 88-Core Processor × 4,
7998 MiB RAM. single-host local measurement; shared VM noise possible; not production capacity.

Method: warmup discarded; per-op latency = batch time / batch size; p50/p95/p99 nearest-rank over batches; throughput at p50; memory = RSS delta/peak sampled per batch; error rate = unexpected exceptions / ops attempted.

| Workload | Ops | p50 µs/op | p95 µs/op | p99 µs/op | ops/s @p50 | RSS Δ MiB | peak RSS MiB | errors (rate) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| validate_assurance (verdict) | 50000 | 28.9 | 39.61 | 50.07 | 34598 | 45.55 | 172.57 | 0 (0) |
| duplicate_guard_reserve (reservation) | 50000 | 13.04 | 28.26 | 34.96 | 76658 | 13.48 | 184.13 | 0 (0) |
| sentinel_batch_100 (batch_of_100_events) | 1000 | 11222.59 | 16136.76 | 17960.35 | 89 | 18.35 | 206.45 | 0 (0) |
| receipt_seal_verify (seal+verify) | 25000 | 137.72 | 170.61 | 205.4 | 7261 | 4.84 | 207.08 | 0 (0) |
| reconcile_1000_intents (batch_of_1000_intents) | 150 | 927.76 | 2055.68 | 2560 | 1078 | 1.38 | 208.45 | 0 (0) |

Limits: no network/Horizon/PostgreSQL/signing; local decision cost on the recorded environment only; not production capacity or end-to-end payment latency. Machine-readable companion:
docs/BENCHMARKS-CRITICAL.json (same run). Earlier benchmark sets:
docs/BENCHMARKS.md, docs/BENCHMARKS-V2.md, docs/BENCHMARKS-ELITE.md
(historical snapshots, not this run). Pilot 0, independent
reviewer 0, not production-ready.

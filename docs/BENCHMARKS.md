# Benchmarks — Stellar Praesidium (JS layer)

<!-- docs-consistency: v1
status: historical
commit: 2480274
timestamp: 2026-12-24T12:33:45.210Z
reproduction: node bin/aegis.mjs benchmark
result: benchmark table in body from run at stated timestamp
validation: operator-run
historical-reason: benchmark snapshot from actual run at stated timestamp; regenerate with reproduction command
-->

Generated: 2026-12-24T12:33:45.210Z · `node bin/aegis.mjs benchmark`

## Environment

- Node: v24.22.1
- Platform: linux / x64
- CPU: AMD EPYC 9D25 126-Core Processor (4 cores visible)
- Memory: 7.8 GiB total

## Scope (honest limits)

Single process, in-memory guard store, synthetic deterministic records, no network/Horizon/PostgreSQL. JS-layer numbers on this machine only — not production capacity or multi-host behaviour.
Latency is per iteration (one full scenario run); throughput is
records/sec derived from the median latency.

## Results

| Scenario | Records | Iterations | Median (ms) | p95 (ms) | p99 (ms) | Throughput (records/s) | Check |
|---|---:|---:|---:|---:|---:|---:|---|
| concurrent_reserve_same_key | 100 | 20 | 0.573 | 1.121 | 2.467 | 174646 | 1 winner(s) |
| concurrent_reserve_distinct_keys | 100 | 20 | 1.938 | 2.723 | 16.78 | 51600 | 100 winner(s) |
| reconcile_1000 | 1000 | 20 | 7.926 | 25.806 | 28.246 | 126159 | settled=500, missing=500 |
| reconcile_5000 | 5000 | 10 | 48.618 | 97.162 | 97.162 | 102843 | settled=2500, missing=2500 |
| receipt_batch_seal_verify | 1000 | 10 | 27.157 | 99.658 | 99.658 | 36823 | 1000 verified |
| recovery_plan_1000_payments | 1000 | 10 | 211.241 | 365.741 | 365.741 | 4734 | 1010 steps |
| analyze_batch_5000 | 5000 | 5 | 53.606 | 68.152 | 68.152 | 93273 | settled=2500, missing=2500 |

## Notes

- concurrent_reserve_same_key: exactly 1 winner required; in-memory store, single process
- concurrent_reserve_distinct_keys: all 100 distinct keys should reserve
- reconcile_1000: one-to-one matching, half settled fixture
- reconcile_5000: one-to-one matching, half settled fixture
- receipt_batch_seal_verify: SHA-256 canonical receipt seal + verify per record
- recovery_plan_1000_payments: unsigned XDR construction included; nothing signed/submitted
- analyze_batch_5000: reconciliation + duplicate scan + recovery grouping

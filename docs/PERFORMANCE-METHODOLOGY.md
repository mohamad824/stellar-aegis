# Performance Methodology — how the numbers are measured

<!-- docs-consistency: v1
status: current
commit: 269fdfd
timestamp: 2026-12-25T20:36:00Z
reproduction: node scripts/benchmark-cpu.mjs --write && node scripts/benchmark-postgres.mjs --write && node scripts/benchmark-network.mjs --write
result: per-request latency methodology with raw samples, repeated runs, p50/p95/p99 and variance published in PERFORMANCE-RESULTS.json; pilot 0, independent reviewer 0
validation: operator-run
-->

Pilot 0, independent reviewer 0, not production-ready. These
benchmarks bound local decision cost and read-back latency on the
recorded environments. They are not production capacity, not
end-to-end payment latency, and not a Stellar network claim.

## Rules every benchmark here follows

1. **Per-request timing.** Each request is timed individually with
   `performance.now()`. Batch time divided by batch size is never
   reported as latency (the older critical-path benchmark used
   batches; its file stays as a dated record, this methodology
   supersedes it for new numbers).
2. **Warmup discarded**, stated per workload.
3. **Repeated runs.** Each workload runs several full runs; the
   run-to-run p50 variance is published beside the combined figures
   so shared-VM noise is visible, not averaged away.
4. **Raw samples published.** `docs/PERFORMANCE-RESULTS.json`
   carries every per-request sample (`rawSamplesMs`), so any
   percentile can be recomputed by a reviewer.
5. **Percentiles are nearest-rank** p50/p95/p99 over the raw
   samples; mean, population variance, standard deviation, min and
   max are published with them.
6. **Errors are counted, never timed as successes.** A failed
   request increments `errors`/`errorRate` and contributes no sample.
7. **Environment recorded** per section: commit, timestamp, Node
   version, platform, CPU model/count, memory.
8. **No substituted numbers.** Without PostgreSQL the PostgreSQL
   section is `SKIPPED_NO_POSTGRES` with zero samples; without
   network the network section is `UNVERIFIED_NETWORK`. A label is
   the honest result, not a gap to fill with estimates.

## The three benchmarks

| Script | Classification | What one request is |
|---|---|---|
| `scripts/benchmark-cpu.mjs` | LOCAL INTEGRATION | one VALIDATE verdict, one PROTECT reservation, one VERIFY seal+verify, one 100-intent reconciliation |
| `scripts/benchmark-postgres.mjs` | LOCAL INTEGRATION | one exactly-once reservation against a real PostgreSQL server (advisory lock + check + insert); duplicate probe must block every time |
| `scripts/benchmark-network.mjs` | REAL TESTNET | one read-only Horizon testnet GET (root; known S1 tx read-back) — internet + indexer latency, not ledger finality |

```bash
node scripts/benchmark-cpu.mjs --write        # docs/PERFORMANCE-RESULTS.json
AEGIS_PG_URL=postgres://... node scripts/benchmark-postgres.mjs --write
node scripts/benchmark-network.mjs --write
# add --quick for a short run, --json to print instead of summarise
```

CI: the weekly/manual Performance workflow runs the CPU and network
sections and validates the JSON; the PostgreSQL section runs where
a server exists (CI postgres:17 service). Benchmarks are not a push
gate, so shared-runner variance cannot redden main CI — correctness
gates are separate and do run on push.

## The baseline is not SDP

The mapping-only baseline (`baseline_mapping_only_simulation`) times
local mapping of an SDP-shaped record (`mapSdpPayment` +
`classifySdpOutcome`). It is a **SIMULATION of record mapping, not
a measurement of the Stellar Disbursement Platform**, claims no SDP
weakness, and must never be quoted as SDP performance. Its only job
is to price the assurance layer's added local cost against doing
the mapping alone, on identical input. The one real SDP measurement
in this repo is the operator-run SDP 7.2.0 deployment payment on
testnet (docs/sdp-live-evidence-20261225.json), which is evidence
of integration, not a benchmark.

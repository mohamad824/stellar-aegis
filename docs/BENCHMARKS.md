# Benchmarks — Stellar Praesidium (JS layer, critical paths)

<!-- docs-consistency: v1
status: current
commit: c4af1a2
timestamp: 2026-12-25T04:45:17.755Z
reproduction: npm run bench -- --write
result: p50/p95/p99 + throughput table in body from run at stated timestamp (operator-run)
validation: operator-run
-->

Generated: 2026-12-25T04:45:17.755Z · `npm run bench -- --write`
(equivalently `node bin/praesidium.mjs benchmark --write`).
Operator-run on the machine below; pilot 0, independent
reviewer 0. Regenerate rather than quoting stale numbers.

## Environment

- Node: v24.22.1
- Platform: linux / x64 (OS release 7.0.0-58-generic)
- CPU: AMD EPYC 9D25 126-Core Processor (4 cores visible)
- Memory: 7.8 GiB total
- Commit: c4af1a2 (HEAD at run time)
- Timestamp: 2026-12-25T04:45:17.755Z

## Scope (honest limits)

Operator-run, single process, synthetic deterministic fixtures, in-memory guard store except file-backed scenarios labelled as such, no real network/Horizon/PostgreSQL (dual-Horizon uses injected fake fetch; REST is handler-only, no socket). JS-layer numbers on this machine only — not production capacity, not an SLO, not multi-host behaviour.
Latency is per iteration (one full scenario run of `Records`
records, one warmup iteration excluded); throughput is
records/sec derived from the p50 latency. The Check column is
the correctness assertion that ran with the timing (winners /
verified count) — a fast wrong answer would show here.
`npm run bench:check` re-runs quick mode against loose p95
regression ceilings (order-of-magnitude smoke bounds, not SLOs);
it runs in the manual/weekly Performance workflow, never as a
gate on the main CI, so runner variance cannot redden pushes.

## Results

| Scenario | Records | Iterations | p50 (ms) | p95 (ms) | p99 (ms) | Throughput (records/s) | Check |
|---|---:|---:|---:|---:|---:|---:|---|
| concurrent_reserve_same_key | 100 | 20 | 1.094 | 1.706 | 1.852 | 91406 | 1 winner(s) |
| concurrent_reserve_distinct_keys | 100 | 20 | 2.415 | 4.497 | 9.495 | 41401 | 100 winner(s) |
| reconcile_1000 | 1000 | 20 | 6.168 | 14.362 | 17.192 | 162138 | settled=500, missing=500 |
| reconcile_5000 | 5000 | 10 | 38.225 | 71.799 | 71.799 | 130805 | settled=2500, missing=2500 |
| receipt_batch_seal_verify | 1000 | 10 | 126.387 | 167.711 | 167.711 | 7912 | 1000 verified |
| recovery_plan_1000_payments | 1000 | 10 | 111.596 | 189.323 | 189.323 | 8961 | 1010 steps |
| analyze_batch_5000 | 5000 | 5 | 49.519 | 54.202 | 54.202 | 100971 | settled=2500, missing=2500 |
| validate_assurance_1000 | 1000 | 20 | 22.644 | 29.392 | 41.559 | 44163 | 1000 verified |
| signed_certificate_issue_verify_200 | 200 | 20 | 64.733 | 80.236 | 81.856 | 3090 | 200 verified |
| approval_policy_issue_verify_200 | 200 | 20 | 117.419 | 135.556 | 138.522 | 1703 | 200 verified |
| signing_gate_reserve_verify_consume_50 | 50 | 20 | 14.964 | 21.742 | 40.657 | 3341 | 50 verified |
| shared_burn_registry_file_100 | 100 | 20 | 12.003 | 15.343 | 16.988 | 8331 | 100 verified |
| persistent_recovery_track_reconcile_50 | 50 | 20 | 18.421 | 33.331 | 34.147 | 2714 | 50 verified |
| dual_horizon_corroborate_100 | 100 | 20 | 3.152 | 4.619 | 4.689 | 31723 | 100 verified |
| rest_reserve_tenant_idempotent_100 | 100 | 20 | 5.076 | 10.068 | 13.318 | 19701 | 100 verified |
| evidence_bundle_verify_100x10 | 1000 | 20 | 161.478 | 177.614 | 193.83 | 6193 | 1000 verified |

## Notes

- concurrent_reserve_same_key: exactly 1 winner required; in-memory store, single process
- concurrent_reserve_distinct_keys: all 100 distinct keys should reserve
- reconcile_1000: one-to-one matching, half settled fixture
- reconcile_5000: one-to-one matching, half settled fixture
- receipt_batch_seal_verify: SHA-256 canonical receipt seal + verify per record
- recovery_plan_1000_payments: unsigned XDR construction included; nothing signed/submitted
- analyze_batch_5000: reconciliation + duplicate scan + recovery grouping
- validate_assurance_1000: deterministic GO verdicts from fixture evidence; no network
- signed_certificate_issue_verify_200: Ed25519 sign + pinned-issuer verify per certificate (P0)
- approval_policy_issue_verify_200: Ed25519 approval + signed policy, both verified (P0)
- signing_gate_reserve_verify_consume_50: unsigned XDR build + reserve + final gate + one-time consume (in-memory burn registry)
- shared_burn_registry_file_100: cross-process file burn registry: lock + atomic write + fsync per burn (P1)
- persistent_recovery_track_reconcile_50: file-backed autopilot, hash-chained audit, fsync per mutation; lookup injected, no network (P0)
- dual_horizon_corroborate_100: two-source agreement logic with injected fake fetch; no network, Horizon latency excluded (P1)
- rest_reserve_tenant_idempotent_100: tenant auth + idempotency + reserve via handler in-process; HTTP transport excluded (P1)
- evidence_bundle_verify_100x10: standalone verifier over 100-receipt bundle x10; records = receipt verifications

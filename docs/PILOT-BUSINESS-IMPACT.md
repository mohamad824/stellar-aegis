# Pilot business impact — actual data only (pilot 0)

<!-- docs-consistency: v1
status: current
commit: 2fd6586
timestamp: 2026-12-25T10:15:40.162Z
reproduction: node scripts/pilot-validation.mjs && node scripts/verify-pilot-evidence.mjs
result: measured operator-led metrics; baseline NOT MEASURED; pilot 0
validation: operator-run
-->
Baseline: **NOT MEASURED** — no customer baseline exists, so no improvement
percentage is claimed. Measured in run `my2u0j7x`:

| Metric | Actual |
|---|---|
| Instructions prepared + validated | 50 in 2194 ms |
| Classification | {"SAFE":40,"BLOCKED":8,"WARNING":2} |
| Invalid detected before signing (BLOCKED) | 8 |
| Duplicate intents flagged | 2 |
| Duplicate reserves blocked (concurrent) | 15/16 |
| UNKNOWN investigated by hash | 1; blind reissues 0 |
| Recovery time (trustline repair → settled) | 10708 ms |
| Reconciliation time (2 payments) | 1 ms |
| Payouts with verifiable evidence | 100% of executed |
| Manual interventions | fault injections were deliberate, labelled |

Business validation verdict: **Problem partially confirmed (operator-led; no customer)**. Operator value
for a real marketplace payout operator remains to be measured with one.

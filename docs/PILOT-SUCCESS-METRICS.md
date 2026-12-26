# Pilot Success Metrics

<!-- docs-consistency: v1
status: current
commit: 7bc9f5d
timestamp: 2026-12-26
reproduction: npm ci && npm run demo:market-fit && npm run judge:path
result: market-fit transformation at anchor 7bc9f5d; JS 611 pass / 0 fail / 31 skipped operator-run; pilot 0, independent reviewer 0, no customer validation claimed
validation: operator-run
-->

Status: targets only — **no pilot data exists.**

| Metric | Definition | Target signal |
|---|---|---|
| Integration time | clone → first operator report | < 1 working day |
| Blocked before signing | rows stopped pre-signing / total | > 0 real catches |
| Duplicate attempts stopped | rejected same-key retries | any real catch |
| UNKNOWN resolution | time hash → proven outcome | no blind reissue |
| Reconciliation exceptions | unmatched expected vs ledger | all explained |
| Operator verdict | would run again on next payout? | explicit yes/no + why |

Failure is a valid result: publish it. Do not convert a dry run into a pilot.

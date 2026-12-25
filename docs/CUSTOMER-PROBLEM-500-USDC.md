# Customer Problem — 500 USDC Payouts

<!-- docs-consistency: v1
status: current
commit: 38e950c
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && npm run demo:market-fit && npm run judge:path
result: market-fit transformation at anchor a07e01d; JS 489 pass / 0 fail / 18 skipped operator-run; pilot 0, independent reviewer 0, no customer validation claimed
validation: operator-run
-->

Scenario: a business pays 500 marketplace sellers 10 USDC each (5,000 USDC).
Demo: `npm run demo:market-fit` — **SIMULATED**, deterministic. Real testnet
counterpart: `npm run operator:100` (100/100 settled exactly once, operator-run).

| Problem | Without Praesidium | Praesidium check/action | Evidence | Limit |
|---|---|---|---|---|
| No trustline | tx fails on-chain, seller unpaid | BLOCKED before signing; ask recipient to add trustline | preflight finding | recipient must act |
| Insufficient balance | partial batch failure | BLOCKED before signing; top up/reduce | balance evidence | operator funds account |
| Duplicate attempt | seller paid twice | reservation rejects same idempotency key | guard record | key must be stable |
| Timeout after submit | UNKNOWN; blind retry risks double-pay | investigate by hash; never auto-reissue | ledger lookup | proof may lag |
| Uncertain outcome | manual explorer archaeology | explicit UNKNOWN state + recovery plan | state machine audit | stays UNKNOWN without proof |
| Failed reconciliation | spreadsheet vs ledger mismatch | one-to-one expected vs on-chain | reconciliation report | operator reviews exceptions |
| Prove settlement | screenshots/trust | signed receipt + offline verifier | evidence bundle | integrity ≠ payment guarantee |

Dashboard result (simulated): ready 495, blocked 5, duplicate rejected 1,
confirmed 492, failed 2, UNKNOWN 1, one UNKNOWN recovered. Reconciliation:
492 + 2 + 1 = 495 attempted; 5 prevented; 500 total. Prevented ≠ attempted
≠ failed ≠ confirmed.

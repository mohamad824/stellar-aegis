# Pilot results — operator-led test (pilot 0)

<!-- docs-consistency: v1
status: current
commit: c7d876a
timestamp: 2026-12-25T10:07:09.596Z
reproduction: node scripts/pilot-validation.mjs && node scripts/verify-pilot-evidence.mjs
result: pilot validation PASS 15/15 scenarios, run my2tpkw9; pilot 0
validation: operator-run
-->

Run `my2tpkw9` · 2026-12-25T10:04:04.233Z → 2026-12-25T10:07:09.596Z · base commit
`c7d876a` · Stellar Testnet only, mainnet untouched.
Disposable friendbot accounts; secrets in memory only.

Batch: 50 instructions validated in 2496 ms;
classification {"SAFE":48,"WARNING":2}.

| # | Scenario | Expected | Actual | Status | Ledger evidence |
|---|---|---|---|---|---|
| 1 | valid recipient successful payment | GO + ALLOW + settled on ledger | gate=GO policy=ALLOW auth=consumed successful=true ledger=6433906 | PASS | `03ccb1754bce86543fcfeec0fbd8bb3d48fd8fe5e4450b877a8d0b96dec20560` ledger 6433906 |
| 2 | recipient does not exist | gate WILL_FAIL op_no_destination; ledger confirms failure | gate=WILL_FAIL codes=op_no_destination ledgerSuccessful=false codes={"transaction":"tx_failed","operations":["op_no_destination"]} | PASS | `93408e6138ee27dc49e7f715297c6bfbc0428d17a8dcd958d61b1ce882cab242` ledger 6433907 |
| 3 | recipient has no trustline | gate WILL_FAIL op_no_trust; ledger confirms | gate=WILL_FAIL codes=op_no_trust ledgerSuccessful=false | PASS | `f8e9ce1ba655341a348543a549abdbc2777f8f060d89795db997fd5559ed9df0` ledger 6433908 |
| 4 | insufficient sender balance | gate WILL_FAIL op_underfunded; ledger confirms | gate=WILL_FAIL codes=op_underfunded ledgerSuccessful=false | PASS | `2c30f80350681e9514fc6da7e7498fd39c97c2afcde874690b59e770ef46f1d4` ledger 6433909 |
| 5 | insufficient reserve | available < 0.5 XLM detected pre-signing; ledger rejects | balance=1.2000000 minBalance=1 available=0.2000000 ledgerSuccessful=false codes={"transaction":"tx_failed","operations":["op_underfunded"]} | PASS | `1507149834a199a7acbb6d565fb235741d735e53cb92da4eda403c64d55788c7` ledger 6433910 |
| 6 | asset issuer/authorization problem | gate WILL_FAIL op_not_authorized; ledger confirms | gate=WILL_FAIL codes=op_not_authorized ledgerSuccessful=false | PASS | `3a1d3d8ec5aa59e4197de16f689c043f7a0bcb6c4e853031e9ea95493da26d96` ledger 6433911 |
| 7 | invalid/missing memo when required | missing required order memo refused by operator policy; >28-byte memo BLOCKED pre-signing | memoTooLongBlocked=true (missing-memo refusal is operator policy, not protocol; no tx submitted) | PASS | — |
| 8 | duplicate payout request | 16 concurrent reserves -> exactly 1 winner | winners=1 rejected=15 rejectedOutcome=duplicate_instruction | PASS | — |
| 9 | repeated execution request | authorization replay rejected; duplicate key rejected | replay=replay_or_unknown first=true second=false/duplicate_idempotency_key | PASS | — |
| 10 | network timeout after submission | outcome UNKNOWN, safeToRetry=false, no blind resubmission | state=UNKNOWN safeToRetry=false (response discarded, labelled) | PASS | `d0aa9826b30fd5c1878998dafead1931f8e9d4b4af04898b7bd6fcb48a2034da` ledger — |
| 11 | UNKNOWN settlement outcome resolved by hash | precomputed hash found on ledger; CONFIRMED without reissue | resolved=CONFIRMED successful=true ledger=6433912 | PASS | `d0aa9826b30fd5c1878998dafead1931f8e9d4b4af04898b7bd6fcb48a2034da` ledger 6433912 |
| 12 | failed transaction followed by recovery | repair trustline -> gate GO -> corrected payment settles exactly once | gateAfterRepair=GO successful=true ledger=6433914 recoveryMs=10078 | PASS | `8a62b9f10d2dbab790d36156cb12af2dcf70effd8adf58fd0d4c872c09bdc6af` ledger 6433914 |
| 13 | reconciliation using authoritative ledger evidence | both settled payments SETTLED_VERIFIED stroop-exact | summary={"total":2,"settledVerified":2,"duplicatePayout":0,"incorrect":0,"failed":0,"unresolved":0} reconMs=1 | PASS | — |
| 14 | tampered settlement receipt | tampered INVALID; valid+ledger VERIFIED; valid without ledger UNVERIFIED | valid=VERIFIED/VERIFIED tampered=INVALID noLedger=UNVERIFIED | PASS | — |
| 15 | expired/stale network data | stale evidence classified UNVERIFIED (not SAFE) | classification=UNVERIFIED rules=EVIDENCE_STALE | PASS | — |

Fault-injection rows: gate bypassed on purpose (labelled) to prove the
on-ledger failure the gate predicted. Scenario 10 discards the submission
response (labelled timeout simulation); resolution is by precomputed hash.
Scenario 7 missing-memo refusal is operator policy, not protocol.

## Integration status (honest)
| Integration | Status |
|---|---|
| Stellar SDK 17.4.0 (unsigned XDR build) | Fully tested (this run) |
| Horizon testnet (evidence + submission by operator signer) | Fully tested (this run) |
| External signer (disposable testnet keypair as operator signer) | Tested; Freighter physical wallet NOT tested |
| SDP adapter | Mapping/local-engine only; NOT tested against real SDP |
| x402 / MPP adapters | Mapping-only; no wire/facilitator interop claimed |

## Verdicts
- Technical pilot verdict: **PASS** (15/15 scenarios)
- Business validation: **Problem partially confirmed (operator-led; no customer)**
- Integration maturity: **Pilot-ready (testnet); not production-ready**
- Evidence quality: **Independently verifiable testnet hashes + operator-generated records**
- Customer pilot / product-market fit: **NOT VERIFIED** (partner 0)

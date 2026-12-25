# Pilot results — operator-led test (pilot 0)

<!-- docs-consistency: v1
status: current
commit: 2fd6586
timestamp: 2026-12-25T10:15:40.162Z
reproduction: node scripts/pilot-validation.mjs && node scripts/verify-pilot-evidence.mjs
result: pilot validation PASS 15/15 scenarios, run my2u0j7x; pilot 0
validation: operator-run
-->
Run `my2u0j7x` · 2026-12-25T10:12:35.277Z → 2026-12-25T10:15:40.162Z · base commit
`2fd6586` · Stellar Testnet only, mainnet untouched.
Disposable friendbot accounts; secrets in memory only.

Batch: 50 instructions validated in 2194 ms;
classification {"SAFE":40,"BLOCKED":8,"WARNING":2} (8 invalid blocked before
signing: 5 nonexistent + 3 missing-trustline; 2 duplicate intents flagged).

| # | Scenario | Expected | Actual | Status | Ledger evidence |
|---|---|---|---|---|---|
| 1 | valid recipient successful payment | GO + ALLOW + settled on ledger | gate=GO policy=ALLOW auth=consumed successful=true ledger=6434008 | PASS | `0976e1e96b42663f0d54d81e3f2dffcb03f1ed348d346e90aaa935ed5abd90e3` ledger 6434008 |
| 2 | recipient does not exist | gate WILL_FAIL op_no_destination; ledger confirms failure | gate=WILL_FAIL codes=op_no_destination ledgerSuccessful=false codes={"transaction":"tx_failed","operations":["op_no_destination"]} | PASS | `857aa04d2e41d5a1f2c3f97f01f2d350fff23b2bb3d4eb9c39e442be1d87be6a` ledger 6434009 |
| 3 | recipient has no trustline | gate WILL_FAIL op_no_trust; ledger confirms | gate=WILL_FAIL codes=op_no_trust ledgerSuccessful=false | PASS | `b6d97350848db183cef4a6620a11adbc38bde223102168d91354d9c7e7edb462` ledger 6434010 |
| 4 | insufficient sender balance | gate WILL_FAIL op_underfunded; ledger confirms | gate=WILL_FAIL codes=op_underfunded ledgerSuccessful=false | PASS | `7fac134465f4db9fae65a3d3616760a007fee2de6f791accec33fad4df081e07` ledger 6434011 |
| 5 | insufficient reserve | available < 0.5 XLM detected pre-signing; ledger rejects | balance=1.2000000 minBalance=1 available=0.2000000 ledgerSuccessful=false codes={"transaction":"tx_failed","operations":["op_underfunded"]} | PASS | `897bc3c4192a396ee165bd12972f947e555a2d0d19b356db4292e100fe9f1995` ledger 6434012 |
| 6 | asset issuer/authorization problem | gate WILL_FAIL op_not_authorized; ledger confirms | gate=WILL_FAIL codes=op_not_authorized ledgerSuccessful=false | PASS | `5b87f6f2958dc1927a7b6c1c24458b32277ee50732ed8e35c4178edd64140422` ledger 6434013 |
| 7 | invalid/missing memo when required | missing required order memo refused by operator policy; >28-byte memo BLOCKED pre-signing | memoTooLongBlocked=true (missing-memo refusal is operator policy, not protocol; no tx submitted) | PASS | — |
| 8 | duplicate payout request | 16 concurrent reserves -> exactly 1 winner | winners=1 rejected=15 rejectedOutcome=duplicate_instruction | PASS | — |
| 9 | repeated execution request | authorization replay rejected; duplicate key rejected | replay=replay_or_unknown first=true second=false/duplicate_idempotency_key | PASS | — |
| 10 | network timeout after submission | outcome UNKNOWN, safeToRetry=false, no blind resubmission | state=UNKNOWN safeToRetry=false (response discarded, labelled) | PASS | `98c2525569cdf170d3a3eeccdb825b7b8255445084451487a6810bcd63152946` ledger — |
| 11 | UNKNOWN settlement outcome resolved by hash | precomputed hash found on ledger; CONFIRMED without reissue | resolved=CONFIRMED successful=true ledger=6434014 | PASS | `98c2525569cdf170d3a3eeccdb825b7b8255445084451487a6810bcd63152946` ledger 6434014 |
| 12 | failed transaction followed by recovery | repair trustline -> gate GO -> corrected payment settles exactly once | gateAfterRepair=GO successful=true ledger=6434016 recoveryMs=10708 | PASS | `aca82d295a2628b72f5f38b789dc3f96b691c45125dfef920f6305103c073ea9` ledger 6434016 |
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

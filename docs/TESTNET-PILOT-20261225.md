# TESTNET PILOT — 2026-12-25 (operator-run, honestly labeled)

<!-- docs-consistency: v1
status: historical
commit: 958609f
timestamp: 2026-12-25
reproduction: node scripts/testnet-pilot.mjs
result: PASS 24/24 checks, testnet pilot operator-run
validation: operator-run
historical-reason: dated operator-run report (25 Dec 2026, base 958609f); kept as evidence
-->

- Verdict: **PASS** (24/24 checks)
- Run: `my2elm55` 2026-12-25T03:01:04.985Z → 2026-12-25T03:02:14.701Z
- Network: **Stellar testnet only**. Disposable friendbot accounts; secrets in memory only, never printed/stored.
- Operator: project operator. **No external operator/customer exists; external pilot count remains 0.** This proves the Praesidium flow on a real ledger, not adoption or production readiness.

## Accounts

- sender: `GDXND5CJ3ATYL2CQPMK45B22JJ2UX6IKNEH4K3B7ZNIBE344MILMOXXB` friendbot `2e30ea8d4c4824c6cb882ccc574e6156ddf8a9f8a39c9e2b130a29ec2dfbd7a1` XLM after funding 10000
- destination: `GCCIIGWE7YYQUSVGVQLV4GVKVSK6PWG5BQX5TNA3A4GMKMKJEWDYYFLB` friendbot `893ed02f4176b7b211070ca28b95dc28446179d387873ef51e5e0304cca799c3` XLM after funding 10000
- issuer (PRST test asset): `GC6QHPNENDRFZAIKLMX7SJHISNBLX5DXUJHAXBTLERXAIT6VVUXVSZU5` friendbot `35374a2867eceafaa433af729fd73b3db0723d7e9bd678ec34b40fa414b544b2` XLM after funding 10000
- destination without trustline: `GDOHJWA4UVHL6D7YVH64OQXP3XAM3SUZ7CLQUUONBN5IEHVF5437KJUM` friendbot `961bc568434065e2caf8007a10d3a9f04d2e62c73f8f09143132e12f2800bb70` XLM after funding 10000

## Setup (plain operator txs, not Praesidium-gated)

- sender adds PRST trustline (operator setup): `f399b96532d7f33ce18d5a28dbceab8d26c415ff14d0f6f1057b844fa3beb152` ledger 6428807 successful=true — https://stellar.expert/explorer/testnet/tx/f399b96532d7f33ce18d5a28dbceab8d26c415ff14d0f6f1057b844fa3beb152 · Horizon: https://horizon-testnet.stellar.org/transactions/f399b96532d7f33ce18d5a28dbceab8d26c415ff14d0f6f1057b844fa3beb152
- issuer pays sender 100 PRST (operator setup): `37274b5bd110f847b82823f4a3034f2b6e8308b5adb5116dd0390e4dac4c10a7` ledger 6428808 successful=true — https://stellar.expert/explorer/testnet/tx/37274b5bd110f847b82823f4a3034f2b6e8308b5adb5116dd0390e4dac4c10a7 · Horizon: https://horizon-testnet.stellar.org/transactions/37274b5bd110f847b82823f4a3034f2b6e8308b5adb5116dd0390e4dac4c10a7

## Scenarios

### S1 — happy path: validate->reserve->gate->sign->submit->settlement verification

- Payout: 5 XLM `GDXND5CJ3ATYL2CQPMK45B22JJ2UX6IKNEH4K3B7ZNIBE344MILMOXXB` → `GCCIIGWE7YYQUSVGVQLV4GVKVSK6PWG5BQX5TNA3A4GMKMKJEWDYYFLB` memo `pr-s1-my2elm55` key `pilot-20261225-s1-my2elm55`
- Validate: shape ok=true, preflight **GO** findings ["native_payment","signer_threshold_met","sender_funded"]
- Reserve+gate: reserved=true gate ok=true simulation=[{"step":1,"action":"sender_reissues_payments","predicted":"success"}]
- Tx (independent Horizon verification): `b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec` ledger 6428809 successful=true — https://stellar.expert/explorer/testnet/tx/b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec · Horizon: https://horizon-testnet.stellar.org/transactions/b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec
- Reservation settlement from Horizon evidence: settled=true ledger=6428809
- Ledger memo count: total=1 successful=1 failed=0

### S3 — duplicate delivery attempt (same idempotency key) rejected; exactly one payment on ledger

- Duplicate reserve attempt: reserved=false — Reservation refused for GCCIIGWE7YYQUSVGVQLV4GVKVSK6PWG5BQX5TNA3A4GMKMKJEWDYYFLB (Already settled (tx b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec) under this idempotency key; sending again would double-pay.); rolled back 0 reservation(s) from this call.
- Ledger memo count: total=1 successful=1 failed=0

### S2 — timeout/lost response simulation: submit, discard response, UNKNOWN, investigate by hash, no reissue

- Simulation label: response discarded after a real submit; not a real network timeout
- Payout: 3 XLM `GDXND5CJ3ATYL2CQPMK45B22JJ2UX6IKNEH4K3B7ZNIBE344MILMOXXB` → `GCCIIGWE7YYQUSVGVQLV4GVKVSK6PWG5BQX5TNA3A4GMKMKJEWDYYFLB` memo `pr-s2-my2elm55` key `pilot-20261225-s2-my2elm55`
- Validate: shape ok=true, preflight **GO** findings ["native_payment","signer_threshold_met","sender_funded"]
- Reserve+gate: reserved=true gate ok=true simulation=[{"step":1,"action":"sender_reissues_payments","predicted":"success"}]
- UNKNOWN: state=UNKNOWN safeToRetry=false — ledger lookup errored/timed out after submission; the transaction may have landed
- Tx (independent Horizon verification): `164354bec59edf3ece69472b1cf2134b42f49acd2ac758d324ee81bf7963e531` ledger 6428810 successful=true — https://stellar.expert/explorer/testnet/tx/164354bec59edf3ece69472b1cf2134b42f49acd2ac758d324ee81bf7963e531 · Horizon: https://horizon-testnet.stellar.org/transactions/164354bec59edf3ece69472b1cf2134b42f49acd2ac758d324ee81bf7963e531
- Reservation settlement from Horizon evidence: settled=true ledger=6428810
- Ledger memo count: total=1 successful=1 failed=0

### S4 — UNKNOWN outcome recovery after operator restart (fresh process, journal + guard file only)

- Simulation label: restart simulated by a fresh child process; guard store is single-host file store
- Payout: 2 XLM `GDXND5CJ3ATYL2CQPMK45B22JJ2UX6IKNEH4K3B7ZNIBE344MILMOXXB` → `GCCIIGWE7YYQUSVGVQLV4GVKVSK6PWG5BQX5TNA3A4GMKMKJEWDYYFLB` memo `pr-s4-my2elm55` key `pilot-20261225-s4-my2elm55`
- Validate: shape ok=true, preflight **GO** findings ["native_payment","signer_threshold_met","sender_funded"]
- Reserve+gate: reserved=true gate ok=true simulation=[{"step":1,"action":"sender_reissues_payments","predicted":"success"}]
- Recovery process: UNKNOWN→CONFIRMED, settlement settled=true, duplicate reserve reserved=false
- Tx (independent Horizon verification): `599d61e93c1ca80137d52a6164fc860e301cc3ecb266c5643d5602a6379395fe` ledger 6428811 successful=true — https://stellar.expert/explorer/testnet/tx/599d61e93c1ca80137d52a6164fc860e301cc3ecb266c5643d5602a6379395fe · Horizon: https://horizon-testnet.stellar.org/transactions/599d61e93c1ca80137d52a6164fc860e301cc3ecb266c5643d5602a6379395fe
- Ledger memo count: total=1 successful=1 failed=0

### S5 — failed payment (missing trustline) -> diagnosis -> recovery plan -> corrected payment settles

- Fault injection: operator deliberately bypassed the DO NOT SIGN gate with the disposable testnet key to create a real on-chain failure; labeled bypass, not a product path
- Payout: 10 PRST:GC6QHPNENDRFZAIKLMX7SJHISNBLX5DXUJHAXBTLERXAIT6VVUXVSZU5 `GDXND5CJ3ATYL2CQPMK45B22JJ2UX6IKNEH4K3B7ZNIBE344MILMOXXB` → `GDOHJWA4UVHL6D7YVH64OQXP3XAM3SUZ7CLQUUONBN5IEHVF5437KJUM` memo `pr-s5-my2elm55` key `pilot-20261225-s5-my2elm55`
- Validate: shape ok=true, preflight **WILL FAIL** findings ["op_no_trust","signer_threshold_met","sender_funded"]
- Failed tx: `e26bdc500b1870521027872c4cc3fbea0c13ac09b9045ef25cad3dc929cd0ae6` ledger 6428813 successful=false — https://stellar.expert/explorer/testnet/tx/e26bdc500b1870521027872c4cc3fbea0c13ac09b9045ef25cad3dc929cd0ae6 · Horizon: https://horizon-testnet.stellar.org/transactions/e26bdc500b1870521027872c4cc3fbea0c13ac09b9045ef25cad3dc929cd0ae6
- Diagnosis: verdict=failed failureClasses={"op_no_trust":1}
- Recovery plan steps: 1:recipient_adds_trustline → 2:sender_reissues_payments (generatedFrom: "mainnet Horizon read-only diagnosis")
- Trustline tx: `7f3652cec8e270bde00d214e49e10041d265c656c7dbfb5787abca5a2c962c12` ledger 6428814 successful=true — https://stellar.expert/explorer/testnet/tx/7f3652cec8e270bde00d214e49e10041d265c656c7dbfb5787abca5a2c962c12 · Horizon: https://horizon-testnet.stellar.org/transactions/7f3652cec8e270bde00d214e49e10041d265c656c7dbfb5787abca5a2c962c12
- Corrected tx: `f4d2d8e57f7ad13f4aae0b508a72c1f54961b7bfdc1861f87c22c0ac6764f2bc` ledger 6428815 successful=true — https://stellar.expert/explorer/testnet/tx/f4d2d8e57f7ad13f4aae0b508a72c1f54961b7bfdc1861f87c22c0ac6764f2bc · Horizon: https://horizon-testnet.stellar.org/transactions/f4d2d8e57f7ad13f4aae0b508a72c1f54961b7bfdc1861f87c22c0ac6764f2bc
- Reservation settlement from Horizon evidence: settled=true ledger=6428815
- Ledger memo count: total=2 successful=1 failed=1

## Checks

- PASS friendbot funded sender — GDXND5CJ3ATYL2CQPMK45B22JJ2UX6IKNEH4K3B7ZNIBE344MILMOXXB xlm=10000
- PASS friendbot funded destination — GCCIIGWE7YYQUSVGVQLV4GVKVSK6PWG5BQX5TNA3A4GMKMKJEWDYYFLB xlm=10000
- PASS friendbot funded issuer (PRST test asset) — GC6QHPNENDRFZAIKLMX7SJHISNBLX5DXUJHAXBTLERXAIT6VVUXVSZU5 xlm=10000
- PASS friendbot funded destination without trustline — GDOHJWA4UVHL6D7YVH64OQXP3XAM3SUZ7CLQUUONBN5IEHVF5437KJUM xlm=10000
- PASS setup trustline settled — hash=f399b96532d7f33ce18d5a28dbceab8d26c415ff14d0f6f1057b844fa3beb152 ledger=6428807
- PASS setup PRST funding settled — hash=37274b5bd110f847b82823f4a3034f2b6e8308b5adb5116dd0390e4dac4c10a7 ledger=6428808 senderPRST=100
- PASS S1 preflight GO — ["native_payment","signer_threshold_met","sender_funded"]
- PASS S1 reserved + gate READY + wallet signed — reservation=7f413a27-c81b-4f5f-a70c-5fad92d2ef88
- PASS S1 settled on ledger + reservation settled from Horizon evidence — hash=b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec ledger=6428809
- PASS S3 duplicate reserve under same idempotency key rejected — Reservation refused for GCCIIGWE7YYQUSVGVQLV4GVKVSK6PWG5BQX5TNA3A4GMKMKJEWDYYFLB (Already settled (tx b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec) under this idempotency key; sending again would double-pay.); rolled back 0 reservation(s) from this call.
- PASS S3 duplicate submission refused by tracker — duplicate submission refused: already CONFIRMED; one payout, one submission
- PASS S3 exactly one payment on ledger for S1 memo/key — {"memo":"pr-s1-my2elm55","totalTransactionsWithMemo":1,"successfulTransactionsWithMemo":1,"failedTransactionsWithMemo":0,"hashes":["b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec"]}
- PASS S2 preflight GO + gate READY + signed — hash=164354bec59edf3ece69472b1cf2134b42f49acd2ac758d324ee81bf7963e531
- PASS S2 UNKNOWN after lost response, never safe to reissue — ledger lookup errored/timed out after submission; the transaction may have landed
- PASS S2 recovered UNKNOWN->CONFIRMED by hash investigation, settled, no duplicate — hash=164354bec59edf3ece69472b1cf2134b42f49acd2ac758d324ee81bf7963e531 ledger=6428810 memoCount={"memo":"pr-s2-my2elm55","totalTransactionsWithMemo":1,"successfulTransactionsWithMemo":1,"failedTransactionsWithMemo":0,"hashes":["164354bec59edf3ece69472b1cf2134b42f49acd2ac758d324ee81bf7963e531"]}
- PASS S4 preflight GO + gate READY + signed — hash=599d61e93c1ca80137d52a6164fc860e301cc3ecb266c5643d5602a6379395fe
- PASS S4 fresh-process UNKNOWN recovery confirmed + settled + duplicate refused — hash=599d61e93c1ca80137d52a6164fc860e301cc3ecb266c5643d5602a6379395fe ledger=6428811
- PASS S5 preflight predicts WILL FAIL (missing trustline) — ["op_no_trust","signer_threshold_met","sender_funded"]
- PASS S5 final gate DO NOT SIGN + wallet adapter refuses — simulation=[{"step":1,"action":"sender_reissues_payments","predicted":"would_fail_atomically"}]
- PASS S5 payment failed on-chain with op_no_trust, tracker FAILED (safe to plan recovery) — hash=e26bdc500b1870521027872c4cc3fbea0c13ac09b9045ef25cad3dc929cd0ae6 ledger=6428813 resultCodes={"transaction":"tx_failed","operations":["op_no_trust"]}
- PASS S5 recovery plan: recipient trustline step + sender reissue step, both with XDR — recipient_adds_trustline,sender_reissues_payments
- PASS S5 corrected plan reserved (same key, after FAILED proof + release) + gate READY — old=40a06b1c-eb47-45a7-ad39-e2e91594e50c new=60740a9f-a5bd-4164-89b8-74d17c4cda9f gate=Fresh sequences, current conditions simulated safe, guard clear, every payout bound to its reservation and every envelope bound to the validated plan — operator may sign each envelope once via the one-time authorization, then settleWithLedgerProof(reservationId, hash, {network}).
- PASS S5 recovery step 1 trustline settled — hash=7f3652cec8e270bde00d214e49e10041d265c656c7dbfb5787abca5a2c962c12 ledger=6428814
- PASS S5 corrected payment settles exactly once (1 failed + 1 successful tx with memo) — hash=f4d2d8e57f7ad13f4aae0b508a72c1f54961b7bfdc1861f87c22c0ac6764f2bc ledger=6428815 destPRST=10

## Limits

- Operator-run only: no external operator, customer, or adoption is proven; external pilot count remains 0. Not production-ready, not mainnet.
- Testnet only: friendbot XLM and PRST have no value; fees, congestion, and fee-market behavior are not representative of mainnet.
- Lost-response scenarios are simulations: the submit request really lands and only the response is discarded (S2), and restart is a fresh child process reading the journal + single-host guard file (S4) — not a real network timeout, host crash, or multi-host failover.
- Duplicate protection depends on a persisted guard store and a stable idempotency key. This run uses the single-host FileGuardStore; an in-memory guard would lose reservations on restart, and multi-host use needs the transactional (SQLite/Postgres) store, not proven here.
- Mainnet-pinned helpers: src/horizon.mjs (HORIZON/NETWORK, fetchTx, fetchAccountStates) cannot read testnet, so the operator script reads testnet Horizon directly. diagnoseTx parses the envelope under the PUBLIC passphrase (operations/memo unaffected; hash taken from Horizon record) and recoveryPlan.generatedFrom still says "mainnet Horizon read-only diagnosis" for a testnet plan — recorded verbatim in S5 evidence.
- Fresh payments must reuse action sender_reissues_payments to be simulated by the final gate; other payment actions are predicted operator_action. Recovery-plan reissue payments carry no sender/idempotencyKey and needed explicit operator enrichment before reserve/gate (XDR bytes unchanged).
- Simulator cannot authorize issuer-as-sender issued-asset payments (predicts op_underfunded; see limitProbes), so setup funding is plain operator txs outside the gate.
- Release-after-FAILED is an operator decision taken only after ledger proof of failure; releasing a reservation whose outcome is UNKNOWN would reopen double-pay risk and is never done here.
- One run, five scenarios, small amounts, one Horizon instance as settlement-evidence source (explorer links recorded for human cross-check). No muxed accounts, path payments, claimable balances, AUTH_REQUIRED assets, multi-op batches, or fee bumps were exercised.
- Preflight GO is not a guarantee (product label); S5 shows preflight + gate correctly predicting/refusing a payment the operator then fault-injected anyway.

## Limit probes

- simulator issuer-as-sender issued-asset payment: safeToSign=false predicted=op_underfunded. issuer needs no balance of its own asset on Stellar, but simulatePlan predicts op_underfunded, so the final gate cannot authorize an issuer-originated payment. Pilot therefore funds a non-issuer sender. Synthetic probe, no tx.

Machine-readable evidence: `docs/testnet-pilot-evidence.json`. Reproduce: `node scripts/testnet-pilot.mjs` (new disposable accounts each run; overwrites evidence).

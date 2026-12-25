# OPERATOR WORKFLOW — 100 TESTNET PAYMENTS (2026-12-25, operator-run, pilot 0)

<!-- docs-consistency: v1
status: historical
commit: 8609d1b
timestamp: 2026-12-25T08:14:39.100Z
reproduction: node scripts/operator-100-testnet.mjs
result: PASS 100/100 settled exactly once; 1 duplicate rejected; 0 pending; 1 failed recovered, 1 UNKNOWN resolved, 1 duplicate rejected; pilot 0
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

- Verdict: **PASS** · run `my2pq3w1` · base commit `8609d1b`
- Reconciliation: **100/100 settled exactly once; 1 duplicate rejected; 0 pending**
- Settled 100/100 · duplicate attempts rejected 1 · pending 0

## Transactions (refetch any hash from Horizon testnet)

- batch: `61de7fd1c04c60736a2779f8767cc7a4bbe890050e11b1fc5b4ad3ebeaab92e1` ledger 6432554 successful=true — https://stellar.expert/explorer/testnet/tx/61de7fd1c04c60736a2779f8767cc7a4bbe890050e11b1fc5b4ad3ebeaab92e1
- batch: `d3d0f5d1bdd55975e71369f423cdd5f1963e8909b8887aae37404589d56dac5e` ledger 6432555 successful=true — https://stellar.expert/explorer/testnet/tx/d3d0f5d1bdd55975e71369f423cdd5f1963e8909b8887aae37404589d56dac5e
- batch: `2daf54d6e39b0c53e2f75e48723c339fe634485c3e04430b41e07eac3d4a81d3` ledger 6432556 successful=true — https://stellar.expert/explorer/testnet/tx/2daf54d6e39b0c53e2f75e48723c339fe634485c3e04430b41e07eac3d4a81d3
- batch: `651deb4209005b0247075e198dfa332084e9ade2090b4228130e98116f609208` ledger 6432557 successful=true — https://stellar.expert/explorer/testnet/tx/651deb4209005b0247075e198dfa332084e9ade2090b4228130e98116f609208
- batch: `16a7daa21b74353382e95dccf64c13142676b4fc1a6cad207473e5c33cacf64f` ledger 6432558 successful=true — https://stellar.expert/explorer/testnet/tx/16a7daa21b74353382e95dccf64c13142676b4fc1a6cad207473e5c33cacf64f
- batch: `f50587deed6ac88c1dae6bb970a73016fc0284b8265b21902cd76562893d3154` ledger 6432559 successful=true — https://stellar.expert/explorer/testnet/tx/f50587deed6ac88c1dae6bb970a73016fc0284b8265b21902cd76562893d3154
- batch: `eec1431f304a559bb16f9bcae27982b90bf967bfed9a1d0db2184d24867cc9ff` ledger 6432560 successful=true — https://stellar.expert/explorer/testnet/tx/eec1431f304a559bb16f9bcae27982b90bf967bfed9a1d0db2184d24867cc9ff
- unknown-resolved: `5d00f35bc471fbcc564a58478febe833858ce3d7f4632227b723b19854df2fb6` ledger 6432561 successful=true — https://stellar.expert/explorer/testnet/tx/5d00f35bc471fbcc564a58478febe833858ce3d7f4632227b723b19854df2fb6
- failed-fault-injection: `c548069b9ff5c2f65ecb51e49865c49dfedc71b974b6d139f53c5bc61048759e` ledger 6432562 successful=false — https://stellar.expert/explorer/testnet/tx/c548069b9ff5c2f65ecb51e49865c49dfedc71b974b6d139f53c5bc61048759e
- recovery-trustline: `ecafbf7b61abbab7f4c81fbfacd557dd4be457e70f80303ce14fae531226ee60` ledger 6432563 successful=true — https://stellar.expert/explorer/testnet/tx/ecafbf7b61abbab7f4c81fbfacd557dd4be457e70f80303ce14fae531226ee60
- recovery-corrected: `9e2701e63a0787ee3909cc31c1eeb960034b9903611421583b5c0c29ad8170fb` ledger 6432564 successful=true — https://stellar.expert/explorer/testnet/tx/9e2701e63a0787ee3909cc31c1eeb960034b9903611421583b5c0c29ad8170fb

## Checks

- PASS setup funded + trustline + PRST issued — run my2pq3w1
- PASS 98 normal payments settled in 7 batch transactions — 61de7fd1@6432554,d3d0f5d1@6432555,2daf54d6@6432556,651deb42@6432557,16a7daa2@6432558,f50587de@6432559,eec1431f@6432560
- PASS 1 UNKNOWN held fail-closed then confirmed by hash, zero reissues — hash=5d00f35bc471fbcc564a58478febe833858ce3d7f4632227b723b19854df2fb6 ledger=6432561
- PASS 1 duplicate attempt rejected (same idempotency key) — {"ok":false,"reason":"duplicate_idempotency_key","priorState":"SETTLED"}
- PASS 1 payment failed on-chain as predicted (op_no_trust) — hash=c548069b9ff5c2f65ecb51e49865c49dfedc71b974b6d139f53c5bc61048759e ledger=6432562 codes={"transaction":"tx_failed","operations":["op_no_trust"]}
- PASS recovery settles exactly once after trustline repair — hash=9e2701e63a0787ee3909cc31c1eeb960034b9903611421583b5c0c29ad8170fb balance=10.0000000
- PASS reconciliation 100/100 settled, 0 pending — 100/100 settled exactly once; 1 duplicate rejected; 0 pending

## Limits

- Operator-run testnet only; friendbot funds have no value; not a customer pilot (pilot 0), not production.
- 98 normal payments were batched 14 operations per transaction to 10 recipients; each payment is individually reserved/reconciled, settlement proof is the batch transaction.
- UNKNOWN stage discards a real submit response (labelled simulation); failure stage is a labelled gate-bypass fault injection after a WILL_FAIL prediction.
- One run, small amounts, in-process idempotency registry for this workflow; production exactly-once uses the PostgreSQL Duplicate Guard.

Machine-readable: `docs/operator-100-testnet-evidence.json` (all 100 payment rows).

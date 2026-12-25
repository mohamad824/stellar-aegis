# OPERATOR WORKFLOW — 100 TESTNET PAYMENTS (2026-12-25, operator-run, pilot 0)

<!-- docs-consistency: v1
status: current
commit: 19b9692
timestamp: 2026-12-25T07:53:49.078Z
reproduction: node scripts/operator-100-testnet.mjs
result: PASS 100/100 settled exactly once; 1 duplicate rejected; 0 pending; 1 failed recovered, 1 UNKNOWN resolved, 1 duplicate rejected; pilot 0
validation: operator-run
-->

- Verdict: **PASS** · run `my2oz908` · base commit `19b9692`
- Reconciliation: **100/100 settled exactly once; 1 duplicate rejected; 0 pending**
- Settled 100/100 · duplicate attempts rejected 1 · pending 0

## Transactions (refetch any hash from Horizon testnet)

- batch: `1cea96ae7dbaf526b897f8598604b4f3ca4b7aeac64b61a7fae07acdbc9a9f94` ledger 6432304 successful=true — https://stellar.expert/explorer/testnet/tx/1cea96ae7dbaf526b897f8598604b4f3ca4b7aeac64b61a7fae07acdbc9a9f94
- batch: `0d29d3c7c5c750fbdf070fa13a4440629826409c193302e658fe036be55e4424` ledger 6432305 successful=true — https://stellar.expert/explorer/testnet/tx/0d29d3c7c5c750fbdf070fa13a4440629826409c193302e658fe036be55e4424
- batch: `dc7b13b7eb9a5a08b84c0ea3238166015f99a8c3d53f15692eae41fa31e9a1b2` ledger 6432306 successful=true — https://stellar.expert/explorer/testnet/tx/dc7b13b7eb9a5a08b84c0ea3238166015f99a8c3d53f15692eae41fa31e9a1b2
- batch: `749632dbdafc667589ab89e6496274a4ac908de801c4b92a4b685bc04312e892` ledger 6432307 successful=true — https://stellar.expert/explorer/testnet/tx/749632dbdafc667589ab89e6496274a4ac908de801c4b92a4b685bc04312e892
- batch: `443ffb031da008cb7ddb10903a98cb90f662e4cc7aa1845b6298990cbcf3e7a5` ledger 6432308 successful=true — https://stellar.expert/explorer/testnet/tx/443ffb031da008cb7ddb10903a98cb90f662e4cc7aa1845b6298990cbcf3e7a5
- batch: `0973af1acc8735ea4dc486c8fbb923b31239957bb0f0c1f8e6b95f1511cd9d56` ledger 6432309 successful=true — https://stellar.expert/explorer/testnet/tx/0973af1acc8735ea4dc486c8fbb923b31239957bb0f0c1f8e6b95f1511cd9d56
- batch: `1a1bad646b11f316bc89a97b5e8586540a181d5d7009ad25ffce859ce041ca26` ledger 6432310 successful=true — https://stellar.expert/explorer/testnet/tx/1a1bad646b11f316bc89a97b5e8586540a181d5d7009ad25ffce859ce041ca26
- unknown-resolved: `3f0e72ba8b83b8d9fe167e876f4be7ab30e468d44b6536af30021b0d1c32ab52` ledger 6432311 successful=true — https://stellar.expert/explorer/testnet/tx/3f0e72ba8b83b8d9fe167e876f4be7ab30e468d44b6536af30021b0d1c32ab52
- failed-fault-injection: `dec57cd15aa4170934d784ba8110a94f2bb6e0782038bdad29893a1e398ad9ae` ledger 6432312 successful=false — https://stellar.expert/explorer/testnet/tx/dec57cd15aa4170934d784ba8110a94f2bb6e0782038bdad29893a1e398ad9ae
- recovery-trustline: `4310a808acfde51d977af45edb9b393d48ab13b6d0544a8f7b6ad0e7a007d3ab` ledger 6432313 successful=true — https://stellar.expert/explorer/testnet/tx/4310a808acfde51d977af45edb9b393d48ab13b6d0544a8f7b6ad0e7a007d3ab
- recovery-corrected: `2f4df3815ff1fd8287def1db8326359f4b5f8ccdd5afd7aa0c46eaa9ebda962c` ledger 6432314 successful=true — https://stellar.expert/explorer/testnet/tx/2f4df3815ff1fd8287def1db8326359f4b5f8ccdd5afd7aa0c46eaa9ebda962c

## Checks

- PASS setup funded + trustline + PRST issued — run my2oz908
- PASS 98 normal payments settled in 7 batch transactions — 1cea96ae@6432304,0d29d3c7@6432305,dc7b13b7@6432306,749632db@6432307,443ffb03@6432308,0973af1a@6432309,1a1bad64@6432310
- PASS 1 UNKNOWN held fail-closed then confirmed by hash, zero reissues — hash=3f0e72ba8b83b8d9fe167e876f4be7ab30e468d44b6536af30021b0d1c32ab52 ledger=6432311
- PASS 1 duplicate attempt rejected (same idempotency key) — {"ok":false,"reason":"duplicate_idempotency_key","priorState":"SETTLED"}
- PASS 1 payment failed on-chain as predicted (op_no_trust) — hash=dec57cd15aa4170934d784ba8110a94f2bb6e0782038bdad29893a1e398ad9ae ledger=6432312 codes={"transaction":"tx_failed","operations":["op_no_trust"]}
- PASS recovery settles exactly once after trustline repair — hash=2f4df3815ff1fd8287def1db8326359f4b5f8ccdd5afd7aa0c46eaa9ebda962c balance=10.0000000
- PASS reconciliation 100/100 settled, 0 pending — 100/100 settled exactly once; 1 duplicate rejected; 0 pending

## Limits

- Operator-run testnet only; friendbot funds have no value; not a customer pilot (pilot 0), not production.
- 98 normal payments were batched 14 operations per transaction to 10 recipients; each payment is individually reserved/reconciled, settlement proof is the batch transaction.
- UNKNOWN stage discards a real submit response (labelled simulation); failure stage is a labelled gate-bypass fault injection after a WILL_FAIL prediction.
- One run, small amounts, in-process idempotency registry for this workflow; production exactly-once uses the PostgreSQL Duplicate Guard.

Machine-readable: `docs/operator-100-testnet-evidence.json` (all 100 payment rows).

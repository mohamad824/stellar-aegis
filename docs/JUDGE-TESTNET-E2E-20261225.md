# JUDGE TESTNET E2E — 2026-12-25 (operator-run, pilot 0)

<!-- docs-consistency: v1
status: historical
commit: c69619a
timestamp: 2026-12-25T06:16:17.661Z
reproduction: node scripts/judge-testnet-e2e.mjs && node scripts/verify-judge-e2e.mjs
result: PASS 20/20 checks; success->duplicate rejected->UNKNOWN investigated->recovery on testnet, dual-source settlement; pilot 0, independent reviewer 0
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

- Verdict: **PASS** (20/20 checks)
- Run `my2liqi1`: 2026-12-25T06:14:47.977Z → 2026-12-25T06:16:17.661Z · base commit `c69619a`
- **Operator-run, testnet only, pilot 0**, independent reviewer 0, not production-ready. Disposable friendbot accounts; secrets in memory only.

## Judge verification (one line)

```sh
node scripts/verify-judge-e2e.mjs   # refetches every hash below from SDF + Tatum testnet, exit 0 = all match
```

Or per transaction: `curl -sf https://horizon-testnet.stellar.org/transactions/<hash>` (second source: `https://stellar-testnet.gateway.tatum.io/transactions/<hash>`).

## Accounts

- sender: `GBCHFRBT27YI73OPLCNHWVBBVK7JCDR6OWDX33QE6QP7TKN2FIRXBT2A` friendbot `363f639df5c76f0a0cde2ba04671c0eb59b06a01d3b14a4b86931561453ed676`
- destination: `GBULZK5P4XREBMRAJ3EI2D2BQUIMAJUWFOJ3QSWI3D2PNZOAKUOZNLAP` friendbot `f7f3b38d359168e15eea184bbdb7d5b317983a8ed28d523557aad829aee0255f`
- issuer (PRST test asset): `GBU57HHRSEOA3OTAVHLP6XCEACY2F23ESYGHB5CZT5NFUYSQSN4R4RW3` friendbot `4c4ed84486b8aa4bbcbac54ada6ef81391bc2c0c4743297d48c4c8e125cab2cd`
- destination without trustline: `GC7E4NAYH2OSR26IZ6GXQJ4J7IOZKKJKCXY5WCRQZGROLCESSPMBRVVQ` friendbot `978166f0635b1eb698b89b9966f4950036b84d4e9604c1c7e8772c6f8bac55fb`

## Stages

### Stage 1 — SUCCESS: validate->reserve->gate->sign->submit->dual-source settle

- Payout: 5 XLM memo `je-s1-my2liqi1` key `judge-e2e-s1-my2liqi1`
- Preflight: **GO** ["native_payment","signer_threshold_met","sender_funded"]
- Gate ok=true (Fresh sequences, current conditions simulated safe, guard clear, every payout bound to its reservation and every envelope bound to the validated plan — operator may sign each envelope once via the one-time authorization, then settleWithLedgerProof(reservationId, hash, {network}).)
- Tx: `064a80e597de1fa6882f0b7ab33f10ba7681e77314f1f99e92f88c665919fa4a` ledger 6431135 successful=true memo `je-s1-my2liqi1` — https://stellar.expert/explorer/testnet/tx/064a80e597de1fa6882f0b7ab33f10ba7681e77314f1f99e92f88c665919fa4a
- Dual-source settlement: settled=true label=DUAL_SOURCE_AGREE sources=sdf-testnet+tatum-testnet
- Ledger memo count: total=1 successful=1 failed=0

### Stage 2 — DUPLICATE rejected: same idempotency key, exactly one payment on ledger

- Duplicate reserve: reserved=false — Reservation refused for GBULZK5P4XREBMRAJ3EI2D2BQUIMAJUWFOJ3QSWI3D2PNZOAKUOZNLAP (Already settled (tx 064a80e597de1fa6882f0b7ab33f10ba7681e77314f1f99e92f88c665919fa4a) under this idempotency key; sending again would double-pay.); rolled back 0 reservation(s) from this call.
- Original tx: `064a80e597de1fa6882f0b7ab33f10ba7681e77314f1f99e92f88c665919fa4a` ledger 6431135
- Ledger memo count: total=1 successful=1 failed=0

### Stage 3 — UNKNOWN investigated: lost response, held UNKNOWN, resolved by dual-source hash proof, zero reissues

- Simulation label: response discarded after a real submit; not a real network timeout
- Payout: 3 XLM memo `je-s3-my2liqi1` key `judge-e2e-s3-my2liqi1`
- Preflight: **GO** ["native_payment","signer_threshold_met","sender_funded"]
- Gate ok=true (Fresh sequences, current conditions simulated safe, guard clear, every payout bound to its reservation and every envelope bound to the validated plan — operator may sign each envelope once via the one-time authorization, then settleWithLedgerProof(reservationId, hash, {network}).)
- UNKNOWN: safeToRetry=false — ledger lookup errored/timed out after submission; the transaction may have landed; reissue attempted: false
- Tx: `19afc7f494e4c65fc58a47ac1b27ade957a644f520d3265cafaf2f85dcf0e043` ledger 6431138 successful=true memo `je-s3-my2liqi1` — https://stellar.expert/explorer/testnet/tx/19afc7f494e4c65fc58a47ac1b27ade957a644f520d3265cafaf2f85dcf0e043
- Dual-source settlement: settled=true label=DUAL_SOURCE_AGREE sources=sdf-testnet+tatum-testnet
- Ledger memo count: total=1 successful=1 failed=0

### Stage 4 — RECOVERY: missing-trustline failure -> diagnosis -> recovery plan -> corrected payment settles once

- Fault injection: operator deliberately bypassed the DO NOT SIGN gate with the disposable testnet key to create a real on-chain failure; labelled bypass, not a product path
- Payout: 10 PRST:GBU57HHRSEOA3OTAVHLP6XCEACY2F23ESYGHB5CZT5NFUYSQSN4R4RW3 memo `je-s4-my2liqi1` key `judge-e2e-s4-my2liqi1`
- Preflight: **WILL FAIL** ["op_no_trust","signer_threshold_met","sender_funded"]
- Diagnosis: failed {"op_no_trust":1}; plan: recipient_adds_trustline -> sender_reissues_payments
- Failed tx: `8e17731350e2924e974d243015454ec1b416455b58a807ee6e6c27c14be129e1` ledger 6431141 successful=false memo `je-s4-my2liqi1` — https://stellar.expert/explorer/testnet/tx/8e17731350e2924e974d243015454ec1b416455b58a807ee6e6c27c14be129e1
- Trustline tx: `8130c464112bc81fb41038739bb46d936b835405b928fa0edfd6c8d26a35059a` ledger 6431142 successful=true memo `null` — https://stellar.expert/explorer/testnet/tx/8130c464112bc81fb41038739bb46d936b835405b928fa0edfd6c8d26a35059a
- Corrected tx: `46fe33e71b9956fdca8c9889c47d277fb61868ffa0a7be5aed25fb6cf07d964a` ledger 6431143 successful=true memo `je-s4-my2liqi1` — https://stellar.expert/explorer/testnet/tx/46fe33e71b9956fdca8c9889c47d277fb61868ffa0a7be5aed25fb6cf07d964a
- Dual-source settlement: settled=true label=DUAL_SOURCE_AGREE sources=sdf-testnet+tatum-testnet
- Ledger memo count: total=2 successful=1 failed=1

## Checks

- PASS friendbot funded sender — GBCHFRBT27YI73OPLCNHWVBBVK7JCDR6OWDX33QE6QP7TKN2FIRXBT2A xlm=10000
- PASS friendbot funded destination — GBULZK5P4XREBMRAJ3EI2D2BQUIMAJUWFOJ3QSWI3D2PNZOAKUOZNLAP xlm=10000
- PASS friendbot funded issuer (PRST test asset) — GBU57HHRSEOA3OTAVHLP6XCEACY2F23ESYGHB5CZT5NFUYSQSN4R4RW3 xlm=10000
- PASS friendbot funded destination without trustline — GC7E4NAYH2OSR26IZ6GXQJ4J7IOZKKJKCXY5WCRQZGROLCESSPMBRVVQ xlm=10000
- PASS setup trustline settled — hash=799bb20f3316075f234838271ee3cad924a61b36ccb28c46d9cfb11945bd7e03 ledger=6431132
- PASS setup PRST funding settled — hash=27ff6e7a52536a37be6f1a790da99ad1ab7915462deed0e4dc505a974855c901 ledger=6431133
- PASS stage1 preflight GO + reserved + gate READY + signed — hash=064a80e597de1fa6882f0b7ab33f10ba7681e77314f1f99e92f88c665919fa4a
- PASS stage1 settled on ledger + dual-source (SDF+Tatum) settlement proof — hash=064a80e597de1fa6882f0b7ab33f10ba7681e77314f1f99e92f88c665919fa4a ledger=6431135 label=DUAL_SOURCE_AGREE
- PASS stage2 duplicate reserve (same idempotency key) rejected — Reservation refused for GBULZK5P4XREBMRAJ3EI2D2BQUIMAJUWFOJ3QSWI3D2PNZOAKUOZNLAP (Already settled (tx 064a80e597de1fa6882f0b7ab33f10ba7681e77314f1f99e92f88c665919fa4a) under this idempotency key; sending again would double-pay.); rolled back 0 reservation(s) from this call.
- PASS stage2 duplicate submission refused by tracker — duplicate submission refused: already CONFIRMED; one payout, one submission
- PASS stage2 exactly one payment on ledger for stage1 memo/key — {"memo":"je-s1-my2liqi1","totalTransactionsWithMemo":1,"successfulTransactionsWithMemo":1,"failedTransactionsWithMemo":0,"hashes":["064a80e597de1fa6882f0b7ab33f10ba7681e77314f1f99e92f88c665919fa4a"]}
- PASS stage3 preflight GO + gate READY + signed — hash=19afc7f494e4c65fc58a47ac1b27ade957a644f520d3265cafaf2f85dcf0e043
- PASS stage3 UNKNOWN after lost response, never safe to reissue — ledger lookup errored/timed out after submission; the transaction may have landed
- PASS stage3 UNKNOWN->CONFIRMED by dual-source hash investigation, settled, no duplicate — hash=19afc7f494e4c65fc58a47ac1b27ade957a644f520d3265cafaf2f85dcf0e043 ledger=6431138 memoCount={"memo":"je-s3-my2liqi1","totalTransactionsWithMemo":1,"successfulTransactionsWithMemo":1,"failedTransactionsWithMemo":0,"hashes":["19afc7f494e4c65fc58a47ac1b27ade957a644f520d3265cafaf2f85dcf0e043"]}
- PASS stage4 preflight predicts WILL FAIL (missing trustline) — ["op_no_trust","signer_threshold_met","sender_funded"]
- PASS stage4 final gate DO NOT SIGN + wallet adapter refuses — simulation=[{"step":1,"action":"sender_reissues_payments","predicted":"would_fail_atomically"}]
- PASS stage4 payment failed on-chain op_no_trust, tracker FAILED — hash=8e17731350e2924e974d243015454ec1b416455b58a807ee6e6c27c14be129e1 ledger=6431141
- PASS stage4 recovery plan: trustline step + reissue step, both unsigned XDR — recipient_adds_trustline,sender_reissues_payments
- PASS stage4 corrected plan reserved (same key after FAILED proof) + gate READY — gate=Fresh sequences, current conditions simulated safe, guard clear, every payout bound to its reservation and every envelope bound to the validated plan — operator may sign each envelope once via the one-time authorization, then settleWithLedgerProof(reservationId, hash, {network}).
- PASS stage4 recovery settles exactly once (1 failed + 1 successful, dual-source proof) — hash=46fe33e71b9956fdca8c9889c47d277fb61868ffa0a7be5aed25fb6cf07d964a ledger=6431143 destPRST=10

## Limits

- Operator-run only: no external operator, customer, or adoption proven; external pilot count remains 0. Not production-ready, not mainnet.
- Testnet only: friendbot XLM/PRST have no value; mainnet fees/congestion not represented.
- Lost-response stage is a labelled simulation: the submit really lands, only the response is discarded. Recovery failure is a labelled operator gate-bypass fault injection.
- Settlement in every stage required dual-source agreement (SDF + Tatum testnet); disagreement would have left the reservation UNKNOWN/unsettled (see docs/DUAL-HORIZON-LIVE-20261225.md).
- One run, four stages, small amounts, single-host file guard. Judge refetch proves the recorded transactions exist with the recorded fields; duplicate/UNKNOWN/gate refusals are recorded operator evidence, not independently witnessed.

Machine-readable evidence: `docs/judge-testnet-e2e-evidence.json`. Reproduce (new disposable accounts, overwrites evidence): `node scripts/judge-testnet-e2e.mjs`.

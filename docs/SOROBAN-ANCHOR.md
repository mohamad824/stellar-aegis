# Soroban evidence anchor — Stellar Aegis (testnet)

A small Soroban contract that anchors an Aegis evidence hash on-chain:
first-write-wins, one authorized submitter, duplicate hashes rejected.
Source: [`contracts/aegis-anchor/`](../contracts/aegis-anchor/) (Rust,
soroban-sdk 26). Deploy/anchor script:
[`scripts/deploy-aegis-anchor.mjs`](../scripts/deploy-aegis-anchor.mjs).
This supersedes the earlier no-deploy decision in
[`SOROBAN-DECISION.md`](SOROBAN-DECISION.md).

## Deployment (Stellar TESTNET only — not mainnet)

Deployed 2026-12-24T21:55:04Z (25 Dec 2026 04:55 WIB) with an ephemeral,
Friendbot-funded deployer keypair generated in memory; the secret was
never printed, stored, or committed.

| Item | Value |
|---|---|
| Contract ID | `CCXOM627Y7ZQSOPPMMUPNAVW5TVWOFBTSSUKFAM2R3U37BSEKHLV7XHI` |
| Authorized submitter / deployer | `GB2F2B6LNFH4DV4B6JK6YXQ4PZVTXJBAM7T2KAN3PZ4GMIFCRIYOKHR3` |
| Wasm hash (sha256 of built wasm, 18,010 bytes) | `effc765ee30e43eec5dcf7c3a9195d3734a0cb77b8f33b42df16602fb28ba961` |
| Friendbot funding tx | `c7ee85904d9d30ef151ab78b8028fda161169a86ea27abb8365ab50a3774c10b` |
| Upload wasm tx (ledger 6425127) | `1a136f0711f1cfa6656f03ed0dedc0df7bf9cbc865b75a524c7faa94cb63eb96` |
| Create contract tx (ledger 6425128) | `d944d7d055e517f4b6c307ae1c2c632b38a57eaaa6632b464cd1d3ce5dd38193` |
| Anchor tx (ledger 6425129) | `18f36595457f6452d15da366ab0d2b16f2799a541c6681b66008f48903ce2e4c` |
| Anchored evidence hash | `39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467` |
| Evidence source | `chain.head` of [`TESTNET-EVIDENCE-10.json`](TESTNET-EVIDENCE-10.json) (head of the 10-scenario evidence hash-chain) |
| Network context stored | `testnet` (Symbol) |
| Record index / count after anchor | `0` / `1` |

Explorer: https://stellar.expert/explorer/testnet/contract/CCXOM627Y7ZQSOPPMMUPNAVW5TVWOFBTSSUKFAM2R3U37BSEKHLV7XHI
Anchor tx: https://stellar.expert/explorer/testnet/tx/18f36595457f6452d15da366ab0d2b16f2799a541c6681b66008f48903ce2e4c

## Contract interface

- `__constructor(submitter)` — sets the single authorized submitter.
- `anchor(submitter, evidence_hash: BytesN<32>, network: Symbol) -> AnchorRecord`
  — `submitter.require_auth()` and must equal the authorized submitter;
  rejects the all-zero hash (`InvalidHash`, code 3), unauthorized callers
  (`Unauthorized`, code 1), and already-anchored hashes
  (`AlreadyAnchored`, code 2). Emits event topics `("anchor", evidence_hash)`
  with data `{submitter, network, index}`.
- `get(evidence_hash) -> Option<AnchorRecord>` — record fields:
  `evidence_hash`, `network`, `submitter`, `index`, `ledger`, `timestamp`.
- `has(evidence_hash) -> bool`, `count() -> u64`, `submitter() -> Address`.
- `set_submitter(current, new_submitter)` — rotation, current submitter
  must authorize; emits `("rotate",)` event.

Records live in persistent storage; TTL is extended (~30 days of ledgers)
on write and on `get`.

## Tests and build

```sh
cd contracts/aegis-anchor
PATH=$HOME/.cargo/bin:$PATH cargo test            # 8 unit tests
PATH=$HOME/.cargo/bin:$PATH cargo build --release --target wasm32v1-none
```

Unit tests cover: anchor + get/count/has + event topics, duplicate
rejection with record unchanged, unauthorized submitter, missing
authorization (`require_auth` actually gates), zero-hash rejection,
sequential indexes, submitter rotation, and ScVal round-trip of the
record. Result at deployment: **8 passed, 0 failed**.

## Reproduce the deployment

```sh
# from repo root, after building the wasm above
node scripts/deploy-aegis-anchor.mjs
```

With no environment set, the script generates an ephemeral keypair,
funds it via Friendbot, uploads the wasm, creates a fresh contract
instance, anchors `chain.head` from `docs/TESTNET-EVIDENCE-10.json`,
then verifies `get`/`count` over RPC simulation and checks that a
duplicate anchor is rejected in simulation. It prints a JSON summary of
public data only and exits non-zero if verification fails. Optional env:
`AEGIS_ANCHOR_SECRET` (use your own funded testnet account as
deployer/submitter), `AEGIS_ANCHOR_WASM`, `AEGIS_EVIDENCE_HASH`,
`AEGIS_NETWORK_CONTEXT`, `AEGIS_RPC_URL`. The network passphrase is
pinned to testnet in code; the script cannot target mainnet.

## Verify independently (no trust in this repo)

1. Open the anchor tx on stellar.expert (link above) or Horizon:
   `https://horizon-testnet.stellar.org/transactions/18f36595457f6452d15da366ab0d2b16f2799a541c6681b66008f48903ce2e4c`
   — `successful: true`, ledger 6425129.
2. Read the record back over Soroban RPC simulation (read-only, any
   funded testnet source account works; this was verified from an
   unrelated account in the evidence document):

   ```js
   import { Contract, TransactionBuilder, Networks, rpc, scValToNative, xdr }
     from '@stellar/stellar-sdk';
   const s = new rpc.Server('https://soroban-testnet.stellar.org');
   const c = new Contract('CCXOM627Y7ZQSOPPMMUPNAVW5TVWOFBTSSUKFAM2R3U37BSEKHLV7XHI');
   const hash = xdr.ScVal.scvBytes(Buffer.from(
     '39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467', 'hex'));
   const acct = await s.getAccount('<any funded testnet G...>');
   const tx = new TransactionBuilder(acct, { fee: '100000', networkPassphrase: Networks.TESTNET })
     .addOperation(c.call('get', hash)).setTimeout(60).build();
   const sim = await s.simulateTransaction(tx);
   console.log(scValToNative(sim.result.retval));
   // -> { evidence_hash: <bytes>, index: 0n, ledger: 6425129,
   //      network: 'testnet', submitter: 'GB2F2B6L...', timestamp: 1798149304n }
   ```

   `count()` returns `1`, `has(hash)` returns `true`,
   `submitter()` returns the deployer above.
3. Confirm the anchored hash matches the evidence: `chain.head` (and
   `summary.head`, `chainVerification.head`) in
   `docs/TESTNET-EVIDENCE-10.json` is exactly the anchored hash, and the
   chain in that file can be re-verified with the repo's standalone
   verifier. The anchor tx also emitted a contract event with topics
   `("anchor", <evidence hash bytes>)` at ledger 6425129 (RPC `getEvents`).

## Honest limits

- **Testnet only.** Nothing here is on mainnet, and testnet state can be
  reset by the network; this is a proof of mechanism, not a production
  registry.
- **This instance is effectively frozen at one anchor.** The deployer
  secret was ephemeral and discarded, so nobody can anchor further
  hashes or rotate the submitter on this contract ID. That is deliberate
  for a one-shot evidence commitment; a live registry would use a
  retained operator key via `AEGIS_ANCHOR_SECRET` and get a new
  contract ID from the same script.
- **An anchor proves commitment, not correctness.** It shows this exact
  hash was committed by the authorized submitter no later than ledger
  6425129. It does not prove the underlying evidence is true — that
  still rests on the hash-chain, the standalone verifier, and the
  Horizon ledger evidence the chain references.
- **The network label is submitter-asserted.** `network: "testnet"` is a
  Symbol the submitter passes; the contract does not validate it against
  the actual network.
- **Single authorized submitter** is a centralization point by design
  (operator-signed anchoring); there is no multisig, no upgrade
  function, and no way to delete or amend a record.
- **Rent/TTL:** persistent entries whose TTL lapses are archived (and
  restorable), not deleted; `get` extends TTL when read, but an
  untouched record can eventually need restoration before it reads.
- **Not audited.** Small surface, unit-tested, but no external audit.
  Wasm hash above matches `sha256sum` of the locally built artifact
  (soroban-sdk 26.1.1, `wasm32v1-none`); bit-for-bit rebuilds depend on
  the exact toolchain.

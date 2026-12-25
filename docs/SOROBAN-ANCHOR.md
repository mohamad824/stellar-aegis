# Soroban evidence anchor — Stellar Praesidium (testnet)

<!-- docs-consistency: v1
status: current
commit: 2480274
timestamp: 2026-12-25T01:40:23Z
reproduction: deploy/anchor script and verification steps in body; evidence docs/TESTNET-EVIDENCE-10.json
result: testnet anchor live; deployment/invocation/verification recorded in body
validation: operator-run
-->

A small Soroban contract that anchors an Praesidium evidence hash on-chain:
first-write-wins, one authorized submitter, duplicate hashes rejected.
Source: [`contracts/aegis-anchor/`](../contracts/aegis-anchor/) (Rust,
soroban-sdk 30.1.0). Deploy/anchor script:
[`scripts/deploy-aegis-anchor.mjs`](../scripts/deploy-aegis-anchor.mjs).
This supersedes the earlier no-deploy decision in
[`SOROBAN-DECISION.md`](SOROBAN-DECISION.md).

## Deployment (Stellar TESTNET only — not mainnet)

Deployed 2026-12-25T00:54:14Z (25 Dec 2026 04:55 WIB) with an ephemeral,
Friendbot-funded deployer keypair generated in memory; the secret was
never printed, stored, or committed.

| Item | Value |
|---|---|
| Contract ID | `CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB` |
| Authorized submitter / deployer | `GBLBBXENHRLQ4PPEZUF6M6QQVST2YHBIWM53M6EFIWHC7HDKGAEV2MEY` |
| Wasm hash (sha256 of built wasm, 6,284 bytes) | `5b4ceb76240614238609c9681502ce92b7adb0cb4d949521767e0681ce908fd0` |
| Friendbot funding tx | `e254e0c02d796a263afeee8c7e307c94b34862fef4ca6de4e7f51b5b76cf1d40` |
| Upload wasm tx (ledger 6427277) | `de62e05b39b6d3e422da4aadfe35649ccef3eb174783d4ca3461754c3bb5d735` |
| Create contract tx (ledger 6427278) | `a404b7455486edb638419da234b1f81098dbc2d95cebea7f0f546c3c7b512bff` |
| Anchor tx (ledger 6427279) | `721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44` |
| Anchored evidence hash | `39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467` |
| Evidence source | `chain.head` of [`TESTNET-EVIDENCE-10.json`](TESTNET-EVIDENCE-10.json) (head of the 10-scenario evidence hash-chain) |
| Network context stored | `testnet` (Symbol) |
| Record index / count after anchor | `0` / `1` |

Explorer: https://stellar.expert/explorer/testnet/contract/CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB
Anchor tx: https://stellar.expert/explorer/testnet/tx/721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44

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
stellar contract build   # stellar-cli 30.1.0, required for soroban-sdk 30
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
   `https://horizon-testnet.stellar.org/transactions/721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44`
   — `successful: true`, ledger 6427279.
2. Read the record back over Soroban RPC simulation (read-only, any
   funded testnet source account works; this was verified from an
   unrelated account in the evidence document):

   ```js
   import { Contract, TransactionBuilder, Networks, rpc, scValToNative, xdr }
     from '@stellar/stellar-sdk';
   const s = new rpc.Server('https://soroban-testnet.stellar.org');
   const c = new Contract('CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB');
   const hash = xdr.ScVal.scvBytes(Buffer.from(
     '39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467', 'hex'));
   const acct = await s.getAccount('<any funded testnet G...>');
   const tx = new TransactionBuilder(acct, { fee: '100000', networkPassphrase: Networks.TESTNET })
     .addOperation(c.call('get', hash)).setTimeout(60).build();
   const sim = await s.simulateTransaction(tx);
   console.log(scValToNative(sim.result.retval));
   // -> { evidence_hash: <bytes>, index: 0n, ledger: 6427279,
   //      network: 'testnet', submitter: 'GBLBBXEN...', timestamp: 1798160054n }
   ```

   `count()` returns `1`, `has(hash)` returns `true`,
   `submitter()` returns the deployer above.
3. Confirm the anchored hash matches the evidence: `chain.head` (and
   `summary.head`, `chainVerification.head`) in
   `docs/TESTNET-EVIDENCE-10.json` is exactly the anchored hash, and the
   chain in that file can be re-verified with the repo's standalone
   verifier. The anchor tx also emitted a contract event with topics
   `("anchor", <evidence hash bytes>)` at ledger 6427279 (RPC `getEvents`).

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
  6427279. It does not prove the underlying evidence is true — that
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
  (soroban-sdk 30.1.0, `wasm32v1-none`); bit-for-bit rebuilds depend on
  the exact toolchain.

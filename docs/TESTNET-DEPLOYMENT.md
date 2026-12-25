# Testnet deployment — Soroban evidence anchor

<!-- docs-consistency: v1
status: current
commit: 2480274
timestamp: 2026-12-25T01:40:23Z
reproduction: deployment, invocation and verification steps recorded in body
result: Soroban evidence anchor deployed on Stellar testnet only (body); not mainnet
validation: operator-run
-->

Stellar Praesidium anchors one evidence hash in a small Soroban contract on
**Stellar testnet only** (not mainnet): first-write-wins, one authorized
submitter, duplicate hashes rejected. Source:
[`contracts/aegis-anchor/`](../contracts/aegis-anchor/) (Rust,
soroban-sdk 30.1.0). Contract/interface detail and honest limits:
[`SOROBAN-ANCHOR.md`](SOROBAN-ANCHOR.md).

This document separates the three things that are often conflated:

1. **Deployment** — uploading the wasm and creating the contract
   instance (done once, 2026-12-25; §1).
2. **Invocation** — calling `anchor(...)` on that instance (done once;
   §2). No further invocation is possible on this instance (§5).
3. **Verification** — reading the deployment, invocation, and stored
   record back, read-only, with no keys and no trust in this repo (§3).
   This is the only step a judge or reviewer needs to run.

## Reference (pinned)

| Item | Value |
|---|---|
| Network | Stellar testnet (`Test SDF Network ; September 2015`) |
| Contract ID | `CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB` |
| Authorized submitter / deployer | `GBLBBXENHRLQ4PPEZUF6M6QQVST2YHBIWM53M6EFIWHC7HDKGAEV2MEY` |
| Anchored evidence hash | `39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467` |
| Evidence source | `chain.head` of [`TESTNET-EVIDENCE-10.json`](TESTNET-EVIDENCE-10.json) (head of the 10-scenario evidence hash-chain) |
| Record | index `0`, network label `testnet`, ledger `6427279`, timestamp `1798160054` |
| Wasm | 6,284 bytes, sha256 `5b4ceb76240614238609c9681502ce92b7adb0cb4d949521767e0681ce908fd0` |

Explorer:

- Contract: https://stellar.expert/explorer/testnet/contract/CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB
- Anchor tx: https://stellar.expert/explorer/testnet/tx/721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44
- Ledger 6427279: https://stellar.expert/explorer/testnet/ledger/6427279
- Horizon anchor tx: https://horizon-testnet.stellar.org/transactions/721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44

## 1. Deployment (already done — do not re-run to "verify")

Deployed 2026-12-25T00:54Z (25 Dec 2026 07:54 WIB) with an
ephemeral, Friendbot-funded deployer keypair generated in memory; the
secret was never printed, stored, or committed, and was discarded.

| Step | Tx | Ledger | Explorer |
|---|---|---|---|
| Friendbot funding of deployer | `e254e0c02d796a263afeee8c7e307c94b34862fef4ca6de4e7f51b5b76cf1d40` | 6427276 | https://stellar.expert/explorer/testnet/tx/e254e0c02d796a263afeee8c7e307c94b34862fef4ca6de4e7f51b5b76cf1d40 |
| Upload wasm | `de62e05b39b6d3e422da4aadfe35649ccef3eb174783d4ca3461754c3bb5d735` | 6427277 | https://stellar.expert/explorer/testnet/tx/de62e05b39b6d3e422da4aadfe35649ccef3eb174783d4ca3461754c3bb5d735 |
| Create contract (`__constructor(submitter)`) | `a404b7455486edb638419da234b1f81098dbc2d95cebea7f0f546c3c7b512bff` | 6427278 | https://stellar.expert/explorer/testnet/tx/a404b7455486edb638419da234b1f81098dbc2d95cebea7f0f546c3c7b512bff |

Fees charged (stroops, from Horizon): upload `4,922,065`,
create `26,803`. The locally built wasm
(`contracts/aegis-anchor/target/wasm32v1-none/release/aegis_anchor.wasm`)
hashes to the wasm hash in the reference table above
(`sha256sum` — re-checked 25 Dec 2026); bit-for-bit rebuilds depend on
the exact toolchain (soroban-sdk 30.1.0, `wasm32v1-none`).

Contract interface: `anchor(submitter, evidence_hash, network)`,
`get(evidence_hash)`, `has(evidence_hash)`, `count()`, `submitter()`,
`set_submitter(current, new_submitter)`. Errors: `Unauthorized` (1),
`AlreadyAnchored` (2), `InvalidHash` (3, all-zero hash). 8 Rust unit
tests cover anchor/get/count/has/event, duplicate rejection, unauthorized
and unauthenticated callers, zero hash, sequential indexes, rotation,
and record round-trip:

```sh
cd contracts/aegis-anchor
PATH=$HOME/.cargo/bin:$PATH cargo test   # 8 passed, 0 failed at deployment
```

## 2. Invocation (already done — exactly one anchor)

| Item | Value |
|---|---|
| Call | `anchor(GBLBBXENHRLQ4PPEZUF6M6QQVST2YHBIWM53M6EFIWHC7HDKGAEV2MEY, 39acb1c4…29467, "testnet")` |
| Anchor tx | `721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44` |
| Ledger / time | `6427279` / 2026-12-25T00:54:14Z |
| Fee charged | `44,661` stroops |
| Result | record index `0`; event topics `("anchor", <evidence hash bytes>)`, data `{submitter, network, index}` |
| Count after | `1` |

Horizon: https://horizon-testnet.stellar.org/transactions/721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44
(`successful: true`, ledger 6427279, source = authorized submitter).

## 3. Verification (read-only — run this)

No keys, no signing, no submission. One command checks deployment,
invocation, and the stored record against the pinned reference:

```sh
npm ci   # once
scripts/verify-testnet-anchor.sh          # live check
scripts/verify-testnet-anchor.sh --json   # machine-readable
scripts/verify-testnet-anchor.sh --offline
```

Exit codes: `0` VERIFIED (live data matches exactly), `1` MISMATCH (a
reachable endpoint disagrees), `2` UNVERIFIED (network unreachable or
`--offline`; never reported as verified).

What it checks, in order:

1. Local: anchored hash == `chain.head` in
   `docs/TESTNET-EVIDENCE-10.json`.
2. Horizon (`https://horizon-testnet.stellar.org`): upload, create, and
   anchor transactions are `successful: true` at ledgers
   6427277/6427278/6427279 from the authorized submitter.
3. Soroban RPC (`https://soroban-testnet.stellar.org`): `getNetwork`
   passphrase is the testnet passphrase, `getHealth` is healthy,
   `getTransaction(anchorTx)` is `SUCCESS` at ledger 6427279.
4. Contract reads by simulation (no tx sent): `get(anchoredHash)`
   returns exactly the record in the reference table, `count() >= 1`,
   `has(anchoredHash) == true`, `submitter()` is the deployer above.
5. Duplicate rejection by simulation only: re-`anchor` of the same hash
   errors with `Error(Contract, #2)` (`AlreadyAnchored`). The simulated
   transaction is never signed or sent.

Live result when this document was written (25 Dec 2026, WIB):
**VERIFIED**, all 12 checks ok, `count=1`, RPC healthy. Re-run the
script for the current state; testnet state can be reset by the network,
in which case the script reports UNVERIFIED/MISMATCH, not a stale pass.

Manual equivalent, no repo code: open the explorer/Horizon links above,
then read `get`/`count`/`has`/`submitter` over RPC simulation with any
funded testnet source account (snippet in
[`SOROBAN-ANCHOR.md`](SOROBAN-ANCHOR.md) §"Verify independently").

## 4. Deploying a new instance (optional; not needed to verify)

```sh
scripts/deploy-testnet.sh                 # dry run: plan only, no tx
scripts/deploy-testnet.sh --verify-only   # = verify script above
scripts/deploy-testnet.sh --build --execute
```

`--execute` wraps
[`scripts/deploy-aegis-anchor.mjs`](../scripts/deploy-aegis-anchor.mjs):
deployment (upload wasm + create contract), invocation (anchor
`chain.head` of `docs/TESTNET-EVIDENCE-10.json`, or
`AEGIS_EVIDENCE_HASH`), then verification (`get`/`count` read-back +
duplicate rejected in simulation), printing a JSON summary of public
data only. It creates a **new contract ID** and does not modify the
instance in this document. The network passphrase is pinned to testnet
in code; it cannot target mainnet. Without `AEGIS_ANCHOR_SECRET` the
deployer is ephemeral and Friendbot-funded, and its secret is discarded
— the new instance is then frozen after one anchor, like this one. Set
`AEGIS_ANCHOR_SECRET` to your own funded testnet account only if you
want a live registry you can keep anchoring to (and protect that key;
it is the single authorized submitter).

## 5. Honest limits

- **Testnet only.** Nothing here is on mainnet; testnet state can be
  reset. This is a proof of mechanism, not a production registry.
- **This instance is frozen at one anchor.** The deployer secret was
  ephemeral and discarded, so nobody can anchor further hashes or
  rotate the submitter on this contract ID. Deliberate for a one-shot
  evidence commitment.
- **An anchor proves commitment, not correctness.** It shows this exact
  hash was committed by the authorized submitter no later than ledger
  6427279. Whether the underlying evidence is true rests on the
  hash-chain, the standalone verifier, and the Horizon ledger evidence
  the chain references.
- **The network label is submitter-asserted** (`"testnet"` Symbol); the
  contract does not validate it against the actual network. The
  passphrase check in §3 is what ties this deployment to testnet.
- **Single authorized submitter** is a centralization point by design;
  no multisig, no upgrade function, no delete/amend.
- **Rent/TTL:** persistent entries whose TTL lapses are archived (and
  restorable), not deleted; `get` extends TTL when read.
- **Not audited.** Small surface, unit-tested, no external audit.
  Pilot 0, independent reviewer 0, traction 0.

# aegis-anchor

Soroban evidence-hash anchor for Stellar Aegis: first-write-wins
registry of 32-byte evidence hashes with a network-context label, one
authorized submitter (`require_auth`), duplicates rejected, `anchor`
event emission, `get`/`has`/`count` reads, submitter rotation.

```sh
PATH=$HOME/.cargo/bin:$PATH cargo test
PATH=$HOME/.cargo/bin:$PATH cargo build --release --target wasm32v1-none
```

Deployed on Stellar testnet as
`CCXOM627Y7ZQSOPPMMUPNAVW5TVWOFBTSSUKFAM2R3U37BSEKHLV7XHI` — see
[`../../docs/SOROBAN-ANCHOR.md`](../../docs/SOROBAN-ANCHOR.md) for tx
hashes, independent verification, reproduction
(`scripts/deploy-aegis-anchor.mjs`), and honest limits.

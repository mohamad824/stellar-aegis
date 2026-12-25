# aegis-anchor

Soroban evidence-hash anchor for Stellar Praesidium: first-write-wins
registry of 32-byte evidence hashes with a network-context label, one
authorized submitter (`require_auth`), duplicates rejected, `anchor`
event emission, `get`/`has`/`count` reads, submitter rotation.

```sh
PATH=$HOME/.cargo/bin:$PATH cargo test
PATH=$HOME/.cargo/bin:$PATH cargo build --release --target wasm32v1-none
```

Deployed on Stellar testnet as
`CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB` — see
[`../../docs/SOROBAN-ANCHOR.md`](../../docs/SOROBAN-ANCHOR.md) for tx
hashes, independent verification, reproduction
(`scripts/deploy-aegis-anchor.mjs`), and honest limits.

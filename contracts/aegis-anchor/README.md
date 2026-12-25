# aegis-anchor — Continuous Evidence Registry (v2)

Soroban append-only evidence-hash registry for Stellar Praesidium:
first-write-wins records of 32-byte evidence hashes with a
network-context label, monotonic indexes across authorizer rotations,
and public verification reads.

Roles:

- **Admin** — rotates the authorizer (`rotate_authorizer`), hands over
  the admin role (`transfer_admin`). Cannot anchor unless also the
  current authorizer.
- **Authorizer** (legacy name: submitter) — the only address that may
  append entries (`anchor`, `require_auth`). Cannot rotate itself.

At construction the single `submitter` argument is both admin and
initial authorizer (v1-compatible constructor); split the roles with
`rotate_authorizer` afterwards.

Interface:

- Writes: `anchor(submitter, evidence_hash, network)`,
  `rotate_authorizer(admin, new_authorizer)`,
  `transfer_admin(admin, new_admin)`, and legacy
  `set_submitter(current, new_submitter)` (now admin-only; see
  `src/lib.rs` module docs for the exact backward-compatibility rules).
- Public reads (no authorization): `get`, `get_by_index`, `has`,
  `count`, `admin`, `authorizer`, `submitter` (legacy alias),
  `version` (= 2).
- Errors: `1 Unauthorized`, `2 AlreadyAnchored` (duplicate/replay),
  `3 InvalidHash` (all-zero hash) — unchanged from v1.
- Events: `("anchor", evidence_hash)`, `("rotate_authorizer",)`,
  `("transfer_admin",)`, legacy `("rotate",)`.

```sh
PATH=$HOME/.cargo/bin:$PATH cargo test   # 12 unit tests
stellar contract build   # stellar-cli 30.1.0, required for soroban-sdk 30
```

The v1 anchor remains deployed on Stellar testnet as
`CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB`
(see [`../../docs/SOROBAN-ANCHOR.md`](../../docs/SOROBAN-ANCHOR.md)).
The v2 Continuous Evidence Registry deployment, lifecycle proof
(anchor → rotate → append → rejection proofs), and independent
verification are documented in
[`../../docs/CONTINUOUS-EVIDENCE-REGISTRY.md`](../../docs/CONTINUOUS-EVIDENCE-REGISTRY.md)
with machine-readable record
[`../../docs/evidence-registry-testnet.json`](../../docs/evidence-registry-testnet.json).
Reproduce with `node scripts/deploy-aegis-anchor.mjs --write-evidence`
(testnet only, ephemeral Friendbot-funded keys by default); verify
read-only with `scripts/verify-testnet-anchor.sh --registry`.

# Continuous Evidence Registry — Stellar Praesidium (testnet)

<!-- docs-consistency: v1
status: historical
commit: 958609f
timestamp: 2026-12-25
reproduction: bash scripts/verify-testnet-anchor.sh --registry
result: contract 12/12, testnet registry rotation+append verified
validation: operator-run
historical-reason: dated operator-run report (25 Dec 2026, base 958609f); kept as evidence
-->

The Continuous Evidence Registry is `aegis-anchor` v2: a Soroban
append-only registry of 32-byte evidence hashes (e.g. successive heads
of a Praesidium evidence hash-chain) with admin-governed authorization
rotation and public verification reads. It supersedes the v1
single-submitter anchor for new deployments; the v1 contract and its
record remain live and readable (see
[`SOROBAN-ANCHOR.md`](SOROBAN-ANCHOR.md)). Source:
[`contracts/aegis-anchor/`](../contracts/aegis-anchor/) (Rust,
soroban-sdk 30). Machine-readable deployment record:
[`evidence-registry-testnet.json`](evidence-registry-testnet.json).

**Testnet only — nothing here is on mainnet.** An anchor proves that a
hash was committed at a ledger by the then-authorized authorizer; it
does not prove the evidence behind the hash is correct.

## Roles and rules

- **Admin** — governs authorization: `rotate_authorizer(admin,
  new_authorizer)` and `transfer_admin(admin, new_admin)`, both
  `require_auth` + admin check. The admin cannot append unless it is
  also the current authorizer.
- **Authorizer** (legacy name: submitter) — the single address allowed
  to append via `anchor(submitter, evidence_hash, network)`
  (`require_auth` + authorizer check). It cannot rotate itself or
  anyone else, so a compromised/retired operational key cannot
  entrench itself; the admin rotates it away.
- Construction takes one `submitter` argument, which becomes both the
  first admin and first authorizer. Splitting roles is then an
  explicit, on-chain, event-emitting admin act.
- Appending is continuous across rotations: `index` is 0-based,
  monotonic for the life of the registry, never reused or reset.
  Records are first-write-wins and immutable.
- Duplicate/replayed hashes are rejected forever, by anyone, including
  after rotation (`AlreadyAnchored`, error code 2). Unauthorized
  appends — strangers, former authorizers, a non-authorizer admin —
  are rejected (`Unauthorized`, code 1). The all-zero hash is rejected
  (`InvalidHash`, code 3).
- Public reads need no authorization: `get(evidence_hash)`,
  `get_by_index(index)`, `has(evidence_hash)`, `count()`, `admin()`,
  `authorizer()`, `submitter()` (legacy alias), `version()` (= 2).
  `count()` + `get_by_index(0..count)` lets anyone enumerate the whole
  registry in append order without trusting an indexer.
- Events: `("anchor", evidence_hash)` with `{submitter, network,
  index}`; `("rotate_authorizer",)` with `{admin,
  previous_authorizer, new_authorizer}`; `("transfer_admin",)` with
  `{previous_admin, new_admin}`; legacy `("rotate",)`.

## Backward compatibility with v1

- Constructor signature unchanged: `__constructor(submitter)`.
- `anchor` / `get` / `has` / `count` / `submitter` signatures, the
  `AnchorRecord` shape (`evidence_hash`, `network`, `submitter`,
  `index`, `ledger`, `timestamp`), the anchor event, and error codes
  1/2/3 are unchanged; v1 clients decode v2 records unchanged.
- `set_submitter(current, new_submitter)` is retained wire-compatibly
  (including the legacy `("rotate",)` event) but its authority is
  deliberately narrowed: `current` must be the **admin**. Where admin
  and authorizer are still the same address (v1-style deployment) this
  is indistinguishable from v1; after the roles split, a non-admin
  authorizer can no longer rotate authorization — the v1 weakness v2
  removes.
- All other v2 surface is additive. v2 is a new contract deployment,
  not an in-place upgrade of the v1 instance; v1 records stay on the
  v1 contract.

## Deployment and lifecycle proof (Stellar TESTNET)

Deployed 2026-12-25T03:00:59.766Z with ephemeral, Friendbot-funded keypairs
generated in memory; secrets were never printed, stored, or committed
and were discarded at process exit. Lifecycle in order: upload wasm →
create contract (admin = initial authorizer) → anchor entry 0 →
`rotate_authorizer` (admin → new authorizer) → anchor entry 1 (new
authorizer) → public reads + rejection proofs + Horizon checks, all
passing (`verified: true` in the JSON record; independently
re-verified read-only, see below).

| Item | Value |
|---|---|
| Contract ID (v2, `version()` = 2) | `CDDVQY3WGY6JFXFZIO6BYKL4J4AFJK2KMYANQCJNUF27WCUONSUOZLD7` |
| Admin (also initial authorizer) | `GCM6TANALRJGBUGXNVU2ZFHSYB5YPN2QWFRWKNOJTTDIX5IZU3SIVO2W` |
| Authorizer after rotation | `GAJUQ44VGTQE2VBEHZOTJMKIFAR53YKUDW3CKWN2TGKJC4PCIN55HRVE` |
| Wasm (sha256, 9853 bytes optimized) | `d6035d2d6f8e18131215023ff54343187011bf95d24118b0d8b39f2421336099` |
| Friendbot funding txs (admin / authorizer) | `8e8c2764fa1a5131279e07d021b2b02ff01a810850b2c079e2297d09caca8498` / `00f986567f5c15f60c4110fce3fc4d81995cde2cf271b0f47144260a672aae33` |
| Upload wasm tx (ledger 6428795) | `6f61b66b020df5350820530cdba871c3519f553147340243edde5e1ab418f0c3` |
| Create contract tx (ledger 6428796) | `f9e0f41385d86febb28f76feaf410d4e0367b8bdb2c15a4d32901009e26cacab` |
| Anchor entry 0 tx (ledger 6428797, by admin/initial authorizer) | `6ce51a48d9dc4980a645d23b25836e710b95b42eca01363642234fa6afc4b096` |
| Entry 0 evidence hash (index 0) | `39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467` |
| Rotate authorizer tx (ledger 6428798, by admin) | `138e5f969979cb79713c63a740fc588ae5d74035c5c79089105368d45e14b68b` |
| Anchor entry 1 tx (ledger 6428799, by new authorizer) | `abe97ce37a39f253a46b2e56ed32b53dd65a571b75c7ffb1b6a61b8d16ca5549` |
| Entry 1 hash (index 1, continuity test entry) | `618a1d098cd769e0678d8d76bce64c6dcfa6e6728c1bcd52e1c0b2eff5d5ea96` |
| Network context stored | `testnet` (Symbol) |
| `count()` after lifecycle | `2` |

Explorer: https://stellar.expert/explorer/testnet/contract/CDDVQY3WGY6JFXFZIO6BYKL4J4AFJK2KMYANQCJNUF27WCUONSUOZLD7
Rotate tx: https://stellar.expert/explorer/testnet/tx/138e5f969979cb79713c63a740fc588ae5d74035c5c79089105368d45e14b68b
Entry 1 tx: https://stellar.expert/explorer/testnet/tx/abe97ce37a39f253a46b2e56ed32b53dd65a571b75c7ffb1b6a61b8d16ca5549


Entry 0 anchors `chain.head` of
[`TESTNET-EVIDENCE-10.json`](TESTNET-EVIDENCE-10.json). Entry 1 is a
registry-continuity test entry appended by the rotated-to authorizer;
its hash is
`sha256("stellar-praesidium/continuous-evidence-registry/v2:<entry0Hash>:entry-1")`
— it proves appending continues across rotation and is **not** new
evidence. Both keys were ephemeral Friendbot-funded keypairs generated
in memory; secrets were never printed or stored and were discarded at
process exit, so this registry instance is a proof artifact, not a
live operational registry (nobody can append to or rotate it further).

Rejection proofs were run by RPC simulation only (never submitted):
the old authorizer anchoring a fresh, never-anchored hash is rejected
with `Unauthorized` (Contract #1); re-anchoring entry 0 or entry 1 by
the current authorizer is rejected with `AlreadyAnchored`
(Contract #2); a non-admin `rotate_authorizer` attempt is rejected
with `Unauthorized` (Contract #1). Simulation assumes authorization,
so these isolate the contract's own checks; `require_auth` gating
itself is covered by unit tests.

## Verify independently (read-only)

```sh
scripts/verify-testnet-anchor.sh --registry          # human-readable
scripts/verify-testnet-anchor.sh --registry --json   # machine-readable
scripts/verify-testnet-anchor.sh                     # legacy v1 anchor
```

Exit codes: `0` VERIFIED, `1` MISMATCH, `2` UNVERIFIED (offline /
unreachable — never reported as PASS). The registry mode checks every
submitted tx on Horizon (successful, ledger, source account), the RPC
network passphrase, public reads (`version`/`admin`/`authorizer`/
`submitter`/`count`/`get`/`get_by_index`/`has` for both entries), and
the simulation-only rejection proofs above. It never signs or submits.

## Reproduce

```sh
cd contracts/aegis-anchor
PATH=$HOME/.cargo/bin:$PATH cargo test                              # 12 tests
stellar contract build   # stellar-cli 30.1.0, required for soroban-sdk 30
cd ../..
node scripts/deploy-aegis-anchor.mjs --write-evidence
```

With no environment set, the deploy script generates ephemeral admin +
authorizer keypairs, funds them via Friendbot, uploads the wasm,
creates a fresh registry, anchors entry 0, rotates the authorizer,
appends entry 1 with the new authorizer, then verifies public reads,
rejection proofs (simulation), and Horizon tx status before writing
`docs/evidence-registry-testnet.json`. Optional env:
`AEGIS_ANCHOR_SECRET` (your own funded testnet admin; the rotated-to
authorizer is still ephemeral, so rotate again from the admin to an
operational key you control), `AEGIS_ANCHOR_WASM`,
`AEGIS_EVIDENCE_HASH`, `AEGIS_EVIDENCE_HASH_2`,
`AEGIS_NETWORK_CONTEXT`, `AEGIS_RPC_URL`, `AEGIS_HORIZON_URL`. The
network passphrase is pinned to testnet in code; the script cannot
target mainnet.

Unit tests (12) cover: anchor + reads + event topics, duplicate
rejection with record unchanged, unauthorized append, missing
authorization (`require_auth` actually gates), zero-hash rejection,
sequential indexes + enumeration, legacy `set_submitter` rotation,
admin rotation with continuous appending (old authorizer rejected,
replay rejected, new authorizer appends at the next index),
non-admin rotation/transfer/legacy-rotation rejection, admin transfer
moving rotation rights only, public reads with no authorization, and
ScVal round-trip of the record.

## Honest limits

- **Testnet only.** Testnet state can be reset by the network; this is
  a proof of mechanism, not a production registry.
- **Ephemeral keys.** The deployed proof instance's admin/authorizer
  secrets were discarded; it cannot be appended to or rotated further.
  A production registry needs a custody decision for the admin key
  (the admin is the root of authorization trust: whoever holds it can
  rotate the authorizer to anyone, though they cannot rewrite or
  delete existing records).
- **Commitment, not correctness.** The registry proves a hash was
  committed at a ledger by the then-authorizer. It says nothing about
  whether the underlying evidence is true, complete, or available.
- **Single authorizer.** Exactly one operational key can append at a
  time; there is no multi-sig/threshold or per-entry co-signing.
- **TTL/archival.** Records live in persistent storage with TTL
  extended (~30 days of ledgers) on write and on `get`/`get_by_index`
  touches; an untouched registry can eventually be archived by the
  network and would need restoration. Simulation reads do not extend
  TTL on-chain.
- **No upgrade path in-contract.** There is no contract-upgrade
  function; a future v3 is a new deployment (records remain readable
  on this instance).

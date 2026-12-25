# Evidence Registry Operations — key custody, rotation, recovery, public verification

<!-- docs-consistency: v1
status: current
commit: badabf6
timestamp: 2026-12-25
reproduction: npm run verify:registry
result: VERIFIED exit 0, 26/26 checks ok against testnet (latestLedger 6428973); --offline UNVERIFIED exit 2 as designed
validation: operator-run
-->

Operating procedure for a long-lived Continuous Evidence Registry
(`aegis-anchor` v2, see
[`CONTINUOUS-EVIDENCE-REGISTRY.md`](CONTINUOUS-EVIDENCE-REGISTRY.md)).
This document is a procedure a real operator can execute; it is not a
claim that the custody setup below has been performed. The only part
executed and recorded here is the public verification run in
§7. Pilot 0, independent reviewer 0 — unchanged.

**Current instance status (honest):** the deployed testnet registry
`CDDVQY3WGY6JFXFZIO6BYKL4J4AFJK2KMYANQCJNUF27WCUONSUOZLD7` is a
**frozen proof artifact**. Its admin
(`GCM6TANALRJGBUGXNVU2ZFHSYB5YPN2QWFRWKNOJTTDIX5IZU3SIVO2W`) and
rotated-to authorizer
(`GAJUQ44VGTQE2VBEHZOTJMKIFAR53YKUDW3CKWN2TGKJC4PCIN55HRVE`) were
ephemeral Friendbot-funded keypairs generated in memory; the secrets
were never printed or stored and were discarded at process exit.
Nobody can append to it, rotate it, or recover control of it — ever.
That is acceptable for a proof of mechanism and unacceptable for an
operational registry. §6.3 gives the only path forward from a frozen
instance: redeploy under real custody and migrate the evidence
record. Everything in §2–§5 describes how that redeployed instance
must be keyed so it never freezes by accident.

Testnet only — nothing here is on mainnet. An anchor proves a hash
was committed at a ledger by the then-authorized authorizer; it does
not prove the evidence behind the hash is correct, complete, or
available.

## 1. Roles: admin and authorizer are different keys, different people, different storage

| | Admin | Authorizer |
|---|---|---|
| Contract powers | `rotate_authorizer`, `transfer_admin`, legacy `set_submitter` (admin-only in v2) | `anchor` (append) only |
| Cannot | Append (unless also authorizer — never run it that way), rewrite or delete records | Rotate itself or anyone, transfer admin, rewrite or delete records |
| Exposure | Cold. Used a few times a year, in a ceremony | Hot. Used on every evidence append, by automation |
| If compromised | Attacker can rotate the authorizer to themselves and append false hashes forever (existing records stay intact and attributable). Worst key in the system | Attacker can append false hashes until the admin rotates them away. Bounded, recoverable |
| If lost | Registry freezes permanently (§6.2). No in-contract recovery exists | Admin rotates to a fresh authorizer; minutes of downtime (§6.1) |
| Custody | Offline / HSM / multisig account, ≥2 people involved in any use | Secret manager, single service identity, low balance |
| Balance | Enough for rare rotation/transfer fees; top up before ceremonies | Small operational float; alert on low balance, never store value |

Rules that follow from the table:

1. **Never run admin == authorizer beyond deployment.** The
   constructor makes the deployer both; the first admin act after
   deployment is `rotate_authorizer` to a distinct operational key
   (the proof instance did exactly this). Until that rotation lands,
   the hot path and the root of trust are the same secret.
2. **The admin key never touches the append automation.** No CI
   secret, no server env var, no laptop keychain on a daily-driver
   machine. If the append pipeline is fully compromised, the damage
   ceiling must be "false appends until rotation", not "registry
   captured".
3. **The authorizer cannot entrench itself** (contract-enforced), so
   rotation is always available as the incident response — provided
   the admin key is actually retrievable when needed. A cold key
   nobody can find is equivalent to a lost key; §5 includes a
   retrieval drill for this reason.

Recommended hardening, in order of value:

- **Admin as a multisig account.** The admin is a Stellar `Address`;
  nothing requires it to be a single-signer account. Configure the
  admin account with, e.g., 2-of-3 signers held by three different
  people/devices, so no single lost or compromised signer freezes or
  captures the registry. Validate the full flow on testnet first
  (Soroban `require_auth` for a multisig account needs threshold
  signatures on the auth entry — rehearse `rotate_authorizer` with
  the real signer set before relying on it).
- **Authorizer as a single-signer account** with a low balance and
  no other assets or trustlines, so its compromise has no blast
  radius beyond appends.

## 2. Key generation (offline ceremony)

Generate both keys offline. The authorizer will later be imported
into a secret manager, but it is still born offline so no networked
machine ever sees it in plaintext outside the import step.

1. Prepare an air-gapped machine (or a fresh live-boot USB session)
   with the Stellar CLI / SDK installed from verified media. Confirm
   no network interface is up.
2. Generate the admin keypair (and each multisig signer keypair, if
   used) on that machine. Record only the **public** key (`G...`) in
   the ceremony log. The secret (`S...`) is written directly to its
   storage medium (§3) — never photographed, never screenshotted,
   never typed into a chat, ticket, or cloud doc.
3. Generate the authorizer keypair the same way, in a separate
   session, ideally by a different operator than the admin ceremony.
4. Verify each public key by re-deriving it from the stored secret
   on the offline machine (import-and-display-public-key), and check
   it character-for-character against the ceremony log. A backup that
   has never been restore-tested is a hope, not a backup.
5. Fund the accounts (testnet: Friendbot; mainnet, if ever: a
   documented funding tx from a known source). Confirm balances and
   signer configuration on a public explorer from a *different*,
   online machine, using only the public keys.
6. Deploy the registry with the admin as constructor `submitter`,
   then immediately `rotate_authorizer(admin, authorizer)` so the
   roles split before the first operational append. Record the
   contract ID, both public keys, and every tx hash in the
   deployment record (same schema as
   [`evidence-registry-testnet.json`](evidence-registry-testnet.json)).
7. Wipe the offline session. Any temporary file that held a secret
   is destroyed with the session media, not merely deleted.

Never generate operational keys in CI, in a cloud shell, in a
browser wallet on a shared machine, or with an online "keypair
generator" website. Ephemeral in-memory generation (as used for the
proof instance) is only for throwaway instances that are *intended*
to freeze.

## 3. Storage: HSM and secret manager

**Admin.** First choice: an HSM (or hardware signing device) that
supports Ed25519 signing, so the secret never exists in plaintext
outside the device; signing a rotation is a physical-presence act.
If the available HSM cannot do Ed25519, fall back in this order:
(a) multisig account with signers on separate hardware devices held
by different people; (b) secret split across ≥2 sealed offline
backups in different locations (e.g. steel plates / sealed envelopes
in separate safes), with a written inventory of who holds what.
What is not acceptable: a plaintext secret in a password manager
shared with daily credentials, a file on a server, or one person's
memory. Maintain at least two independent recovery paths for the
admin (e.g. HSM + one sealed backup, or 2-of-3 multisig) — §6.2 is
what happens when the count reaches zero.

**Authorizer.** A managed secret store (cloud secret manager, Vault,
or equivalent) with: access limited to the append service identity,
every read audit-logged, versioning enabled (so rotation is a new
version, not an overwrite), and no human read access in normal
operation. The append service fetches the secret at runtime into
memory only; it is never written to disk, logs, or environment
dumps. Alert on any read by an unexpected identity.

**Both.** Public keys, contract ID, and tx hashes are public data —
publish them in the deployment record so anyone can verify (§7).
Secrets, seed phrases, and backup locations are never in the repo,
the record, or any ticket. If a secret ever appears in a log, chat,
or screenshot, treat it as compromised and rotate (§5.2), even if
"nobody saw it".

## 4. Routine operation

Appending evidence (authorizer, automated):

1. Compute the evidence hash from the finalized evidence bundle;
   record what the hash commits to in the evidence system *before*
   anchoring (the registry cannot recover lost evidence).
2. Simulate `anchor(authorizer, hash, network)` via RPC. A
   simulation rejection (`AlreadyAnchored` #2, `Unauthorized` #1,
   `InvalidHash` #3) is a stop, not a retry-with-changes.
3. Sign with the authorizer from the secret manager and submit.
   Confirm inclusion (tx hash, ledger) via Horizon/RPC — never
   assume success from submission alone, and never blind-retry a
   timed-out submission (check the tx hash status first; a
   duplicate-hash rejection on retry usually means the first attempt
   landed).
4. Record tx hash, ledger, index, and hash in the operations log;
   run the public verification (§7) after each append batch.
5. Monitor: authorizer balance, `count()` growth vs. expected
   appends, and any `rotate_authorizer` / `transfer_admin` event
   not initiated by a scheduled ceremony (page the admin holders —
   an unexpected rotation event means admin compromise until proven
   otherwise).

TTL: records live in persistent storage with TTL extended (~30 days
of ledgers) on write and on `get`/`get_by_index` touches in real
invocations; simulation reads do not extend TTL on-chain. An
untouched registry can eventually be archived and would need
restoration. If appends are infrequent, schedule a periodic
real-invocation touch (or a TTL-extension/restore check) well inside
the TTL window, and include "days until archival" in monitoring.

## 5. Rotation

Every rotation/revocation below must also be recorded in the
operator key registry (`src/operator-key-registry.mjs`,
`test/operator-key-rotation.test.mjs`) in the same ceremony: the
contract enforces who may append on-chain, but off-chain verifiers
attribute historical anchors to the authorizer trusted at anchor
time via `verifyAuthorizerAnchor` against that signed, hash-chained
registry. The same registry covers Signed Proof Certificate issuer
keys (`verifyCertificateWithKeyRegistry`). The registry admin key
needs the same cold custody as the contract admin (§1); no real
rotation ceremony has been run yet — mechanism and tests are
operator-run, pilot/reviewer 0.

### 5.1 Scheduled rotation

- **Authorizer:** rotate at least quarterly, on any operator
  departure, and whenever the append infrastructure changes hands.
  Procedure: generate the new keypair per §2, import to the secret
  manager as a new version (inactive), fund it, then in one ceremony
  window: admin signs `rotate_authorizer(admin, new_authorizer)`,
  confirm the tx and the `("rotate_authorizer",)` event, switch the
  append service to the new secret version, append the next
  scheduled evidence hash as the first entry under the new key, run
  §7 verification, then revoke the old secret version and drain the
  old account. Appending is continuous across rotation: indexes are
  monotonic and never reused, and duplicate hashes stay rejected.
- **Admin:** rotate via `transfer_admin(admin, new_admin)` at least
  annually and on any admin-holder departure. The new admin must
  immediately prove control by performing a benign admin act the
  operators choose in advance (e.g. rotating the authorizer to a
  fresh key) — a transfer to a key nobody can actually use is a
  freeze with extra steps. Update the deployment record and §7
  expectations in the same change.
- **Retrieval drill (twice a year):** without rotating anything,
  prove the admin path works end-to-end: locate every backup/signer,
  assemble threshold, sign a *simulated* (never submitted)
  `rotate_authorizer` transaction, and confirm simulation succeeds.
  Record drill date and participants. This drill is what stands
  between "cold storage" and §6.2.

### 5.2 Emergency rotation

- **Authorizer compromised or suspected:** admin rotates to a fresh
  authorizer immediately (skip the ceremony queue; the drill in
  §5.1 exists so this takes minutes, not days). Then audit: list
  every entry appended from the earliest suspected compromise time
  (`get_by_index` enumeration, §7) and mark which hashes the
  legitimate pipeline actually produced. False entries **cannot be
  deleted** — the registry is append-only. Publish a signed notice
  identifying the false indexes/hashes, and anchor a correction
  entry (hash of the notice) under the new authorizer so the
  correction itself is committed in-registry.
- **Admin compromised or suspected:** if legitimate holders can
  still reach threshold, race `transfer_admin` to a fresh admin
  (generated per §2) and then rotate the authorizer; assume every
  entry appended after the compromise window is suspect and audit as
  above. If the attacker transfers admin first, or threshold is
  unreachable, the instance is captured/frozen: stop appending,
  publish a notice through every channel verifiers actually read
  (repo, release notes, deployment record), and follow §6.3
  redeploy-and-migrate. Do not keep anchoring evidence into a
  registry whose authorizer an attacker controls.
- **Secret seen in a log/chat/screenshot:** treat as compromise of
  that role, rotate per above. No exceptions for "it was only
  testnet" if the same key or backup protects anything else.

## 6. Recovery

### 6.1 Authorizer lost

Routine. Admin generates/imports a fresh authorizer and calls
`rotate_authorizer`. No entries are lost; appending resumes at the
next index. If the lost authorizer account still holds funds, they
are stranded unless the secret is recovered — another reason the
authorizer carries only a small float.

### 6.2 Admin lost — the honest boundary

**There is no recovery.** The contract has no backdoor, no
guardian, no upgrade function, and no admin-reset path; that is
deliberate (a recovery path is also an attack path). If every admin
signer/backup is lost, then for that contract instance, forever:
no authorizer rotation, no admin transfer, and — once the current
authorizer is also lost or must be retired — no further appends.
Existing records remain publicly readable and verifiable (§7) for
as long as the network keeps the state (testnet resets and TTL
archival aside). Anyone who tells you a frozen instance can be
"unfrozen" by the operator is describing a different contract.

This is exactly the state of the current proof instance
`CDDVQY3WGY6JFXFZIO6BYKL4J4AFJK2KMYANQCJNUF27WCUONSUOZLD7`: its
admin and authorizer secrets were ephemeral and discarded by
design, so it can never append or rotate again. Its two entries
remain valid, publicly verifiable commitments; it simply cannot
grow.

### 6.3 Redeploy and migrate evidence (the only path from a frozen or captured instance)

1. **Freeze the record.** Enumerate the old registry completely
   (`count()` + `get_by_index(0..count)`, §7) and snapshot every
   record (index, hash, network, submitter, ledger, timestamp) plus
   the deployment record JSON. Publish the snapshot; it is the
   migration source of truth.
2. **Deploy the successor** under §2–§3 custody (admin ≠ authorizer
   from the first append). Publish the new contract ID and public
   keys before anchoring anything operational in it.
3. **Anchor a migration manifest first.** Entry 0 of the new
   registry is the hash of a manifest document that states: old
   contract ID, reason for migration (frozen / captured / routine
   succession), the full old-registry snapshot (or its hash plus a
   durable location), the index mapping (old index → new index, or
   "hashes re-anchored in order"), and the new admin/authorizer
   public keys. The manifest is what lets a verifier chain trust
   from the old instance to the new one without taking the
   operator's word for it.
4. **Re-anchor the evidence hashes** in old-index order (duplicates
   are rejected per-contract, so the same hashes can be anchored in
   the new instance). Each re-anchored record gets a new index,
   ledger, and submitter; the manifest mapping preserves the link to
   the original commitment. Note honestly in the manifest that
   re-anchoring proves the hash was carried over at migration time —
   the *original* commitment time is proven by the old instance's
   records, which is why the old instance must stay readable and
   cited, not abandoned silently.
5. **Announce supersession** in the deployment record and every
   place the old contract ID is published: old ID, new ID, manifest
   hash, migration tx hashes, and the date after which new evidence
   appears only in the successor. If the old admin is lost, this
   announcement cannot be signed by it — say so plainly, and sign
   with the new admin/authorizer keys plus the project's normal
   release channel instead. A verifier who finds the old registry
   first must be able to discover the successor from public data
   alone.
6. **Verify both instances** with §7 (old: still VERIFIED for its
   frozen entries; new: VERIFIED including manifest entry), and keep
   verifying the old one on the same schedule — its records are
   still load-bearing evidence.

## 7. Public verification (reproducible, no secret, no permission)

Anyone can verify the registry without trusting the operator, an
indexer, or this document. The standalone script
[`scripts/verify-evidence-registry.mjs`](../scripts/verify-evidence-registry.mjs)
does it read-only: it holds no secret, signs nothing, and submits
nothing (Horizon reads + Soroban RPC simulation only; the public
admin/authorizer addresses are used solely as simulation sources).

Step by step:

```sh
git clone <this repo> && cd stellar-praesidium   # or stellar-aegis checkout
npm ci                                           # Node >= 22.13.0
npm run verify:registry                          # human-readable
npm run verify:registry -- --json                # machine-readable
node scripts/verify-evidence-registry.mjs --offline   # local record only
```

What it checks, in order:

1. Local record consistency: `docs/evidence-registry-testnet.json`
   shape (testnet, version 2, entry 0 by admin/initial authorizer,
   entry 1 by the rotated authorizer, roles actually split), entry
   1's hash re-derived as
   `sha256("stellar-praesidium/continuous-evidence-registry/v2:<entry0Hash>:entry-1")`,
   and entry 0 equal to `chain.head` in
   `docs/TESTNET-EVIDENCE-10.json`.
2. Horizon: all five lifecycle transactions (upload wasm, create
   contract, anchor entry 0, rotate authorizer, anchor entry 1) are
   successful, at the recorded ledgers, from the recorded source
   accounts.
3. Soroban RPC: network passphrase is testnet, RPC healthy,
   `version()` = 2, `admin()` / `authorizer()` / `submitter()`
   (legacy alias) match the record, `count()` covers the recorded
   entries.
4. Full enumeration: `get_by_index(0..count)` yields contiguous
   indexes with unique hashes, `get_by_index(count)` is empty, and
   `get(hash)` / `has(hash)` match every recorded entry (index,
   ledger, network context, submitter).
5. Rejection probes (simulation only, never submitted): the
   rotated-away authorizer anchoring a fresh hash is rejected
   (`Unauthorized`, Contract #1), re-anchoring entry 0 or 1 is
   rejected (`AlreadyAnchored`, Contract #2), and a non-admin
   `rotate_authorizer` is rejected (Contract #1).

Exit codes are the verdict; never cite a run by its prose alone:

| Exit | Status | Meaning |
|---|---|---|
| 0 | `VERIFIED` | Live Horizon/RPC data matches the record exactly |
| 1 | `INVALID` | A reachable endpoint returned data that disagrees — treat the claim as false and investigate before citing anything |
| 2 | `UNVERIFIED` | Offline, endpoint unreachable, or local record unreadable — **not** a pass; re-run when reachable |

Independence knobs: point `AEGIS_RPC_URL` / `AEGIS_HORIZON_URL` at
endpoints you run or trust (defaults are the public testnet
endpoints), set `AEGIS_TIMEOUT_MS` for slow links, and use
`AEGIS_REGISTRY_RECORD=/path/to/record.json` to verify a future
operational instance against its own deployment record. Cross-check
by eye on the explorer:
https://stellar.expert/explorer/testnet/contract/CDDVQY3WGY6JFXFZIO6BYKL4J4AFJK2KMYANQCJNUF27WCUONSUOZLD7
(rotation tx `138e5f969979cb79713c63a740fc588ae5d74035c5c79089105368d45e14b68b`,
entry 1 tx `abe97ce37a39f253a46b2e56ed32b53dd65a571b75c7ffb1b6a61b8d16ca5549`).
The older shell verifier remains available and equivalent for the
registry: `scripts/verify-testnet-anchor.sh --registry`.

Recorded run for this document (operator-run, 2026-12-25, base
commit `badabf6`): `npm run verify:registry` → **VERIFIED, exit 0,
26/26 checks ok**, `count=2`, RPC `latestLedger=6428973`, protocol
30, passphrase `Test SDF Network ; September 2015`; all five Horizon
transactions successful at ledgers 6428795–6428799; enumeration,
`get`/`has`, and all four simulation rejection probes as specified
above. `node scripts/verify-evidence-registry.mjs --offline` →
**UNVERIFIED, exit 2** (local record only), as designed. This
verifies the frozen proof instance's commitments and rotation; it
does not make the instance operational, and it is not independent
validation.

## 8. Honest limits

- **Testnet only.** Testnet state can be reset by the network; TTL
  archival can make records need restoration. A production registry
  is a separate deployment decision with real custody (§2–§3) and
  real fees.
- **Single authorizer.** Exactly one operational key appends at a
  time; there is no per-entry co-signing or threshold append. The
  admin multisig (§1) protects rotation, not individual appends.
- **Admin is the root of trust.** Whoever controls the admin can
  rotate the authorizer to anyone and append false hashes thereafter.
  They cannot rewrite, reorder, or delete existing records — history
  stays attributable, which is what makes §5.2 audit possible.
- **Append-only cuts both ways.** False or mistaken entries cannot
  be removed, only corrected by later entries and public notice.
- **Commitment, not correctness.** Verification proves hashes were
  committed at ledgers by the then-authorizer. Evidence
  availability and truth are the evidence system's problem, not the
  registry's.
- **No in-contract upgrade or recovery.** A v3, like a migration
  (§6.3), is a new deployment; old records stay readable on the old
  instance.

# Operator key rotation / revocation ceremony (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 6283e03
timestamp: 2026-12-25
reproduction: node scripts/key-rotation-ceremony.mjs --verify docs/key-ceremony-evidence-20261225.json --online
result: ceremony 19/19 checks PASS operator-run with testnet anchor contract CA2SYT4HTAMLXAMDOPMLS46VK7TCHNBWLBXJW36PSAWJNKE5DXK2IP33 entries 0/1/2; public verification 22/22 PASS (offline 17 + online contract reads 5); ephemeral keys, pilot 0, not independent
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Operator-run ceremony drill, 25 Dec 2026 (generated
`2026-12-25T06:15:00.701Z`), base commit `6283e03`. **Not
independent validation and not a production key ceremony**: every
key was ephemeral (generated in memory, Friendbot-funded on
testnet where needed, never printed or stored, discarded at process
exit), there was no HSM, multisig, cold custody, second person, or
pilot (pilot 0, independent reviewer 0 — unchanged). What it proves
is the mechanism in `src/operator-key-registry.mjs` plus the
ceremony procedure end to end, with evidence anyone can re-verify.

Evidence: [`key-ceremony-evidence-20261225.json`](key-ceremony-evidence-20261225.json)
(public material only — registry document, certificates, pinned
admin public key, tx hashes; no secret material, pinned by
`test/key-ceremony.test.mjs`).

## What ran

Registry `praesidium-key-ceremony-2026-12-25`, pinned admin public
key `3095be414a7691691b465136897aa5f4d47a40d281f79b6f5e38cbdc54c5073e`
(trustworthy only if pinned out-of-band; inside the evidence file it
proves internal consistency only). Eight admin-signed, hash-chained
events:

1. **Register ×3**, each with proof of possession by the new key
   itself: certificate issuer A
   (`747deaf2…fe50`), legacy issuer (`021128c7…32d0c`), Evidence
   Registry authorizer 1
   (`GAUO5ZMEPTTGIAS7GWGSITGMSM2ZWBCJ6Q656WKIEWZANEWVGQQDV4F4`).
   A wrong-signer registration attempt was refused before any admin
   signature (proof-of-possession negative check).
2. **Pre-rotation certificate** issued by issuer A.
3. **Rotate ×2** (validity windows): issuer A → B
   (`c773cd89…75fd`), authorizer 1 → 2
   (`GDAEWRVAOW3XSERAWWZR6YQGNT5M5XSGIN7RJJCVVLNOO6LXUHRB3LFP`),
   proof of possession for both replacement keys. Pre-rotation
   documents keep verifying; post-rotation use of the old keys is
   refused (`KEY_SUPERSEDED_AT_ISSUANCE_ROTATED`).
4. **Revoke ×3**:
   - issuer B with a **compromise window** opening after its
     legitimate post-rotation certificate: that certificate verifies
     flagged `revoked-after-issuance`, a certificate inside the
     window is refused (`KEY_COMPROMISED_AT_ISSUANCE`);
   - legacy issuer with **no window** (unknown compromise): fully
     retroactive refusal (`KEY_REVOKED_RETROACTIVE`);
   - authorizer 2 with a compromise window opening after its last
     anchor: earlier anchors verify flagged, a hypothetical later
     anchor is refused.

Unknown-key certificates, an unpinned registry admin, and a
tampered registry (backdated trust window) all fail closed.

## Testnet anchor

The registry mechanism supports anchoring, so the ceremony anchored
it: a fresh `aegis-anchor` instance on Stellar **testnet** (nothing
on mainnet), ephemeral admin
`GBQSLKZXC3JHK2GJZ3ZJIPT4OVPI632JEWQNYQMCMO2KGTP6I3IXT3N2`, contract
[`CA2SYT4HTAMLXAMDOPMLS46VK7TCHNBWLBXJW36PSAWJNKE5DXK2IP33`](https://stellar.expert/explorer/testnet/contract/CA2SYT4HTAMLXAMDOPMLS46VK7TCHNBWLBXJW36PSAWJNKE5DXK2IP33).
On-chain authorizer rotation followed the off-chain registry in
step (admin → authorizer 1 immediately after deployment, per
`EVIDENCE-REGISTRY-OPERATIONS.md` §1, then authorizer 1 → 2), and
each phase boundary anchored the registry head hash:

| Entry | Head anchored | Submitter | Tx | Ledger |
|---|---|---|---|---|
| 0 | after register `807b2798…2488c` | authorizer 1 | [`ddafd4cc…75da7`](https://stellar.expert/explorer/testnet/tx/ddafd4cc54113963f6f8cdf39efe0b6922857b87c3800e9686f7f80118275da7) | 6431125 |
| 1 | after rotate `40691371…924d` | authorizer 2 | [`9a31c618…1b77`](https://stellar.expert/explorer/testnet/tx/9a31c61860f7169c13504296d3bd5086cc0a020e99d41664e2b27e94c3371b77) | 6431127 |
| 2 | after issuer revocations `f7660d1e…310` | authorizer 2 | [`c2120153…8ea0a`](https://stellar.expert/explorer/testnet/tx/c21201536e3a9af05d8bf4dcd97e36c725205c0ff0738b2e5742f14c9eb8ea0a) | 6431128 |

Anchor phases ran at the matching off-chain phase boundaries, so
ledger close times fall inside the correct authorizer trust windows
and attribution verifies against ledger time, not an off-chain
claimed time. The final registry head (after the authorizer-2
revocation, `4e31e9b7…83c0a`) is deliberately **not** anchored: the
revoked key must not anchor its own revocation record. A rejection
proof by RPC simulation (not submitted) shows rotated-away
authorizer 1 anchoring a fresh hash hitting Unauthorized
(Contract #1). Public reads: version 2, count 3, authorizer =
authorizer 2. Like the earlier proof instance, this contract is a
frozen artifact once the ephemeral secrets are discarded — nobody
can append to or rotate it; an operational registry must be
redeployed under real custody (`EVIDENCE-REGISTRY-OPERATIONS.md`
§6.3).

## Reproduce / verify

```bash
# Public verification of the published evidence (offline):
node scripts/key-rotation-ceremony.mjs \
  --verify docs/key-ceremony-evidence-20261225.json
# + re-read the testnet contract over Soroban RPC simulation:
node scripts/key-rotation-ceremony.mjs \
  --verify docs/key-ceremony-evidence-20261225.json --online
# Run a fresh offline ceremony (new ephemeral keys, no anchor):
node scripts/key-rotation-ceremony.mjs --out /tmp/ceremony.json
# Run a fresh ceremony with a new testnet anchor instance:
node scripts/key-rotation-ceremony.mjs --anchor-testnet \
  --out /tmp/ceremony.json
```

Measured 25 Dec 2026: ceremony **19/19 checks PASS**; public
verification of the published evidence **22/22 PASS** (17 offline
recomputed from the evidence alone + 5 online contract reads).

## Limits / not proven

- Operator-run drill only: no independent reviewer, no pilot, no
  production custody (HSM/multisig/cold storage, ≥2 people) — the
  registry admin key is the root of trust and this drill does not
  prove it can be custodied safely.
- Document timestamps are issuer-asserted; a compromised key can
  backdate into its trusted window. Revocation bounds exposure, it
  does not erase it. Ledger close time (used for anchor
  attribution here) is the stronger timestamp where available.
- The pinned admin key inside the evidence file proves internal
  consistency only; a real verifier must pin it out-of-band.
- Anchoring proves a hash was committed at a ledger by the
  then-authorized authorizer, not that the evidence behind it is
  correct. Testnet only; video held, no BUIDL submit.

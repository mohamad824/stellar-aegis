# Pilot evidence — operator-led test (pilot 0)

<!-- docs-consistency: v1
status: current
commit: c7d876a
timestamp: 2026-12-25T10:07:09.596Z
reproduction: node scripts/pilot-validation.mjs && node scripts/verify-pilot-evidence.mjs
result: evidence SHA-256 6716d11d7c92…, run my2tpkw9; pilot 0
validation: operator-run
-->

Evidence file: `docs/pilot-validation-evidence.json`
SHA-256: `6716d11d7c925f892c9129f17f8ef924ed3492d2e73512f9fd883b13c209d7d3` (also `docs/pilot-validation-evidence.sha256`)

Verify independently (refetches every hash from public Horizon testnet):

```bash
node scripts/verify-pilot-evidence.mjs          # online refetch
node scripts/verify-pilot-evidence.mjs --offline # integrity only
node scripts/pilot-validation.mjs               # fresh operator-led run
```

Authoritative evidence = Stellar ledger records below. Application-generated
claims (gate verdicts, classification, receipt digest) are labelled as such
in the JSON; a valid receipt digest alone never proves payment.

| Transaction | Hash | Ledger | Successful |
|---|---|---|---|
| sender trustlines | `2e939bd9709c1255b5b819b666ddf717ee20080e33b4e7dbb40b43aae544e753` | 6433891 | true |
| recipient trustline | `c04494f6cde1d66636bad6c359f2ac4a0372973be687129ae2e3c4adceeed68b` | 6433892 | true |
| recipient trustline | `8184328e387f73d653a3fe6e10cabbdf1ca7d6caca8a58d9a02cb9b17450ebb9` | 6433893 | true |
| recipient trustline | `a2592d76403d54e249ea93a2a144e6fb48203077dbe568f3ecb79989db98fc95` | 6433894 | true |
| recipient trustline | `e66741f7135bee054d04693c604f036d4080189365c4828d4f88012e0ae48aff` | 6433895 | true |
| recipient trustline | `3e3e743cbfae02fe42aba64475c1a9dcfff9f567cc87dddc00547131c18e0156` | 6433896 | true |
| recipient trustline | `33b61a65f45c3aebeb8a93f127862b60be4a32fa49445c22c32ddb02647d5209` | 6433897 | true |
| recipient trustline | `f1539aad6a144320e6c404f06ccb781f79ccb6bd999aff698d7bc07bb139cc85` | 6433898 | true |
| recipient trustline | `bf2f214cb12657b05779e75f80b458da97070cc024eff2e0f629cb76e67c3fc9` | 6433899 | true |
| issuer auth-required | `457237570c1fce6770e0c5d5da7db419bdd535dd5de18cb5390e4f748765b049` | 6433900 | true |
| auth recipient trustline (unauthorized) | `457db6be2a10e1203017618b47b0772120e0963da622bdcf9af0916f5238bc52` | 6433901 | true |
| authorize sender trustline | `21cdb5129cf3bf8278b2ad070dbb9972ad7f77277329834f275cb006619ec3ed` | 6433902 | true |
| issue PILOT | `a6184b5772ed40335fb8db4b2ee3cc03fe34aea84f0c6a4eb78bc1bc5c5f8b9d` | 6433903 | true |
| issue PILOTAUTH | `75a172c07c2ddbf8c8a02eef0598b8bb822daa36d5d0d2b31a0d5cea5699ab73` | 6433904 | true |
| create low-reserve account | `35dc0414a35704713bacea387ab82dc179e16f69ac81ce90108fbca8d9d6682f` | 6433905 | true |
| s1 valid payment | `03ccb1754bce86543fcfeec0fbd8bb3d48fd8fe5e4450b877a8d0b96dec20560` | 6433906 | true |
| s2 fault injection (gate bypassed, labelled) | `93408e6138ee27dc49e7f715297c6bfbc0428d17a8dcd958d61b1ce882cab242` | 6433907 | false |
| s3 fault injection (gate bypassed, labelled) | `f8e9ce1ba655341a348543a549abdbc2777f8f060d89795db997fd5559ed9df0` | 6433908 | false |
| s4 fault injection (gate bypassed, labelled) | `2c30f80350681e9514fc6da7e7498fd39c97c2afcde874690b59e770ef46f1d4` | 6433909 | false |
| s5 fault injection (reserve check bypassed, labelled) | `1507149834a199a7acbb6d565fb235741d735e53cb92da4eda403c64d55788c7` | 6433910 | false |
| s6 fault injection (gate bypassed, labelled) | `3a1d3d8ec5aa59e4197de16f689c043f7a0bcb6c4e853031e9ea95493da26d96` | 6433911 | false |
| s10 response discarded (labelled timeout simulation) | `d0aa9826b30fd5c1878998dafead1931f8e9d4b4af04898b7bd6fcb48a2034da` | — | undefined |
| s12 recovery: recipient adds trustline | `bb574d6f7ec12eec6f21bf5933523b1890d3a1a22bc82ba44d1739fc023760d3` | 6433913 | true |
| s12 corrected payment | `8a62b9f10d2dbab790d36156cb12af2dcf70effd8adf58fd0d4c872c09bdc6af` | 6433914 | true |

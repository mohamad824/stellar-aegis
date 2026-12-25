# Pilot evidence — operator-led test (pilot 0)

<!-- docs-consistency: v1
status: current
commit: 2fd6586
timestamp: 2026-12-25T10:15:40.162Z
reproduction: node scripts/pilot-validation.mjs && node scripts/verify-pilot-evidence.mjs
result: evidence SHA-256 ded61f96c413…, run my2u0j7x; pilot 0
validation: operator-run
-->
Evidence file: `docs/pilot-validation-evidence.json`
SHA-256: `ded61f96c413d664526a825a900c332516bc0d83551c0fd2d77e0e0358174a7f` (also `docs/pilot-validation-evidence.sha256`)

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
| sender trustlines | `8ac41c92f70d9e2c9f1d881d88e3fb71c88c79d5f08b2bd15d3281a74d0796a6` | 6433993 | true |
| recipient trustline | `fcbcc2c71d34726072b510bc7a7d604d97c498b15412e419e27e2b30197af0fe` | 6433994 | true |
| recipient trustline | `d2baf73ee72cc685b363efacc10088f48691c54981b36d80475bb15176f6248e` | 6433995 | true |
| recipient trustline | `c690ac70568e3a680ad594f4d2b5b92f51f191c9fc8df09e27fa2bf6dedb30f0` | 6433996 | true |
| recipient trustline | `7c821ba579ee8907e742c4261652fc3ed5e2d11aa810e2ecda683c78d5faff64` | 6433997 | true |
| recipient trustline | `f911f688882d8225ef4e8ee9057c603731bc22a8a1f3f746a597483634a8cfb0` | 6433998 | true |
| recipient trustline | `efc4d2bfb148e3009023d18fce25a5b636de865b9a8591220edf1a51109e9336` | 6433999 | true |
| recipient trustline | `dcad41359e6540e030b3632ba447556ad2fb3c59ba7abf96a08d471a0ea17519` | 6434000 | true |
| recipient trustline | `1f9f2870c82490b0d750c213bedff31fb66985285e7b38712681cbddefb25081` | 6434001 | true |
| issuer auth-required | `a23caf4fb9e5517b4e4413d573efb91e45dcc01ac48be8110ea0fa28b02c97bb` | 6434002 | true |
| auth recipient trustline (unauthorized) | `e3935e08bb21fe9dc68a8a376dfcf9b387201ed273b239e5ada6befc06e067da` | 6434003 | true |
| authorize sender trustline | `f5b2c4c6704d1c5c36d83e58c076a0a9320eb421a33ae792d2351e7b883ac80d` | 6434004 | true |
| issue PILOT | `2430c69111536a12e0a3b4b20a19d16dfe178ba49756beb2b1abab99160092f7` | 6434005 | true |
| issue PILOTAUTH | `dc4b5d6d90575301e8222f2aa7ac9c551ec8e985b098ccb2842d51770cedb937` | 6434006 | true |
| create low-reserve account | `7b4fbc58255438c19fdc8980d11e5a6c919ef646b25a15db1bf1d001339cdfa6` | 6434007 | true |
| s1 valid payment | `0976e1e96b42663f0d54d81e3f2dffcb03f1ed348d346e90aaa935ed5abd90e3` | 6434008 | true |
| s2 fault injection (gate bypassed, labelled) | `857aa04d2e41d5a1f2c3f97f01f2d350fff23b2bb3d4eb9c39e442be1d87be6a` | 6434009 | false |
| s3 fault injection (gate bypassed, labelled) | `b6d97350848db183cef4a6620a11adbc38bde223102168d91354d9c7e7edb462` | 6434010 | false |
| s4 fault injection (gate bypassed, labelled) | `7fac134465f4db9fae65a3d3616760a007fee2de6f791accec33fad4df081e07` | 6434011 | false |
| s5 fault injection (reserve check bypassed, labelled) | `897bc3c4192a396ee165bd12972f947e555a2d0d19b356db4292e100fe9f1995` | 6434012 | false |
| s6 fault injection (gate bypassed, labelled) | `5b87f6f2958dc1927a7b6c1c24458b32277ee50732ed8e35c4178edd64140422` | 6434013 | false |
| s10 response discarded (labelled timeout simulation) | `98c2525569cdf170d3a3eeccdb825b7b8255445084451487a6810bcd63152946` | — | undefined |
| s12 recovery: recipient adds trustline | `5683dd540c5758532bd3d5652abb321b39f9d7d62b0da318265a79763d8e8405` | 6434015 | true |
| s12 corrected payment | `aca82d295a2628b72f5f38b789dc3f96b691c45125dfef920f6305103c073ea9` | 6434016 | true |

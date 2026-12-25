# DUAL-HORIZON LIVE — 2026-12-25 (operator-run, real endpoints, read-only)

<!-- docs-consistency: v1
status: historical
commit: de04045
timestamp: 2026-12-25T06:13:17.947Z
reproduction: node scripts/dual-horizon-live.mjs
result: PASS 7/7 cases; testnet SDF+Tatum agree, mainnet SDF+LOBSTR+Tatum agree, disagreement/unavailable fail closed UNKNOWN; pilot 0, independent reviewer 0
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

- Verdict: **PASS** (7/7 cases)
- Run: 2026-12-25T06:12:52.081Z → 2026-12-25T06:13:17.947Z · base commit `de04045`
- **Operator-run, read-only.** Nothing signed/submitted/settled on-chain. Pilot 0, independent reviewer 0, not production-ready.

## Independent sources

### testnet

- **sdf-testnet** (Stellar Development Foundation) https://horizon-testnet.stellar.org — HTTP 200, Horizon 30.0.0-b3ff4119cc99ebcc8048334f5ec64e78c16d1666, elder ledger 128, ingest latest 6431102, passphrase `Test SDF Network ; September 2015`
- **tatum-testnet** (Tatum) https://stellar-testnet.gateway.tatum.io — HTTP 200, Horizon 30.0.1-6f7cff3903be1df4fb980a12910a1313c5d7d8dd, elder ledger 192, ingest latest 6431103, passphrase `Test SDF Network ; September 2015`

### public

- **sdf-mainnet** (Stellar Development Foundation) https://horizon.stellar.org — HTTP 200, Horizon 30.0.1-6f7cff3903be1df4fb980a12910a1313c5d7d8dd, elder ledger 59870161, ingest latest 66177547, passphrase `Public Global Stellar Network ; September 2015`
- **lobstr-mainnet** (LOBSTR) https://horizon.stellar.lobstr.co — HTTP 200, Horizon 30.0.1-6f7cff3903be1df4fb980a12910a1313c5d7d8dd, elder ledger 65624401, ingest latest 66177548, passphrase `Public Global Stellar Network ; September 2015`
- **tatum-mainnet** (Tatum) https://stellar-mainnet.gateway.tatum.io — HTTP 200, Horizon 30.0.1-6f7cff3903be1df4fb980a12910a1313c5d7d8dd, elder ledger 65317361, ingest latest 66177548, passphrase `Public Global Stellar Network ; September 2015`

Differing elder ledgers / Horizon versions / ingest ledgers = separate ingestion databases, not one mirror on two hostnames. Same ledger underneath: indexer-view corroboration, not a second consensus.

## Cases

### R — root documents: distinct origins/operators, network passphrases pinned

- PASS · expected: all roots 200, testnet passphrase on testnet sources, public passphrase on mainnet sources

### A — testnet dual-source agree (SDF + Tatum)

- PASS · expected: DUAL_SOURCE_AGREE, VERIFIED
- Hash: `b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec`
- Outcome: agree label=DUAL_SOURCE_AGREE state=VERIFIED verified=true
- Agreed evidence: ledger 6428809 successful=true source `GDXND5CJ3ATYL2CQPMK45B22JJ2UX6IKNEH4K3B7ZNIBE344MILMOXXB` memo `pr-s1-my2elm55` ops [{"type":"payment","source":"GDXND5CJ3ATYL2CQPMK45B22JJ2UX6IKNEH4K3B7ZNIBE344MILMOXXB","to":"GCCIIGWE7YYQUSVGVQLV4GVKVSK6PWG5BQX5TNA3A4GMKMKJEWDYYFLB","asset_type":"native","amount":"5.0000000"}]
- Judge refetch (one line each):
  `curl -sf https://horizon-testnet.stellar.org/transactions/b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec`
  `curl -sf https://stellar-testnet.gateway.tatum.io/transactions/b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec`

### B — mainnet triple-source agree (SDF + LOBSTR + Tatum)

- PASS · expected: DUAL_SOURCE_AGREE, VERIFIED
- Hash: `e9fac449cc62857305e9ebb0cec0f98076c96fa3187a011f404fc2eeb3283612`
- Outcome: agree label=DUAL_SOURCE_AGREE state=VERIFIED verified=true
- Agreed evidence: ledger 66177522 successful=true source `GASNOA72CECDUZ5GEUK6WFINSASEG6R3WYZB2DE2CGDU7YI7GC2QPSFX` memo `` ops [{"type":"invoke_host_function","source":"GASNOA72CECDUZ5GEUK6WFINSASEG6R3WYZB2DE2CGDU7YI7GC2QPSFX","to":null}]
- Judge refetch (one line each):
  `curl -sf https://horizon.stellar.org/transactions/e9fac449cc62857305e9ebb0cec0f98076c96fa3187a011f404fc2eeb3283612`
  `curl -sf https://horizon.stellar.lobstr.co/transactions/e9fac449cc62857305e9ebb0cec0f98076c96fa3187a011f404fc2eeb3283612`
  `curl -sf https://stellar-mainnet.gateway.tatum.io/transactions/e9fac449cc62857305e9ebb0cec0f98076c96fa3187a011f404fc2eeb3283612`

### F — agreeing dual evidence settles the reservation (in-memory guard, no payment sent)

- PASS · expected: settled=true, reservation status settled
- Outcome:  label=DUAL_SOURCE_AGREE state=— verified=—

### C — FAULT INJECTION disagreement: testnet hash vs mainnet second source fails closed

- PASS · expected: settled=false, state UNKNOWN, DUAL_SOURCE_DISAGREEMENT_UNVERIFIED, reservation still reserved
- Hash: `b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec`
- Fault injection: second source deliberately pointed at the mainnet Tatum origin while verifying a testnet hash (operator misconfiguration); both endpoints are real and read-only
- Outcome: source_disagreement label=DUAL_SOURCE_DISAGREEMENT_UNVERIFIED state=UNKNOWN verified=false
- Detail: Independent sources disagree on existence: sdf-testnet found the transaction, tatum-mainnet-misconfigured-as-testnet returned not_found. Outcome UNKNOWN/UNVERIFIED — the favourable source is never picked. Never settle or reissue on this.

### D — FAULT INJECTION unavailable: wrong-port second source, no single-source fallback

- PASS · expected: settled=false, state UNKNOWN, DUAL_SOURCE_UNAVAILABLE_UNKNOWN, reservation still reserved
- Hash: `b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec`
- Fault injection: second source deliberately pointed at port 8443 on the real SDF testnet Horizon host, where nothing serves Horizon (unreachable within the 6s deadline)
- Outcome: source_unavailable label=DUAL_SOURCE_UNAVAILABLE_UNKNOWN state=UNKNOWN verified=false
- Detail: HORIZON_UNAVAILABLE_STALE: tatum-testnet (horizon_error), sdf-testnet-wrong-port (horizon_timeout) did not corroborate; outcome UNKNOWN/UNVERIFIED, single-source evidence is not substituted. Never settle or reissue on this.

### E — both sources agree transaction absent (not settlement proof)

- PASS · expected: ok=false, outcome not_found, label DUAL_SOURCE_AGREE
- Hash: `0000000000000000000000000000000000000000000000000000000000000001`
- Outcome: not_found label=DUAL_SOURCE_AGREE state=UNKNOWN verified=false
- Detail: All independent sources agree: transaction not found. Agreement on absence is not settlement proof.

## Limits

- Operator-run, read-only: nothing signed, submitted, or settled on-chain; guard demonstrations are in-memory. Pilot 0, independent reviewer 0, not production-ready.
- Disagreement/unavailable cases are labelled fault injections against real endpoints (misconfigured network / wrong port); no real provider disagreement was observed, and none is claimed.
- Provider retention differs (SDF public mainnet ~1 year): an aged hash can be present on one source and absent on another, which correctly fails closed UNKNOWN instead of picking the favourable source.
- Public endpoints are unauthenticated and rate-limited by providers; production use needs provider agreements or self-hosted Horizon/RPC.

Machine-readable evidence: `docs/dual-horizon-live-evidence.json`. Reproduce: `node scripts/dual-horizon-live.mjs` (`--testnet-hash` / `--mainnet-hash` to corroborate other transactions).

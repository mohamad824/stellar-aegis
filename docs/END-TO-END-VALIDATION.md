# End-to-End Validation — five scenarios

Closed loop: VALIDATE -> AUTHORIZE -> EXECUTE (unsigned handoff) ->
MONITOR -> RECOVER -> VERIFY, one payment identity + evidence lineage.

Real testnet (operator-run, refetched 25 Dec 2026, dual Horizon
SDF+Tatum agree, `npm run verify:e2e` PASS 7/7):
1. Success: tx 064a80e597de1fa6882f0b7ab33f10ba7681e77314f1f99e92f88c665919fa4a ledger 6431135.
2. Duplicate: second reservation refused before signing (recorded-only,
   no ledger tx by design).
3. UNKNOWN: investigated by hash, resolved tx 19afc7f494e4c65fc58a47ac1b27ade957a644f520d3265cafaf2f85dcf0e043 ledger 6431138, zero blind reissues.
4. Failed recipient (missing trustline): failed tx 8e17731350e2924e974d243015454ec1b416455b58a807ee6e6c27c14be129e1 ledger 6431141, trustline 8130c464... ledger 6431142, corrected 46fe33e7... ledger 6431143.
5. Tampered evidence: receipt amount modified -> INVALID
   (`npm run demo:core`, SIMULATED; verifier tests cover bundles).

Labels: testnet = real ledger, operator-run, pilot 0. demo:core =
SIMULATED. Benchmarks = synthetic local. No mainnet payment claimed.

<!-- docs-consistency: v1
status: current
commit: 868bf7c
timestamp: 2026-12-25T12:50:00Z
reproduction: npm ci && ./verify.sh && npm run demo:core && npm run verify:e2e
result: synchronized to anchor a07e01d; JS 512 pass / 0 fail / 18 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

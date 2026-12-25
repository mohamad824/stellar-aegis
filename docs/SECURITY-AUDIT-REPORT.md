# Security audit — Stellar Praesidium real independent validation (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: d1e2371c87805589075c0bbd09c30c0c7ccad641
timestamp: 2026-12-25
reproduction: clean-clone probe run at baseline commit; matrix/commands recorded in body
result: probe A-E: 16 PASS, 5 INFO, 8 FINDING, 2 FAIL; confirmed findings fixed, regression 5/5 (body)
validation: operator-run
historical-reason: dated operator-run validation report (25 Dec 2026, baseline d1e2371); kept as evidence, superseded by later reports
-->

Baseline commit `d1e2371c87805589075c0bbd09c30c0c7ccad641`, clean clones in /tmp,
Node v24.22.1, npm 10.9.4, cargo/rustc 1.100.1, Linux x86_64, no Docker.
Reviewers were separate operator-run agents, NOT external reviewers; pilot 0.
Video held, BUIDL not submitted, no mainnet.

Confirmed findings (probe A-E: 16 PASS, 5 INFO, 8 FINDING, 2 FAIL):
- D4 Medium: recovery snapshot state/payout edited in file resumed as
  REISSUE_PROPOSED with swapped payout (chain untouched). FIXED: resume
  cross-checks state/payout/reissueCount against audit chain.
- B4 Medium: conditional claimable predicate bound as unconditional (SDK
  object predicate unchecked). FIXED: only exact unconditional binds.
- A6/A8 Low-Med: float amount compare collapsed 1-stroop diff at int64
  ceiling in payoutDigest/guardPlan. FIXED: BigInt stroopsExact.
- A4 Low: payoutKey delimiter injection (a|b/c == a/b|c). FIXED length-prefix.
- E4 Low: fetchTx hash path injection, no timeout. FIXED hex64 + 8s timeout.
- B1 not a vuln: testnet-built envelope bytes identical; gate pins passphrase,
  hash differs. Probe expectation corrected.
- Known limits (documented, not fixed): in-process signing authorization
  (cross-process replay needs shared guard), self-sealed receipt = integrity
  not authenticity without anchor/expected head, in-memory replay registry.
Regression: test/real-validation-regressions.test.mjs 5/5.
cargo audit: registry yanked-check timeouts locally; cargo deny advisories ok.
2 RUSTSEC host/test-only in soroban graph, not in deployed wasm (deny gate).

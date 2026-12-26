# Judge Reproduction — one command

```bash
git clone https://github.com/mohamad824/stellar-praesidium && cd stellar-praesidium && npm ci && ./verify.sh
```

Then: `npm run demo:core` (SIMULATED five scenarios),
`npm run verify:e2e` (refetch real testnet hashes, dual Horizon),
`node --test test/verifier.test.mjs` (six verifier statuses incl.
UNANCHORED), `npm test` (full JS suite; 18 environment-gated skips
reported). Expected: verify.sh PASS, demo outcomes SAFE/BLOCKED/
UNCERTAIN/VERIFIED/BLOCKED, E2E VERDICT PASS 7/7.
Requirements: Node >=22.13. Rust/PostgreSQL paths are CI-covered;
local Rust needs cargo. Pilot 0, reviewer 0, not production-ready.

<!-- docs-consistency: v1
status: current
commit: 868bf7c
timestamp: 2026-12-25T12:50:00Z
reproduction: npm ci && ./verify.sh && npm run demo:core && npm run verify:e2e
result: synchronized to anchor a07e01d; JS 507 pass / 0 fail / 18 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

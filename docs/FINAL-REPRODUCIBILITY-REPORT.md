# Final Reproducibility Report — Stellar Praesidium

<!-- docs-consistency: v1
status: historical
commit: 7666097
timestamp: 2026-12-25T12:27:00Z
reproduction: npm ci && npm test && node scripts/docs-consistency.mjs && node scripts/readiness-gate.mjs
result: JS 430 pass / 0 fail / 18 skipped operator-run; readiness PILOT-READY (TESTNET) not production; pilot 0 reviewer 0
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

## Clean-clone path
```
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium
npm ci
npm test                 # JS suite; PostgreSQL suites skip without AEGIS_PG_URL, run in CI
npm run demo:core        # SIMULATED, labelled
./verify.sh              # offline receipt verification
node scripts/readiness-gate.mjs
node scripts/docs-consistency.mjs
```
Node >= 22.13.0. Rust kernel tests run in CI
(`.github/workflows/ci.yml`, rust-quality); GitHub Actions execute
the real suites — no fake PASS markers, critical skips are named
(PostgreSQL without `AEGIS_PG_URL`).

## Proven vs not proven
Proven (operator-run): VALIDATE/PROTECT/RECOVER/VERIFY workflows,
duplicate races, UNKNOWN fail-closed, offline verification,
SDP 7.2.0 testnet deployment mapping + ledger verification
(ledger 6434451), 8/8 SDP negative tests fail closed.
Not proven: external operator pilot (0), independent reviewer (0),
external SDP tenant (0), mainnet operation, willingness-to-pay,
production readiness. Exactly-once distributed execution is not
claimed. Ephemeral Ed25519 signatures prove integrity relative to
a pinned key, not identity or claim truth; public keys must be
pinned via an independent channel.

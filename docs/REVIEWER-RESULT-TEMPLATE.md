# Independent reviewer result — template

<!-- docs-consistency: v1
status: current
commit: 2480274
timestamp: 2026-12-25T01:40:23Z
reproduction: npm run validate (reviewer fills this template)
result: template only — no independent reviewer result published yet (25 Dec 2026)
validation: operator-run
-->

**Status: no independent reviewer has published a reproduction yet
(25 Dec 2026).** This template is how that changes. Operator-run
results in TEST-RESULTS.md are not independent validation.

## One command

```
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium && npm ci
AEGIS_REVIEWER="<your name/handle>" npm run validate
```

Expected at final commit `f6191f9` or later: JS 123 pass / 0 fail /
16 skipped (PostgreSQL, CI-only), Rust 57/57, sample evidence bundle
verifies, demo runs simulated. The run writes `validation-report.json`.

## Checklist (tick only what you personally observed)

- [ ] Clean clone, `npm ci` lockfile-exact
- [ ] `npm run validate` exit 0, counts match expected above
- [ ] Tamper test: edit one byte of docs/TESTNET-EVIDENCE-10.json → verifier rejects
- [ ] Duplicate test: `npm run pilot` → second reservation refused
- [ ] No signing/submission/key code in product path (grep + read)
- [ ] Claims in CLAIMS.md match code you read; limits stated honestly

## Publish

Name/handle: <> · Date: <> · Commit: <> · Environment: <>
Result: PASS / FAIL · Deviations or failures (exact output): <>
Link to published report + validation-report.json: <>

A failed reproduction is as valuable as a passing one. Do not
silently fix things and report a pass.

# Independent reviewer result — template

<!-- docs-consistency: v1
status: current
commit: 4fbcdfa
timestamp: 2026-12-25T05:27:51Z
reproduction: npm run validate (reviewer fills this template)
result: synchronized to anchor 4fbcdfa; JS 344 pass / 0 fail / 18 skipped expected; template only — no independent reviewer result published yet (25 Dec 2026)
validation: operator-run
-->

**Status: no independent reviewer has published a reproduction yet
(25 Dec 2026). Pilot 0, independent reviewer 0, traction 0.** This
template is how that changes. Operator-run results in
TEST-RESULTS.md are not independent validation, and nothing in this
repository should be read as claiming otherwise.

Full package (threat model, assumptions, expected results, limits):
[INDEPENDENT-VALIDATION.md](INDEPENDENT-VALIDATION.md).

## One command

```
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium && npm ci
AEGIS_REVIEWER="<your name/handle>" npm run validate
```

`npm run validate` runs, in order: `npm run judge:path` (4 stages —
payment succeeds, duplicate rejected, UNKNOWN investigated without
reissue, failure repaired; expect 4/4 PASS), the JS suite (expect
JS suite: 344 pass / 0 fail / 18 skipped locally; the 18 PostgreSQL suites
skip without a server and run in CI — a local skip is not a pass),
the Rust kernel (expect **62 pass / 0 fail**), the evidence verifier
on the sample testnet bundle, and the simulated demo. It writes
`validation-report.json` with the exact commit. Requires Node
>= 22.13 and a Rust toolchain; no keys, no network for the suites,
nothing signed or submitted.

## Checklist (tick only what you personally observed)

- [ ] Clean clone, `npm ci` lockfile-exact, commit recorded
- [ ] `npm run validate` exit 0, counts match expected above
- [ ] `npm run judge:path` 4/4 PASS (success / duplicate rejected /
      UNKNOWN investigated / recovery repaired)
- [ ] Tamper test: edit one byte of docs/TESTNET-EVIDENCE-10.json → verifier rejects
- [ ] Duplicate test: `npm run pilot` → second reservation refused
- [ ] Key lifecycle: `node --test test/operator-key-rotation.test.mjs`
      → rotation preserves pre-rotation certificates, revocation
      refuses the compromise window, tampered registry fails closed
- [ ] No signing/submission/key code in product path (grep + read)
- [ ] Claims in CLAIMS.md match code you read; limits stated honestly

## Publication checklist

Publish the result — pass or fail — anywhere public and linkable.
A failed reproduction is as valuable as a passing one; do not
silently fix things and report a pass.

- [ ] Name/handle and date stated; relationship to the author
      disclosed (independent means not the author, not paid by the
      author to pass it — disclose any payment either way)
- [ ] Exact commit hash and environment versions
      (`node --version`, `cargo --version`, OS, PostgreSQL if run)
- [ ] Exact commands run, unedited full outputs attached or linked,
      including failures and skips labelled as such
- [ ] `validation-report.json` from the run attached or linked
- [ ] Each checklist item above marked observed / not observed /
      deviated, with the deviation output quoted
- [ ] Any additional attacks tried, and their outcomes
- [ ] Verdict in your own words ("reproduced, claims hold within
      stated limits" / "could not reproduce X" are both complete)
- [ ] Link sent to the repository (issue or PR adding the link is
      welcome; the report itself stays wherever you published it)

## Publish

Name/handle: <> · Date: <> · Commit: <> · Environment: <>
Result: PASS / FAIL · Deviations or failures (exact output): <>
Link to published report + validation-report.json: <>

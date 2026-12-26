# Independent reviewer result — template

<!-- docs-consistency: v1
status: current
commit: f619322
timestamp: 2026-12-25T20:40:00Z
reproduction: npm run validate (reviewer fills this template)
result: synchronized to anchor f619322; JS 579 pass / 0 fail / 31 skipped expected; template only — no independent reviewer result published yet (25 Dec 2026)
validation: operator-run
-->

**Status: no independent reviewer has published a reproduction yet
(25 Dec 2026). Pilot 0, independent reviewer 0, traction 0, no
security audit, not production-ready.** This template
(docs/REVIEWER-RESULT-TEMPLATE.md) is how that changes: the package
is ready for an independent party, and independent reviewer
remains 0 until someone other than the author runs it and
publishes the result. Operator-run results in TEST-RESULTS.md are
not independent validation, and nothing in this repository should
be read as claiming otherwise.

Full package (threat model, assumptions, expected results, limits):
[INDEPENDENT-VALIDATION.md](INDEPENDENT-VALIDATION.md).

## One command

From a clean machine, one command (clone + lockfile-exact install
+ full validation):

```bash
git clone https://github.com/mohamad824/stellar-praesidium && cd stellar-praesidium && npm ci && AEGIS_REVIEWER="<your name/handle>" npm run validate
```

Already cloned and installed? The validation itself is the single
command `AEGIS_REVIEWER="<your name/handle>" npm run validate`.

## Expected output

Exit code **0**, five `PASS` lines in this order, then the commit
and report lines:

| Step | Expected |
|---|---|
| Judge path | `PASS Judge path (expect 4/4 PASS: success, duplicate rejected, UNKNOWN investigated, recovery repaired)` |
| JS suite | `PASS JS suite (expect 579 pass / 0 fail / 31 skipped without AEGIS_PG_URL; PostgreSQL suites run in CI)` — JS suite: 579 pass / 0 fail / 31 skipped locally; the 18 PostgreSQL suites skip without a server and run in CI, a local skip is not a pass |
| Rust kernel | `PASS Rust kernel (expect 62 pass / 0 fail)` |
| Evidence verifier | `PASS Evidence verifier on sample bundle` |
| Demo | `PASS Demo (simulated, nothing signed/submitted)` |
| Report | `Commit <full HEAD sha>` and `Wrote validation-report.json — publish it (pass or fail) using docs/REVIEWER-RESULT-TEMPLATE.md`; `validation-report.json` carries the exact commit, your `AEGIS_REVIEWER` name, per-step results, and `independent: false` (it becomes independent evidence only when you, not the author, publish it) |

Any `FAIL` line, a different count, or a non-zero exit is a
finding: publish it exactly as observed, do not silently fix and
re-run to a pass. Requires Node >= 22.13 and a Rust toolchain; no
keys, no network for the suites, nothing signed or submitted.

## Checklist (tick only what you personally observed)

- [ ] Clean clone, `npm ci` lockfile-exact, commit recorded
- [ ] `npm run validate` exit 0, counts match expected above
- [ ] `npm run judge:path` 4/4 PASS (success / duplicate rejected /
      UNKNOWN investigated / recovery repaired)
- [ ] Tamper test: edit one byte of docs/TESTNET-EVIDENCE-10.json → verifier rejects
- [ ] Duplicate test: `npm run pilot` → second reservation refused
- [ ] Key lifecycle: `node --test test/operator-key-rotation.test.mjs`
      → operator key rotation/revocation registry (append-only
      hash-chained, pinned registry admin key, proof of
      possession; operator-run ceremony drill with ephemeral keys run 25 Dec 2026 (19/19, testnet-anchored, docs/KEY-ROTATION-CEREMONY-20261225.md), not a production ceremony): rotation
      preserves pre-rotation certificates, revocation refuses the
      compromise window, tampered registry fails closed
- [ ] Signing boundary + dual-Horizon:
      `node --test test/signing-and-recovery-states.test.mjs test/p1-dual-shared-tenant-idempotency.test.mjs`
      → authorization in-process only, burn shared cross-process
      on one host, dual-source disagreement UNKNOWN/UNVERIFIED
- [ ] Docs semantic gate: `npm run docs:check` → 0 failed (key
      claims mean the same thing across the living sync set)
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

## RIVF reviewer path (primary, Python-only)

`./verify.sh` is the primary external-reviewer path: python3 stdlib only,
no npm/network/secret. Expected: adversarial 11/11 suites (88 checks), blind 80/80
(seed of your choice via `RIVF_SEED=<your-seed> ./verify.sh`), SUMMARY
[PASS] lines, `RESULT: PASS`, exit 0. Publish: your seed, exact commit
(`git rev-parse HEAD`), SUMMARY block, issuer shown (stable pinned vs
ephemeral — ephemeral proves integrity only, not identity), and link to
your `reports/rivf-report.json`. Failures: publish them too — a FAIL with
the exact error is valid reviewer evidence. Note: the run rewrites
`reports/environment.json` + `reports/rivf-report.json` in your clone;
that diff is your result. Three commits may be visible (HEAD, docs anchor,
committed RIVF report anchor) — state HEAD as your reference.

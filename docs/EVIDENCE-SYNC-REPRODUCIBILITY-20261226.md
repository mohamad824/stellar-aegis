# Evidence synchronization + independent reproducibility — 26 Dec 2026

<!-- docs-consistency: v1
status: historical
commit: 23874ae
timestamp: 2026-12-26
reproduction: git clone https://github.com/mohamad824/stellar-praesidium && cd stellar-praesidium && RIVF_SEED=<your-own-seed> ./verify.sh && python3 -m json.tool independent-validation/reports/test-results.json && npm run docs:check
result: synchronized to anchor 23874ae; JS 513 pass / 0 fail / 18 skipped operator-run; evidence drift fixed and gate-extended; fresh-seed author-run PASS adversarial 11/11 suites (88 checks), blind 80/80, raw JSON recorded; pilot 0, independent reviewer 0; video held, BUIDL not submitted
validation: operator-run
historical-reason: dated 26 Dec 2026 evidence-sync audit and fresh-seed author-run at anchor 23874ae (JS 513); living docs re-synced the same day to anchor 896bdcb (JS 514) after a parallel chaos/demo product commit; this report preserves the audit and run provenance at 23874ae
-->

Operator-run (author-run) throughout. Pilot 0, independent reviewer
0, no security audit, not production-ready. Video held by Zul;
BUIDL not submitted. Nothing in this report is independent
validation: it is the package and the evidence an outside reviewer
can rerun with their own seed.

## Anchor vs docs-sync commit (how to read commit citations)

- **Product anchor** `23874ae` — newest commit touching product
  paths (`src/`, `rust/`, `contracts/`, `bin/`, `demo/`, `ts/`,
  `types/`, `test/`, `scripts/`, `package*.json`, demo HTML). Its
  subject states the canonical count: JS 513 pass / 0 fail /
  18 skipped, agreeing with `scripts/validate.mjs`.
- **Docs-sync commits** (this report included) cite the anchor in
  their headers and do not move it; documentation-only changes
  cannot change behaviour or counts. A product commit cannot
  self-certify in its own diff — the follow-up sync commit is what
  makes the citation true, and the next product commit turns
  `npm run docs:check` red until re-synced.
- **Package anchor** for `independent-validation/reports/` is the
  newest commit touching package code (`verifier/`, `adversarial/`,
  `blind/`, `tools/`, `reproduce.sh`); the committed
  `rivf-report.json` must cite it. Here package anchor = product
  anchor `23874ae`, so the fresh-seed reports below cite the same
  commit the living docs cite.
- **Evidence manifest** `docs/EVIDENCE-MANIFEST.json` records
  `generatedFromCommit` (generation HEAD) plus per-artifact
  `commit`/`commitSource` (recorded in artifact, else last-touch).
  Hashes are re-verified by the gate; a changed artifact without
  regeneration fails CI as stale evidence.

## Drift found by this audit (gate was green) and fixed

| # | Drift | Fix |
|---|---|---|
| 1 | 22 `status: current` docs (BUIDL draft, INDEX, JUDGE-REPRODUCTION, OPERATOR, positioning/quickstart/customer set, …) stated JS 513 beside "anchor `a07e01d`" — the JS 489 product commit — after a bulk count update | Re-synced header result + `commit:` + timestamp to anchor `23874ae`; gate now rejects a current header result citing a non-anchor, and body text attributing the canonical count to a non-anchor |
| 2 | Adversarial counts stale on living surfaces: `docs/INDEPENDENT-VALIDATION.md` "ten adversarial suites (79 checks)", REVIEWER template / BUIDL / DEMO-SCRIPT / EXTERNAL-REVIEW-PACKAGE / TOP5 / `judge.html` 10/10 + 79, RIVF.md 10 classes, IV README tree 10 suites (missing `signed-receipt-merkle-intent`), `EVIDENCE-METRICS.json` + its generator hardcoded 10/10 / 79. Shipped package: **11 suites / 88 checks** | All surfaces corrected to 11/11 (88 checks); `scripts/evidence-metrics.mjs` now derives suites/checks/blind from shipped files + committed reports and fails on mismatch; readiness-gate evidence string no longer hardcodes a count; gate scans the living-surface list (`ADVERSARIAL_SURFACES`) |
| 3 | `docs/EXTERNAL-REVIEW-PACKAGE.md` body: `npm test # JS 422` under a JS 513 header | Corrected to JS 513 |
| 4 | `docs/INDEPENDENT-VALIDATION.json` `historicalStages` ended "JS391 at anchor 5529e69 (current)" | Stages extended (JS489 `a07e01d`, JS512 `5607629`, all historical; current JS513 `23874ae`); gate forbids "(current)" in `historicalStages` |
| 5 | `docs/P0-COUNT-CONSISTENCY-20261226.md` (current) paired JS 513 with anchor `a07e01d`, said "synced to 489" and "(512 tests)", and its x402 section (mapping-only) was superseded by the live x402 report | Relabelled `status: historical` with the drift named in `historical-reason`; content preserved as a dated snapshot |
| 6 | `docs/REPRODUCIBILITY-OPERATOR-PILOT-20261226.md` (current) claimed JS 513 at commit `8e91698` (JS 512-era anchor `a538a07`) | Relabelled historical with reason; superseded by this report's fresh-seed run at the anchor |
| 7 | `docs/MARKET_FIT_REPORT.md` body "At anchor `646d028`: JS suite: 513"; TOP5 "Canonical claims at anchor 5529e69" | Re-cited to anchor `23874ae` |
| 8 | Blind reproducibility recorded only a summary line: no raw seed string, no per-check JSON, no unedited output in `test-results.json` | `blind_cases.py` emits raw JSON (`rawSeed`, derived `seed`, `passed`/`total`, per-check `checks`); `reproduce.sh` records `blindCases.raw` + `blindCases.output` in `test-results.json` and inside the signed `rivf-report.json`, and PASS now requires the raw JSON all-pass; gate rejects committed reports without consistent raw blind JSON |

Dated snapshot reports (historical) keep their stage counts and
anchors — that is provenance, not drift. Living docs cite the
anchor; dated evidence records cite their run commit in the header
`commit:` field and make no anchor claim in `result:`.

## Reproduce it yourself (exact commands, your own seed)

```bash
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium
git rev-parse HEAD
RIVF_SEED=<your-own-seed> ./verify.sh
python3 -m json.tool independent-validation/reports/test-results.json
python3 -m json.tool independent-validation/reports/rivf-report.json
npm run docs:check
```

Requirements for `./verify.sh`: python3 >= 3.9, standard library
only — no pip/npm install, no network, no secret, no account, and
no main-implementation code is imported. Any seed string works
(words, not just numbers); blind cases are generated from it, so a
seed the author never saw still must verify valid constructions
and reject every mutation. Expected: adversarial 11/11 suites
(88 checks), blind 80/80 for your seed, bundle/certificate/
recovery `VERIFIED`, `RESULT: PASS`, exit 0. Raw results land in
`independent-validation/reports/test-results.json`
(`adversarial[]` per-suite output, `blindCases.raw` per-check JSON
with your exact seed string, `blindCases.output` unedited stdout)
and the signed `independent-validation/reports/rivf-report.json`.
Publish your seed, exact commit, SUMMARY block, and the reports
diff — pass or fail. That publication, not this report, would be
independent validation.

## Fresh-seed author-run recorded here (operator-run, not independent)

Run by the author on 26 Dec 2026 at anchor
`23874aed1b80aa58ffc4cbfeaba8ac0b60ed2b5d` with a seed not used
before, to prove the path above works end to end:

```bash
RIVF_SEED=praesidium-fresh-seed-20261226-a1 ./verify.sh
```

Raw output (unedited SUMMARY; full stdout and per-check JSON are
committed in `independent-validation/reports/test-results.json`
and the signed `rivf-report.json`):

```text
Stellar Praesidium — independent verification (judge run)
commit: 23874aed1b80aa58ffc4cbfeaba8ac0b60ed2b5d
[PASS] evidence bundle: VERIFIED
[PASS] signed certificate: VERIFIED
[PASS] recovery/failover evidence: VERIFIED (duplicateSettlement=0, acked writes present, stale leader fenced)
duplicate-settlement: 4/4 PASS
forged-receipt: 9/9 PASS
horizon-disagreement: 6/6 PASS
invalid-signature: 5/5 PASS
network-partition: 7/7 PASS
recovery-acked-write: 17/17 PASS
replay-attack: 4/4 PASS
signed-receipt-merkle-intent: 9/9 PASS
split-brain: 4/4 PASS
stale-leader: 5/5 PASS
tampered-evidence: 18/18 PASS
blind-cases seed=9879830171036278511: 80/80 PASS

=== SUMMARY ===
[PASS] evidence bundle
[PASS] signed certificate
[PASS] recovery/failover evidence
[PASS] adversarial 11/11 suites
[PASS] blind seed cases (blind-cases seed=9879830171036278511: 80/80 PASS)
commit: 23874aed1b80aa58ffc4cbfeaba8ac0b60ed2b5d
RESULT: PASS
```

Exit code 0. Raw blind JSON recorded in the committed reports:
`rawSeed: "praesidium-fresh-seed-20261226-a1"`,
`seed: 9879830171036278511`, `passed: 80`, `total: 80`, 80
per-check entries all `pass: true`. Report issuer:
`praesidium-operator-2026` (stable pinned operator key; signature
proves integrity/origin relative to the pinned key, not truth of
claims and not independence).

## Anti-drift gate additions (`npm run docs:check`, CI)

`scripts/docs-consistency.mjs` (+ assertions in
`test/docs-consistency.test.mjs`, no new test cases, JS count
unchanged):

1. Current header `result:` anchor citation must equal the product
   anchor; body attribution of the canonical JS count to another
   anchor is rejected (historical stage pairings pass).
2. Living adversarial surfaces (`ADVERSARIAL_SURFACES`: INDEPENDENT-
   VALIDATION, REVIEWER template, BUIDL draft, DEMO-SCRIPT,
   EXTERNAL-REVIEW-PACKAGE, TOP5, EVIDENCE-METRICS, RIVF.md,
   judge.html) must state the shipped suite/check counts.
3. `EVIDENCE-METRICS.json` adversarial/blind strings must equal the
   derived package counts.
4. Committed `test-results.json` must carry consistent raw blind
   JSON (seed string, derived seed, per-check outcomes, output).
5. `INDEPENDENT-VALIDATION.json` `historicalStages` may not mark a
   stage "(current)".

JS suite: 513 pass / 0 fail / 18 skipped at anchor `23874ae`
operator-run (PostgreSQL suites run in CI). Pilot 0, independent
reviewer 0, not production-ready.

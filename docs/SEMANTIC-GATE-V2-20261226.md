# Semantic Documentation Gate V2 — 26 Dec 2026

<!-- docs-consistency: v1
status: current
commit: 20c577a
timestamp: 2026-12-26
reproduction: npm run docs:check && npm test && npm run judge:path && npm run validate
result: semantic gate V2 at anchor 20c577a; JS 597 pass / 0 fail / 31 skipped, Rust 62 pass / 0 fail, judge:path 4/4 PASS, validate 5/5 PASS, docs gate 198 checked 0 failed; pilot 0, independent reviewer 0, not production-ready
validation: operator-run
-->

Operator-run. Pilot 0, independent reviewer 0, no security audit,
not production-ready. Video held; BUIDL not submitted. Baseline
HEAD `c3beb39`, product anchor `20c577a` (gate tooling and docs
only; anchor and JS count unchanged).

## Canonical truth enforced

A. In-memory unsigned authorization: single-process only.
B. File-backed signed authorization and file burn: cross-process
on one host/shared filesystem, not multi-host.
C. PostgreSQL-backed signed authorization and PostgreSQL burn:
shared across hosts using the same PostgreSQL database; not
proof of production HA.

## What changed

- Exact outdated locations replaced (not appended): README.md
  Execute section and honest-limits paragraph, SECURITY.md
  signing-boundary bullets and limits, CLAIMS.md Execute row,
  P1 shared-burn row and Signing boundary row — each now names
  the file form as form B and states the PostgreSQL form C in
  the same statement. The same unqualified ceiling phrasing was
  corrected in docs/BUIDL-DRAFT.md, docs/INDEPENDENT-VALIDATION.md,
  docs/INDEPENDENT-VALIDATION.json, docs/JUDGE-BRIEFING.md and
  docs/TOP5_TECHNICAL_REPORT.md; evidence manifest regenerated.
- `scripts/docs-consistency.mjs` V2: every claim occurrence is
  validated at clause level (split on sentence ends, semicolons
  and table pipes); `allowIf` qualifiers/negations are tested
  only in a narrow window around the match, never the whole
  sentence or document; historical exemption is clause-local, so
  a historical label cannot hide a current contradictory clause.
  New forbidden forms: unqualified signed/signing authorization
  or durable-registry one-host ceilings, unqualified burn-registry
  ceilings, and misdescribed ceilings for the PostgreSQL forms. The truth scan now walks every
  status:current Markdown file in the tree, not only the sync set.
- Adversarial fixtures in `test/docs-consistency.test.mjs`:
  correct A/B/C plus outdated claim, PostgreSQL-as-single-host,
  forbidden fixture file-as-multi-host, forbidden fixture PostgreSQL-burn-as-file-only, separate-
  paragraph contradiction, table-hidden and long-sentence-hidden
  contradictions, historical-label hiding a current claim — all
  fail; clearly labelled historical snapshots pass.

## Verification (operator-run, 26 Dec 2026)

- Gate before doc fixes: failed on the real contradictions in
  README/SECURITY/CLAIMS/BUIDL-DRAFT/INDEPENDENT-VALIDATION/
  JUDGE-BRIEFING/TOP5; after fixes docs gate 198 checked, 0 failed.
- `npm test`: JS 597 pass / 0 fail / 31 skipped (skipped are
  PostgreSQL/environment-gated, run in CI).
- `npm run judge:path`: 4/4 PASS. `npm run validate`: 5/5 PASS
  (first run failed the Rust step only because cargo was not on
  PATH in that shell; rerun with correct PATH passed, no code
  change). `cargo test`: Rust 62 pass / 0 fail.

Remaining limitations: pilot 0, reviewer 0, no security audit,
WTP unmeasured, not production-ready, production HA not proven.
The gate is a curated claim registry, not NLP: new mechanisms or
limits must be added to it in the same change.

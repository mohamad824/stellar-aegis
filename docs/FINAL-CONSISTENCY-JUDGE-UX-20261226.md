# Final Consistency & Judge UX Fix — 26 Dec 2026

<!-- docs-consistency: v1
status: historical
historical-reason: dated final consistency report 26 Dec 2026
commit: 2b3951e
timestamp: 2026-12-26T09:50:00Z
reproduction: npm test && npm run judge:path && npm run judge && npm run validate && npm run docs:check
result: JS 588 pass / 0 fail / 31 skipped operator-run; judge:path 4/4 PASS; judge 8 PASS / 1 UNVERIFIED / 0 FAIL
validation: operator-run
-->

One product, three pillars: PROTECT → RECOVER → VERIFY, with validation
as the first step inside Protect.

## Changes

- **Navigation fixed on every HTML page** (index, start, compare,
  dashboard, evidence, judge, live, verify): primary nav is exactly
  Overview / Protect / Recover / Verify; Integrations, Security,
  settlement evidence, Documentation and Settings live under
  "Advanced details". The old eight-item menu is gone from onboarding
  and landing pages; evidence/judge/live/verify gained the same nav.
- **Identity confusion removed:** judge.html, evidence.html and
  live.html no longer present VALIDATE as a fourth pillar (three
  pillar cards on judge.html; "validate first, inside Protect").
  GateCheck/SettleBack are explicitly labelled historical engine
  names, not separate active products, in SECURITY.md and CLAIMS.md
  (technical reference already carried the provenance note).
- **Dashboard hierarchy:** a "60-second demo: duplicate blocked →
  UNKNOWN held → settlement verified" call-to-action sits directly
  under the headline, above Overview, beside the SDP/Horizon
  comparison link. Screenshots verified visually:
  `docs/ux/final-consistency-dashboard-1280.png`,
  `docs/ux/final-consistency-judge-1280.png` (KPI cards are empty in
  the file:// screenshot because they render from a JS module; the
  live page populates them).
- **Claims re-synced:** canonical count JS 588 pass / 0 fail /
  31 skipped at anchor `2b3951e` across all current documents;
  evidence manifest and metrics regenerated from the anchor.
  One old assertion that locked the four-stage flow on judge.html
  was updated to assert the three-pillar identity instead.
- New regression suite `test/final-consistency-nav.test.mjs` (4 tests):
  nav shape on all eight pages, VALIDATE not a pillar, demo CTA
  placement, historical labels.

## Verification (operator-run, 26 Dec 2026)

- `npm test`: JS 588 pass / 0 fail / 31 skipped (PostgreSQL suites
  run in CI, never counted as passed locally). An earlier run failed
  two file-writing tests with ENOSPC because /tmp was 100% full of
  stale clones; after cleanup the suite is green — environment, not
  code.
- `npm run judge:path`: 4/4 PASS. `npm run judge`: 8 PASS /
  1 UNVERIFIED (testnet anchor reference-only in that run) / 0 FAIL.
- Docs consistency gate and `npm run validate`: see CI on the sync
  commit.

## Remaining limitations (unchanged, stated plainly)

Pilot 0, independent reviewer 0, security audit 0, willingness-to-pay
not measured, not production-ready, shared PostgreSQL is not proof
of production HA. Video held; BUIDL not submitted.

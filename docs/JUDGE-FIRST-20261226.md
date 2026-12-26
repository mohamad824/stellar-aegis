# Judge-first documentation & UX simplification — 26 Dec 2026

<!-- docs-consistency: v1
status: current
commit: 2b3951e
timestamp: 2026-12-26T08:40:00Z
reproduction: npm run judge:path && npm run docs:check
result: synchronized to anchor 2b3951e; JS 588 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

## What changed

- **README** restructured in judge order: name + tagline
  ("Never Lose Track of a Stellar Payout."), one-sentence description,
  problem, three benefits, how it works (VALIDATE → PROTECT → RECOVER →
  VERIFY), real dashboard screenshot (labelled SIMULATION data),
  5-step quick start, proof + honest status, plain-language glossary,
  then technical documentation. The previous front screen repeated the
  same claims four times and opened with internal detail; those
  paragraphs were removed from the front, and the technical blocks
  (evidence environments, strict configuration, signing authorization
  A/B/C, canonical counts) remain intact below "Technical
  documentation". No documentation was deleted.
- **Landing page** hero now leads with the positioning headline and
  subheadline; primary CTA "Try the Demo", secondary "How It Works",
  plain-language guide still linked before the live testnet demo.
  Added an explicit "The problem" section (duplicate payouts, uncertain
  outcomes, unverifiable payments); the 500-payment scenario is
  labelled "Demo scenario"; "Honest limits" renamed "Trust &
  limitations" with non-custodial stated first. Duplicated hero
  paragraphs and a jargon chip were removed.
- **docs/JUDGE-GUIDE.md** added: four 15-second sections, how to verify
  the demo, and proven / simulated / not-yet-validated table.
- **Glossary** added to README: idempotency, UNKNOWN outcome, replay
  protection, ledger-backed evidence, settlement verification,
  fail-closed, multi-operator, PostgreSQL shared registry — each in
  plain language. Technical terms remain in engineering docs.
- **Regression tests** `test/judge-first.test.mjs` (3 tests): README
  judge order + no internal jargon in the front + screenshot file
  exists; landing hierarchy + CTA order; JUDGE-GUIDE coverage.
  One existing assertion updated for the renamed demo-scenario heading.

## Verification (operator-run, 26 Dec 2026)

- Screenshots rendered in headless Chromium and inspected visually:
  `docs/ux/judge-index-1280.png`, `docs/ux/judge-index-390.png` —
  headline, subheadline, CTAs, benefits, and problem cards readable;
  no horizontal overflow on mobile.
- Internal links in README, JUDGE-GUIDE, and index checked: no broken
  file links (data-URI favicon and a JS template href excluded).
- `npm run judge:path`: 4/4 PASS.
- Docs gate and full test suite: see canonical count in README
  (JS 588 pass / 0 fail / 31 skipped at the anchor this report was
  written against; PostgreSQL suites run in CI).

## Remaining limitations

Pilot operator 0, independent reviewer 0, security audit 0,
willingness-to-pay not measured, not production-ready, shared
PostgreSQL is not proof of production HA. Simplification changed
explanation only — no product behaviour, security control, or test
coverage was removed.

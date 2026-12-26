# Ultimate Self-Contained Upgrade — Stellar Praesidium (26 Dec 2026)

<!-- docs-consistency: v1
status: current
commit: d8b4a51
timestamp: 2026-12-26T11:13:00Z
reproduction: npm run judge:path && node scripts/roi-model.mjs --payouts 500 --unknown-rate 0.01
result: synchronized to anchor d8b4a51; JS 602 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

Audit against the mission found two real gaps; the rest was already
implemented and verified in prior rounds (three pillars, Rust kernel,
PostgreSQL registries, Soroban anchor, differentiation matrix, judge
package, semantic docs gate). No feature bloat added.

## Implemented this round

1. **ROI calculator fully editable** (`scripts/roi-model.mjs`): every
   assumption is a CLI flag (`--payouts --avg-usd --unknown-rate
   --duplicate-rate --manual-minutes --ops-usd-hour --recovery-rate`);
   unknown flags and non-numeric values are rejected. A `zero`
   zero-benefit scenario now prints first: $0.00/mo claimed. Scenarios
   remain ILLUSTRATIVE — no measured customer savings, WTP not measured.
2. **First screen** (`index.html`): "Prevent duplicate Stellar payouts.
   Recover uncertain outcomes. Verify what actually settled." now leads
   the hero, above the marketplace-timeout problem statement.
   Screenshots verified visually: `docs/ux/ultimate-index-1280.png`,
   `docs/ux/ultimate-index-390.png` (mobile, no horizontal overflow).

## Honest scores (operator-run evidence only)

Code Quality 9.0 · Innovation 8.5 · Working Product 9.0 · Security 9.0 ·
UX 9.0 · Stellar Integration 9.0 · Judge Clarity 9.0 · Market Fit 5.5.
Total ±8.4/10 — not 9.5. Pilot 0, independent reviewer 0, security
audit 0, WTP not measured, not production-ready, shared PostgreSQL is
not proof of production HA. No code change can fabricate the missing
external evidence; the next real mover is one external operator running
the self-service pilot kit.

## Odds if submitted (field-calibrated estimate, not a promise)

Top 50 75–88% · Top 25 55–70% · Top 10 32–47% · Top 5 14–24%.
Basis: 791 builds / ~95 sampled / ~15–20 at-or-above class (23 Dec),
rubric Working 30 / Innovation 25 / Market 25 / Code 20, shared
pilot-0 weakness across entries. Without submission: 0%.

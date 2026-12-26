<!-- docs-consistency: v1
status: historical
commit: 3a6c643
timestamp: 2026-12-26
reproduction: node --test test/ux-ui.test.mjs test/ux-onboarding.test.mjs && npm run docs:check
result: synchronized to anchor 3a6c643; JS 569 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
historical-reason: dated stage report at anchor 3a6c643 (26 Dec 2026); superseded as current claim by anchor 9797949 truth audit, body preserved as dated evidence
-->
# UX/UI Redesign Report — 26 Dec 2026

## Files changed
- `assets/praesidium.css` (new) — design-token system: deep-navy dark +
  light theme, status system, nav, stages, forms, tables, dialogs,
  responsive breakpoints, reduced-motion, visible focus.
- `assets/payment-demo.mjs` (new) — pure, unit-tested demo logic:
  labelled demo dataset, input validation, duplicate/large-amount
  classification, summary + filter/sort. Simulation only; no keys,
  no signing, no submission.
- `dashboard.html` (new) — operations dashboard: Overview KPIs computed
  from the labelled demo dataset, VALIDATE → PROTECT → RECOVER → VERIFY
  workflow, payment form with plain-language validation and a
  confirmation dialog, duplicate-reference blocking, UNKNOWN recovery
  investigation, recent activity with search/filter/sort/detail dialog
  and copy-evidence action, system status (live read-only Horizon
  testnet check; database honestly "Unavailable in static demo"),
  Integrations/Security/Settings sections, theme toggle.
- `index.html`, `start.html` — shared top navigation (Overview,
  Payments, Recovery, Settlement Evidence, Integrations, Security,
  Documentation, Settings), skip link, dashboard entry point;
  start page gained progressbar semantics and plain-language tooltips.
- `test/ux-ui.test.mjs` (new, 4 tests); `test/ux-onboarding.test.mjs`
  and `test/chaos-observability.test.mjs` adjusted for the new nav/main.

## Design decisions
- Premium fintech infrastructure, not crypto-casino: deep navy,
  restrained green/blue accents, no decorative glow on the dashboard.
- Status is never color alone: every status carries a dot, a readable
  label, and an explanation (Ready / Needs attention / Blocked /
  Unknown outcome / Verified settled / Unverified).
- Environment is always labelled: SIMULATION — DEMO DATA vs
  REAL TESTNET vs unavailable. Demo metrics are computed from the
  visible demo dataset and say so; no fabricated production metrics.
- Every control does something real: search/filter/sort, detail
  dialog, copy evidence id, theme toggle, live Horizon connectivity
  check with honest failure state, form validation with field errors.
- Security copy is plain and repeated: never holds keys, never signs,
  never submits, never blindly resend UNKNOWN. No secret is ever asked.

## UX problems solved
- No operational surface existed: judges/operators had landing +
  onboarding but no dashboard, payment workflow, or activity view.
- No shared design system: each page carried its own inline styles.
- Status vocabulary was scattered (GO/WILL FAIL/UNKNOWN/UNVERIFIED);
  the dashboard presents one consistent operator vocabulary.
- Navigation/IA absent; advanced material now sits in expandable
  Integrations/Security sections instead of overwhelming operators.

## Screens tested (screenshots in docs/ux/)
- Before: `before-index-1280.png`, `before-start-390.png`.
- After: `after-dashboard-1280.png`, `after-dashboard-768.png`,
  `after-dashboard-390.png`, `after-index-1280.png`,
  `after-start-390.png` — rendered headless Chromium, inspected
  visually: no horizontal overflow at 390/768/1280, KPIs and stages
  stack correctly, nav wraps on mobile.

## Accessibility findings
- Skip link, semantic landmarks, aria-live result regions,
  role="alert" field errors, aria-invalid, labelled controls,
  progressbar semantics on the onboarding checklist, visible
  focus outlines, prefers-reduced-motion respected, dialogs use
  native <dialog> (Esc/backdrop handled by the platform).
- Not yet done: full screen-reader pass and automated axe audit;
  contrast chosen for AA on body text in both themes but not
  machine-verified. Stated plainly, not claimed.

## Test results
- `test/ux-ui.test.mjs`: 4/4 pass (validation, duplicate blocked,
  summary/filter/sort, IA + honest labels, tokens/themes/responsive).
- Full suite at anchor: JS 569 pass / 0 fail / 31 skipped
  (PostgreSQL suites run in CI). judge:path 4/4 PASS.

## Remaining limitations
- Dashboard data is labelled simulation; there is no backend behind
  the static page, and the page says so (database unavailable).
- Live payment execution remains on live.html (testnet); the
  dashboard workflow is a safe simulation of the same stages.
- Pilot 0, independent reviewer 0, no security audit — unchanged
  and stated on the dashboard itself.

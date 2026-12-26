# Hero concise — one headline, one explanation — 26 Dec 2026

<!-- docs-consistency: v1
status: current
commit: 7bc9f5d
timestamp: 2026-12-26T12:15:00Z
reproduction: npm test && npm run judge:path && node scripts/docs-consistency.mjs
result: JS 611 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

The landing hero repeated the same three benefits five times: a
tagline, a bold lede, the positioning paragraph, a
PROTECT → RECOVER → VERIFY flow-note, and three benefit cards. It now
carries exactly one headline and one explanation paragraph:

> **Never Lose Track of a Stellar Payout.**
> A marketplace pays hundreds of sellers. One network timeout creates
> uncertainty: was the seller paid or not? Payment assurance
> infrastructure for marketplace payout operators. It prevents
> duplicate payouts, safely recovers uncertain payment outcomes, and
> provides verifiable settlement evidence on Stellar.

The two primary CTAs (Try Interactive Demo, How It Works) and the
honest-status chips (version, JS suite count, pilot 0 / independent
reviewer 0 / not production-ready, judge path) stay. The pillars are
named below the hero (problem cards, workflow note, how-it-works
stages), not repeated inside it. `id="how"` moved to the
how-it-works heading so the secondary CTA still lands there. The meta
description was shortened to match.

Regression coverage: the final-remediation hero test now asserts one
`<h1>`, exactly one explanation paragraph, no tagline or benefit
cards in the hero, and each benefit word (duplicate, uncertain,
settlement) stated exactly once there; the judge-first landing test
expects the single explanation instead of the removed tagline.

Screenshots verified visually, desktop and mobile, no overflow:
[docs/ux/hero-concise-index-1280.png](ux/hero-concise-index-1280.png),
[docs/ux/hero-concise-index-390.png](ux/hero-concise-index-390.png).

## Architecture-consistency audit (same pass)

Checked every judge-facing surface (README, ARCHITECTURE, SECURITY,
CLAIMS, INTEGRATION, JUDGE-GUIDE, index/dashboard/start/judge/compare)
for contradictory claims; none found:

- **Rust is the authoritative decision specification, not a JS
  runtime dependency.** ARCHITECTURE.md's execution-paths table states
  the judge demo and SDK/CLI/REST/MCP run JavaScript only and never
  spawn Rust; equivalence is proven by parity/differential suites.
- **Complement, not replacement.** README, ARCHITECTURE, INTEGRATION,
  and compare.html state Praesidium sits beside the Stellar SDK,
  Horizon/RPC, SDP, wallets, and signers and does not replace them.
- **Non-custodial, no signing.** No surface claims Praesidium holds
  keys, signs, or submits; the unsigned handoff to the operator's
  signer is stated wherever execution is described.
- **UNKNOWN is never blindly resent.** Recovery is investigation by
  transaction hash against ledger evidence; blind retry is named as
  the failure mode Praesidium prevents.
- **No production/HA claim.** Every production-ready / production HA
  mention is negated ("not production-ready", "not proof of
  production HA"); the semantic documentation gate (abc-scope,
  strict-default, production-ha, concept layer) enforces this on
  current docs and passed in this pass.

Honest limits unchanged: pilot 0, independent reviewer 0, security
audit 0, willingness-to-pay not measured, not production-ready,
shared PostgreSQL is not proof of production HA.

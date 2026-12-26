# Operator Start Here — Plain Language

<!-- docs-consistency: v1
status: current
commit: 4215f5c
timestamp: 2026-12-26
reproduction: open start.html; npm run demo:60-7
result: UX onboarding at anchor 4215f5c; JS 573 pass / 0 fail / 31 skipped operator-run; pilot 0, independent reviewer 0
validation: operator-run
-->

For operators without a technical background, the front door is
[`start.html`](../start.html), live at
https://mohamad824.github.io/stellar-praesidium/start.html and linked
first from the landing page hero and the README.

What changed (26 Dec 2026 UX audit): the landing page led with
infrastructure language (VALIDATE/PROTECT/RECOVER/VERIFY, idempotency,
ledger-backed evidence) and the quickstart assumed a developer. A
non-technical operator had no path that answered "what is this, what do
I do first, and what does this error mean" without jargon.

`start.html` fixes that with three self-selected paths — just looking
(2-minute demo), I pay sellers/workers (6-step tick-off checklist with
progress, test money first), a payment went wrong (do-not-resend rule
first) — plus an error-message translator (trustline, duplicate,
UNKNOWN, DO NOT SIGN, UNVERIFIED, insufficient balance, wrong address →
plain meaning + next action), a plain-language glossary, and three
safety rules. Security posture is unchanged and stated more plainly:
never share your secret key, never blind-resend UNKNOWN, first run on
testnet. Pilot 0, independent reviewer 0 — stated on the page itself.

Regression coverage: `test/ux-onboarding.test.mjs` asserts the page
exists, is linked first from `index.html` and `README.md`, carries all
three paths, the checklist, every translator entry, the safety rules,
and the honest pilot/reviewer disclosure, and never asks for a secret
key.

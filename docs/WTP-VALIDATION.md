# Willingness-to-Pay Validation — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: b296bb5
timestamp: 2026-12-25T10:30:00Z
reproduction: node scripts/wtp-analyze.mjs (no responses file = NOT_MEASURED, exit 2)
result: WTP NOT MEASURED; paid customers 0; instrument and decision criteria ready, no price claimed
validation: operator-run
-->

Willingness to pay today: **NOT MEASURED. Paid customers: 0.**
No price below is a claim; they are test stimuli only.

## Instrument (run inside the pilot interview, 10 minutes)

Van Westendorp, monthly price for the assurance layer at the
operator's payout volume:
1. So cheap you'd doubt quality? 2. A bargain?
3. Getting expensive but still consider? 4. Too expensive?

Gabor–Granger ladder (randomised order): would you buy at
$49 / $99 / $199 / $499 per month? Follow-up: what budget line
would this come from, and who signs it off?

Commitment test (the only one that counts): offer a paid pilot —
fixed fee, testnet first, success criteria from
`docs/PILOT-SUCCESS-METRICS.md`, refund if criteria miss.
Record yes/no and the exact objection.

## Analysis

Save responses as JSON (schema in `scripts/wtp-analyze.mjs`
header) and run `node scripts/wtp-analyze.mjs responses.json`.
Zero responses prints NOT_MEASURED — by design.

## Decision criteria (set before data, not after)

- WTP *indicated*: ≥3 operators state a price band and ≥1
  accepts a paid pilot in writing.
- WTP *proven*: first paid pilot invoice settled.
- WTP *refuted for this segment*: ≥5 qualified operators say
  the pain is real but budget is zero — then reposition or stop,
  do not discount into fiction.

Stated intent is not payment; reports must keep that line.

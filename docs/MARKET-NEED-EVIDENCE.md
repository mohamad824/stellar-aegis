# Market-need evidence — public, checkable, honestly bounded

<!-- docs-consistency: v1
status: current
commit: d95f266
timestamp: 2026-12-26T12:30:00Z
reproduction: open each source URL below; npm test
result: public-source market-need evidence with explicit non-claims; pilot 0, no independent reviewer, willingness-to-pay unmeasured
validation: operator-run
-->

**Pilot 0. Independent reviewer 0. Willingness-to-pay unmeasured.**
Nothing on this page is Praesidium adoption, traction, or customer
evidence. It answers one narrower question with public sources anyone
can refetch: is the problem Praesidium addresses — bulk payouts where
a duplicate or an uncertain outcome costs real money — real?

## 1. Bulk payouts on Stellar already happen at scale

- Claim: through the Stellar Disbursement Platform (SDP), partners
  including GIZ, UNDP, and the World Food Programme processed **$4.2M
  year-to-date, +50% quarter-over-quarter** (Q3 2025).
- Source: Stellar Development Foundation, Q3 2025 quarterly report —
  https://stellar.org/blog/foundation-news/q3-2025-quarterly-report
  (accessed 26 Dec 2026).
- Proves: organizations already send bulk payouts on Stellar, and
  volume is growing — the operator workflow Praesidium assures exists.
- Does not prove: that those operators have duplicate/UNKNOWN pain,
  or that any of them wants Praesidium. SDP is complementary
  infrastructure Praesidium sits beside, not a competitor it replaces.

## 2. Duplicate/erroneous disbursements are a measured problem

- Claim: APQC Open Standards Benchmarking puts the **median
  organization at 1.5% of disbursements duplicate or erroneous**
  (top performers ≈0.8%, bottom performers ≈2.0%).
- Sources (secondary reporting of APQC, labelled as such):
  https://ramp.com/blog/accounts-payable/accounts-payable-error-reduction
  and https://www.corpay.com/resources/blog/duplicate-payment
  (both accessed 26 Dec 2026; APQC's own benchmark is paywalled).
- Proves: in conventional accounts payable, duplicate/erroneous
  disbursement is a benchmarked, material error class — tenths of a
  percent even for top performers.
- Does not prove: the rate on Stellar, or for marketplace seller
  payouts specifically. It is an adjacent-operations benchmark, used
  only to show the error class is real, never as a Praesidium saving.

## 3. Payout-class failures are visible on Stellar mainnet

- Claim: **94–205 payout-class failures per 5,000-transaction mainnet
  window** scanned 23–25 Dec 2026 (trading-bot failures excluded).
- Source: operator-run daily scan of public ledger data, refetchable
  at https://github.com/mohamad824/stellar-settleback/blob/daily-scan/docs/daily-scan.md
  — method and labels in docs/PAIN-EVIDENCE.md.
- Proves: recipients not paid and manual investigations happen on
  Stellar today, in classes preflight can catch (`op_no_trust`,
  `op_underfunded`, `op_no_destination`).
- Does not prove: how often outcomes are UNKNOWN (invisible in
  failure counts by construction), or that senders were marketplaces.

## What would turn need into market fit

One external operator running docs/PILOT-EVALUATION-PLAN.md and
publishing the result; a measured incident rate and cost per incident
replacing the labelled assumptions in docs/MARKET-FIT.md; any
willingness-to-pay signal. Until then Market Fit stays the weakest
category and product-market fit is not claimed.

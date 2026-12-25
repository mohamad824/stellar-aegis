# Pilot Recruitment Package — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: b296bb5
timestamp: 2026-12-25T10:30:00Z
reproduction: n/a — recruitment package; no outreach sent, approval gate below
result: outreach sent 25 Dec 2026 on Zul's instruction to Flyn (hello@flyn.money) and Payd (support@paydhq.com) public addresses; no replies yet; pilot operator count remains 0
validation: operator-run
-->

Status: **sent 25 Dec 2026** on Zul's explicit instruction
("Kirimkan kesiapa pun") to two verified public addresses:
Flyn `hello@flyn.money` (published on flyn.money) and Payd
`support@paydhq.com` (published in Payd's public API spec).
Subject: "Independent assurance layer for your Stellar payouts
— 2-hour testnet pilot?" No replies received yet.
Pilot operator count today: **0**. Nothing here claims a partner.

## Verified public targets (Stellar payout operators)

| Target | Why they fit | Public evidence |
|---|---|---|
| Payd | Bulk payouts moving to USDC on Stellar via SDP; B2B payout volume stated publicly | https://communityfund.stellar.org/submissions/recqwC1BcWB6L9q80 |
| Flyn | Non-custodial business payouts built on SDP (SCF #46 award) | https://medium.com/stellar-community/scf-46-build-award-results-c5d6d5c42880 |
| Airtm / Bridge | Enterprise USDC payouts on Stellar at scale | https://stellar.org/case-studies/airtm-x-bridge-case-study |
| SDP adopters generally | Any org running SDP disbursements is the exact ICP | https://github.com/stellar/stellar-disbursement-platform-backend |

Contact channel for each must be verified on the organisation's own
public site at send time; no email addresses are guessed here.
Smaller SDP-based operators (Flyn, Payd) are the realistic first
pilot; Airtm-scale operators are a later credibility target, not a
first ask.

## The ask (one operator, testnet, 2 hours of their time)

Run one real payout batch shape (their CSV columns, testnet funds,
their signer) through Praesidium beside their existing flow:
validate → duplicate guard → unsigned handoff → reconcile →
verifiable receipt. Success criteria and feedback instrument:
`docs/PILOT-ONBOARDING.md`, `docs/PILOT-SUCCESS-METRICS.md`,
`docs/WTP-VALIDATION.md`. Their keys never leave their signer;
no mainnet, no production funds, results published only with
their written permission.

## Outreach draft (short, ready — do not send without approval)

Subject: Independent assurance layer for your Stellar payouts — 2-hour testnet pilot?

> Hi [name] — I build Stellar Praesidium, an independent payment
> assurance layer that sits beside SDP/your existing payout flow:
> it validates recipients before signing, blocks duplicate payout
> instructions across retries, investigates UNKNOWN outcomes by
> ledger hash instead of blind-retrying, and produces receipts
> anyone can verify offline. It never holds keys and does not
> replace your infrastructure.
>
> Would you run one testnet batch shape through it with me
> (about 2 hours, your signer, testnet only)? You keep all data;
> we publish nothing without your permission. Evidence so far:
> 100-payment testnet workflow and a 15-scenario pilot validation,
> both reproducible from the repo:
> https://github.com/mohamad824/stellar-praesidium
>
> If duplicate/UNKNOWN/reconciliation pain is not real for you,
> that answer is equally valuable — a 20-minute call is enough.

## Approval gate

Sending requires Zul to name: recipient, channel, and draft
variant. One approval = one message. Replies, interviews, and
any pilot result are recorded verbatim in `docs/PILOT-RESULTS.md`
only after they actually happen.

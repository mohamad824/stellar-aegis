# Pilot Recruitment Package — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: b296bb5
timestamp: 2026-12-25T20:35:00Z
reproduction: Gmail sent-mail and delivery-status records checked 26 Dec 2026 03:32 WIB; public contact pages cited below
result: Payd email accepted by Gmail 25 Dec 2026; Flyn email NOT delivered yet (Gmail temporary-delay notice, retrying for 67 hours); follow-up outreach accepted by Gmail 26 Dec 2026 to Fiatsend partners@fiatsend.com and Beans info@beansapp.com; no replies yet; pilot operator count remains 0
validation: operator-run
-->

Status correction, 26 Dec 2026: the 25 Dec outreach was sent on
Zul's explicit instruction ("Kirimkan kesiapa pun") to Flyn
`hello@flyn.money` (published on flyn.money) and Payd
`support@paydhq.com` (published in Payd's public API spec), but
**the Flyn message has not been delivered**. Gmail's delivery-status
notice (25 Dec 2026 21:58 WIB) reported a temporary problem and said
Gmail would keep retrying for 67 hours; as of Zul's screenshot on
26 Dec 2026 03:31 WIB it was still not complete. Do not count Flyn
as contacted unless delivery or a reply is confirmed. The Payd
message was accepted by Gmail; acceptance is not proof of delivery
or reading.

Follow-up outreach was accepted by Gmail on 26 Dec 2026 to two
additional verified public addresses, with the same pilot ask:
Fiatsend `partners@fiatsend.com` (partner support address published
in Fiatsend's developer documentation; its public Console docs
describe single and bulk Stellar payouts through SDP on testnet)
and Beans `info@beansapp.com` (public Beans contact address; Beans
publishes SDP bulk payments, and the SCF Flyn submission says Beans
has agreed to use Flyn for its business payout offering). The Beans
message also disclosed the Flyn delivery delay and asked Beans to
forward the note if it has a working route to the Flyn team. No
other Flyn address was found on flyn.money — `hello@flyn.money`
remains its only published email — and no address was guessed.
Subject for all messages: "Independent assurance layer for your
Stellar payouts — 2-hour testnet pilot?" No replies received yet.
Pilot operator count today: **0**. Nothing here claims a partner.

## Verified public targets (Stellar payout operators)

| Target | Why they fit | Public evidence |
|---|---|---|
| Payd | Bulk payouts moving to USDC on Stellar via SDP; B2B payout volume stated publicly | https://communityfund.stellar.org/submissions/recqwC1BcWB6L9q80 |
| Flyn | Non-custodial business payouts built on SDP (SCF #46 award); only published email is hello@flyn.money and delivery is currently delayed | https://flyn.money/ |
| Fiatsend | Business single and bulk Stellar payouts through SDP on testnet; partner support partners@fiatsend.com | https://docs.fiatsend.com/docs/products/fiatsend-console/ and https://developer.fiatsend.com/llms-full.txt |
| Beans | SDP bulk payments; SCF Flyn submission says Beans agreed to use Flyn for business payouts; public contact info@beansapp.com | https://www.beansapp.com/post/meet-the-stellar-disbursement-platform-sdp and https://communityfund.stellar.org/submissions/recu5WQ0HPRrN9wP1 |
| Airtm / Bridge | Enterprise USDC payouts on Stellar at scale | https://stellar.org/case-studies/airtm-x-bridge-case-study |
| SDP adopters generally | Any org running SDP disbursements is the exact ICP | https://github.com/stellar/stellar-disbursement-platform-backend |

Contact channel for each must be verified on the organisation's own
public site at send time; no email addresses are guessed here.
Smaller SDP-based operators (Flyn, Payd, Fiatsend, Beans) are the
realistic first pilot; Airtm-scale operators are a later credibility
target, not a first ask. Outreach is one personalised message per
organisation — no bulk sends and no guessed addresses.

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

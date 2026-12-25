# Market-fit validation — problem evidenced, demand not proven

<!-- docs-consistency: v1
status: current
commit: e703022
timestamp: 2026-12-25T19:43:35Z
reproduction: npm run demo:a-g && npm run validate:independent -- --check
result: market fit NOT_VERIFIED: pain evidenced from public data, pilot 0, willingness-to-pay not measured, no customer validation claimed
validation: operator-run
-->

**Verdict: market fit NOT_VERIFIED.** The problem is evidenced from
public data; demand for this product is not. Pilot 0, independent
reviewer 0, willingness-to-pay not measured, paying customers 0,
revenue 0 (docs/PILOT-METRICS.json). No customer, testimonial, or
willingness-to-pay claim is made anywhere in this repository.

## What is evidenced (operator-run, refetchable)

- **Pain exists on mainnet.** Operator-run daily scan of public
  Stellar mainnet data found 154 / 174 / 205 payout-relevant
  failures per 5,000-transaction window on 23 / 24 / 25 Dec 2026
  (trading-offer failures excluded; docs/PAIN-EVIDENCE.md). Anyone
  can refetch the source data. This is pain evidence, not adoption.
- **The workflow composes.** VALIDATE → PROTECT → RECOVER → VERIFY
  runs end-to-end offline (`npm run demo:a-g`, SIMULATION label)
  and on testnet in operator-led runs (docs/PILOT-RESULTS.md 15/15,
  docs/OPERATOR-100-TESTNET-20261225.md). Operator-led is not a pilot.
- **The pilot path is self-serve.** `npm run pilot` plus
  docs/PILOT-KIT.md let an external operator evaluate on testnet
  with their own signer; Praesidium holds no keys and never
  signs/submits. The kit is instrumentation for the first pilot,
  not pilot evidence.

## What is not evidenced

| Question | Answer today |
|---|---|
| Has an external operator used it? | No — external operators 0 |
| Would anyone pay, and how much? | Not measured; no price tested |
| Does it save operator time in a real workflow? | Not measured (no operator timing data) |
| Integration effort for a real stack (SDP etc.)? | Mapping/local-engine only; not tested against a real operator stack |
| Retention / repeat use? | No users, so no signal |

## Falsifiable next proof (in order)

1. One external payout operator runs the testnet pilot kit without
   author help and publishes the result (pass or fail) using
   docs/OPERATOR-PILOT-REPORT.md's template.
2. That operator answers the willingness-to-pay interview verbatim
   (current workaround, cost of one duplicate/UNKNOWN payout, price
   at which it becomes obvious / too expensive).
3. Only then: a paid or mainnet pilot with published operational
   metrics. Until step 1, market-fit score stays capped by pilot 0,
   not by code.

Initial market remains Stellar batch payout operators (marketplace
disbursement first, then payroll/remittance/aid): see
docs/MARKET_FIT_REPORT.md and docs/PRODUCT-POSITIONING.md. Video
held by Zul; BUIDL not submitted; not production-ready.

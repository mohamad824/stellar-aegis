# Market Fit — validation status (honest) and labelled ROI assumptions

<!-- docs-consistency: v1
status: current
commit: 269fdfd
timestamp: 2026-12-25T20:36:00Z
reproduction: npm run demo:core && npm run demo:market-fit
result: market-fit status with ROI sensitivity over labelled assumptions only; pilot 0, no independent reviewer, willingness-to-pay unmeasured
validation: operator-run
-->

Primary segment: marketplace payout operators using Stellar.
Secondary: payroll, remittance, batch disbursement.
Buyer/problem mapping: docs/BUYER-PROBLEM-MAPPING.md. Pilot
instrument: docs/PILOT-EVALUATION-PLAN.md.

Measured so far: synthetic tests, operator-run tests, and testnet
evidence only. Real customer pilots: **pilot 0** (outreach status:
docs/PILOT-RECRUITMENT.md). Paid evidence: 0. Independent
validation: independent reviewer 0. Product-market fit is NOT
claimed until an operator runs a pilot and the measurements in
the pilot plan exist. Instruments ready: operator interview
(docs/CUSTOMER-INTERVIEW.md), pilot onboarding + success criteria
(docs/PILOT-KIT.md, docs/PILOT-SUCCESS-METRICS.md),
willingness-to-pay (docs/WTP-VALIDATION.md), pain evidence from
public mainnet data (docs/PAIN-EVIDENCE.md), competitor comparison
(docs/UPDATED-COMPETITIVE-ANALYSIS.md).

## ROI model — every input is an assumption

No input below is measured. Each is labelled **ASSUMPTION** and the
pilot exists to replace them with operator numbers. Formula:

```text
monthly avoided cost = payouts/month × incident rate
                       × cost per incident × avoidable fraction
```

| Input | Low | Base | High | Status |
|---|---:|---:|---:|---|
| Payouts/month | 20,000 | 20,000 | 20,000 | ASSUMPTION (mid-size operator) |
| Duplicate/UNKNOWN incident rate | 0.02% (4/mo) | 0.1% (20/mo) | 0.3% (60/mo) | ASSUMPTION (unmeasured) |
| Cost per incident (support + manual reconciliation + expected unrecovered duplicate share) | $30 | $75 | $150 | ASSUMPTION (unmeasured) |
| Avoidable fraction with VALIDATE/PROTECT/RECOVER | 70% | 70% | 70% | ASSUMPTION (pilot measures it) |
| **Monthly avoided cost** | **$84** | **$1,050** | **$6,300** | computed from assumptions |
| Annual avoided cost | $1,008 | $12,600 | $75,600 | computed from assumptions |
| Price hypothesis | $299/mo | $299/mo | $299/mo | ASSUMPTION (untested) |
| Avoided ÷ price | 0.28× (loses money) | 3.5× | 21× | computed from assumptions |

Reading: at the low assumption corner the product does not pay for
itself; at base/high it does. Which corner is real is exactly what
pilot 0 leaves unknown — incident rate and cost per incident are
the two measurements that decide it, and both are in the pilot
plan's measurement table. Quoting the base or high row without the
assumption labels would be fabrication; this page is the labelled
version.

## What would change the status

One external operator completing docs/PILOT-EVALUATION-PLAN.md with
published measurements moves pilot 0 → 1 and replaces the
assumption rows it measures. Until then: pilot 0, reviewer 0,
demand unproven, stated on every surface.

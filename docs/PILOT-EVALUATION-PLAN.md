# Pilot Evaluation Plan — how pilot 0 becomes evidence

<!-- docs-consistency: v1
status: current
commit: 269fdfd
timestamp: 2026-12-25T20:36:00Z
reproduction: npm run pilot:self-service -- --help
result: pilot evaluation plan with entry criteria, measurements, success/failure thresholds and publication rule; no pilot has run, pilot 0, reviewer 0
validation: operator-run
-->

Pilot 0, independent reviewer 0. This plan defines, in advance, what
counts as a pilot and what its results would mean — so a future
pilot cannot be retro-labelled a success. Outreach status lives in
docs/PILOT-RECRUITMENT.md; self-service instruments
(`npm run pilot`, `npm run pilot:self-service`) are not pilots.

## What counts as a pilot

A real external operator (not the author, not a fixture) runs
Praesidium against their own payout flow — testnet first — with
their own signer, and publishes or permits publication of the
measured results below, pass or fail. Anything less (demo, scan,
self-service hash check, operator-run testnet batch) keeps the
pilot count at 0.

## Entry criteria

- Operator pays third parties on Stellar (marketplace, payroll,
  remittance, or batch disbursement) or is integrating SDP.
- One named technical contact; 2-hour integration budget agreed.
- Testnet first; no mainnet value, no keys shared with Praesidium
  (it never holds keys, signs, or submits).
- Publication rule agreed up front: results published with the
  operator's name or anonymised segment, including failures.

## Measurements (the pilot's actual output)

| Measurement | How | Why it matters |
|---|---|---|
| Integration time | Wall-clock from clone to first gated payout | Falsifies/confirms the 2-hour claim |
| Payouts gated | Count through VALIDATE/PROTECT | Denominator for every rate |
| Duplicates blocked | PROTECT refusals on real retries | Direct loss avoided |
| UNKNOWNs resolved | RECOVER outcomes by hash, time to resolution | Support cost avoided |
| WILL_FAIL caught pre-signing | VALIDATE verdicts vs on-chain outcome | Batch failure avoided |
| False blocks | Legitimate payouts refused, operator-adjudicated | The cost side; >1% fails the pilot |
| Incident cost baseline | Operator's own support/reconciliation minutes per incident | Replaces MARKET-FIT assumptions with measured C |
| Willingness-to-pay | Direct price-hypothesis question after results | Demand evidence, stated as stated-preference |

## Success / failure thresholds (set in advance)

- **Success:** integration ≤2 hours, zero duplicate settlements,
  zero blind retries, false-block rate ≤1%, operator states the
  measured avoided cost exceeds the price hypothesis.
- **Failure:** integration >1 day, any duplicate settlement through
  the gate, false blocks >1%, or operator would not pay at any
  tested price. A failure result is published the same way.
- **Inconclusive:** too few payouts/incidents to measure rates —
  reported as inconclusive, pilot count still increments only if
  the operator actually ran it; rates stay unclaimed.

## Timeline and safety

Week 0: recruitment + entry criteria. Week 1: testnet integration
and gated batch. Week 2: measured run + results write-up.
Stop rules: any duplicate settlement, any request to share keys,
or any mainnet-value pressure stops the pilot immediately.
Security boundary: docs/MULTI-HOST-SECURITY-BOUNDARY.md; the pilot
runs one arbiter (one PostgreSQL primary or one host file store).

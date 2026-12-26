# Top-5 Judge Package — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: d95f266
timestamp: 2026-12-26T10:58:00Z
reproduction: npm run judge:path && node scripts/roi-model.mjs
result: synchronized to anchor d95f266; JS 613 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

## 30 seconds

A marketplace pays hundreds of sellers on Stellar. One network timeout
creates uncertainty: was the seller paid or not? Retrying blindly can pay
twice; waiting strands the seller. **Stellar Praesidium — Never Lose
Track of a Stellar Payout.** Payment assurance infrastructure for
marketplace payout operators: **PROTECT** prevents duplicate payouts,
**RECOVER** resolves uncertain outcomes without blind resubmission,
**VERIFY** proves settlement with Stellar ledger evidence. Non-custodial:
no keys, never signs, never submits.

## 60-second demo (PROBLEM → PROTECTION → RECOVERY → SETTLEMENT PROOF)

`npm ci && npm run judge:path` — offline, deterministic, 4/4 PASS:
duplicate blocked before signing, UNKNOWN held (blind retry refused),
settlement verified against ledger evidence, tampered receipt rejected.
Browser: [live demo](https://mohamad824.github.io/stellar-praesidium/)
and the interactive
[SDP/Horizon comparison](../compare.html) (labelled SIMULATION).
Real testnet evidence is separate: 100-payment operator run, SDP 7.2.0
disbursement at ledger 6434451, x402 settlement at ledger 6443840 —
operator-run, testnet only, not mainnet, not customer usage.

## Differentiation matrix

| Capability | Stellar / Horizon / RPC | SDP | Wallet / signer | Praesidium |
|---|---|---|---|---|
| Settle transactions | yes — the ledger | via Stellar | signs | never signs or submits |
| Run disbursement operations | no | yes | no | complements SDP |
| Payment intent bound to one payout | no | partial (own records) | no | yes — signed, single-use |
| Duplicate execution prevention across retries/operators | sequence numbers only | within SDP | no | yes — atomic reservation, shared PostgreSQL registry |
| UNKNOWN outcome recovery without blind retry | raw ledger lookup | own status | no | yes — reconcile-by-hash, retry refused until resolved |
| Independently verifiable settlement receipt | ledger data | own records | no | yes — signed receipt, offline verifier, Soroban anchor |

Praesidium replaces none of them; it is the assurance and evidence layer
around execution. Stellar already provides settlement finality and
sequence-number replay protection at protocol level — Praesidium adds the
operator-workflow coordination those primitives do not provide.

## Market fit and ROI (assumptions labelled, nothing measured)

Buyer: marketplace payout operators paying many sellers repeatedly.
Risk: one duplicate payout is a direct cash loss plus reconciliation
labour; one stranded UNKNOWN payout is a seller-trust incident.
`node scripts/roi-model.mjs` models avoided loss from operator-supplied
assumptions only — **no measured customer savings exist** (pilot 0,
willingness-to-pay not measured):

| Scenario (assumptions in script) | Uncertain/mo | Duplicates avoided/mo | Illustrative avoided cost/mo |
|---|---|---|---|
| Low: 5,000 payouts, $40 avg, 0.2% uncertain | 10 | 0.8 | $98.67 |
| Base: 20,000 payouts, $75 avg, 0.5% uncertain | 100 | 18 | $2,925.00 |
| High: 100,000 payouts, $120 avg, 1% uncertain | 1,000 | 285 | $69,825.00 |

An operator evaluates without custody: self-service testnet pilot
(`npm run pilot:self-service`), their keys never leave their signer.

## Evidence summary (operator-run, reproducible)

- JS **613 pass / 0 fail / 31 skipped** (PostgreSQL suites run in CI,
  never counted as passed locally), Rust 62 pass, judge:path 4/4.
- PostgreSQL multi-process races, property invariants, Rust/JS parity,
  adversarial and mutation suites — all operator-run self-testing,
  explicitly not independent validation.
- Feature audit: CORE = PROTECT/RECOVER/VERIFY engines; SUPPORTING =
  registries, receipts, fencing; EXPERIMENTAL = x402/MPP mappings kept
  out of the primary judge journey; no module deleted without dependency
  proof (see PRODUCT-SIMPLIFICATION-AUDIT-20261226.md).

## Honest limits and calibrated competitiveness (estimate, not a promise)

Pilot operator 0, independent reviewer 0, security audit 0,
willingness-to-pay not measured, not production-ready, shared PostgreSQL
is not proof of production HA. Field sampled 23 Dec 2026: 791 builds /
1,717 hackers, ~95 public builds reviewed, ~15–20 at or above the
sibling entry's level for 10 paid places; rubric Working 30 /
Innovation 25 / Market 25 / Code 20, with Market held down by pilot 0 —
a weakness shared across this author's entries, so entries are not
independent. Calibrated estimate for Praesidium if submitted:
Top 50 **75–88%**, Top 25 **55–70%**, Top 10 **32–47%**,
Top 5 **14–24%**. What would move it: one real operator pilot
(+5–10 points), not more code.

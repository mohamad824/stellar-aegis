# Updated Customer Validation Package — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 38e950c
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && npm run demo:market-fit && npm run pilot
result: market-fit final refinement at anchor a07e01d; JS 513 pass / 0 fail / 18 skipped operator-run; pilot 0, interviews 0, no validation claimed
validation: operator-run
-->

Status: **no interviews conducted, no customers, pilot 0.** This is a
discovery package for marketplace payout operators using Stellar
(primary), payroll/remittance/batch operators (secondary). Nothing
here is validation evidence until a real operator runs it and the
result — including failure or refusal — is published with consent.

## 10 customer interview questions
Full guide: docs/CUSTOMER-INTERVIEW.md. Do not pitch during
questions 1–6; record verbatim incidents, frequency, cost, and the
current workaround.

1. Walk me through your last batch payout run. Where did it hurt?
2. Have you ever paid someone twice, or feared a retry would?
3. What do you do when a submission times out and the outcome is unknown?
4. How do you reconcile expected vs on-chain today? How long?
5. How do recipients prove they were (not) paid?
6. Which failures do you discover only after submission?
7. What would a tool have to prove before it sits beside your signer?
8. What would make you stop using it immediately?
9. How do seller "I was not paid" disputes reach you, and what proof ends them?
10. What would a beside-the-signer payout layer have to cost or save per run to be worth integrating?

## Marketplace operator problem checklist
In docs/CUSTOMER-DISCOVERY.md; score only from the operator's own
words: duplicate payout happened/feared, recipient-not-ready found
late, UNKNOWN after timeout, manual reconciliation, dispute proof
burden, audit evidence requests. Unchecked stays unchecked.

## Pilot onboarding
docs/PILOT-ONBOARDING.md + `npm run pilot` self-service testnet
dry run (a dry run is not a pilot). One operator, testnet first,
unsigned handoff, operator keeps signing authority, evidence
exported, integration time operator-reported.

## Pilot success criteria
docs/PILOT-SUCCESS-METRICS.md: integration time under one working
day, real blocked/duplicate catches, UNKNOWN resolved without blind
reissue, reconciliation exceptions all explained, explicit
would-run-again verdict with reasons. Failure is a valid result.

## Feedback collection
docs/CUSTOMER-FEEDBACK.md template: operator/role/volume, date/
commit/network, commands run, cases found, integration time,
confusion points, verdict, and exact publication consent. Never
fill it in on a customer's behalf; no testimonial without consent.

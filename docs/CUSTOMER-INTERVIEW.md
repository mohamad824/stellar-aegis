# Customer Interview Guide

<!-- docs-consistency: v1
status: current
commit: 38e950c
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && npm run demo:market-fit && npm run judge:path
result: market-fit transformation at anchor a07e01d; JS 512 pass / 0 fail / 18 skipped operator-run; pilot 0, independent reviewer 0, no customer validation claimed
validation: operator-run
-->

Status: template only — **zero interviews conducted.**

1. Walk me through your last batch payout run. Where did it hurt?
2. Have you ever paid someone twice, or feared a retry would? What happened?
3. What do you do when a submission times out and the outcome is unknown?
4. How do you reconcile expected vs on-chain today? How long does it take?
5. How do recipients prove they were (not) paid? Support/audit burden?
6. Which failures do you discover only after submission (trustline, balance)?
7. What would a tool have to prove before it sits beside your signer?
8. What would make you stop using it immediately?
9. Marketplace-specific: how do seller payout disputes ("I was not
   paid") reach you, and what proof ends the dispute today?
10. If a payout layer sat beside your signer and only validated,
    reserved, recovered, and proved — what would it have to cost or
    save per payout run to be worth integrating?

Do not pitch during questions 1–6. Record verbatim incidents, frequency,
cost, and current workaround. No testimonial may be quoted without consent.

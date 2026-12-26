# External Operator Pilot — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 7666097
timestamp: 2026-12-25T12:27:00Z
reproduction: npm run pilot -- --help; node scripts/readiness-gate.mjs
result: pilot NOT COMPLETED: external operator count 0; package self-serve ready; JS 507 pass
validation: operator-run
-->

**Pilot status: NOT COMPLETED.** External operator count 0,
independent reviewer 0, willingness-to-pay not measured
(25 Dec 2026). This package is ready for an operator to evaluate
independently; a dry run is not a pilot.

## Run it (testnet, self-serve)
Prerequisites: Node >= 22.13.0, your own testnet sender/destination,
your own signer. Praesidium never holds keys/signs/submits.
```
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium && npm ci
npm run pilot -- --operator "Your Org" --network testnet --sender G... --destination G... --amount 25 --asset XLM --memo pay-1 --key <stable-idempotency-key>
npm run demo:core        # SIMULATED five outcomes
node scripts/sdp-live-smoke.mjs   # NOT RUN without your SDP; read-only with SDP_BASE_URL
```
Full kit: [PILOT-KIT.md](PILOT-KIT.md).

## Scenarios to validate
Duplicate attempt refused; invalid recipient/asset/trustline
flagged pre-signing; UNKNOWN resolved by hash, never blind-reissued;
FAILED diagnosed with safe reissue eligibility; receipt verified
offline; tampered receipt rejected.

## Measure and report
1. Duplicate payments prevented (count, scenario).
2. UNKNOWN outcomes resolved (count, time to resolution).
3. Reconciliation accuracy (matched/total, mismatches).
4. Operator time saved (minutes vs current workflow).
5. Integration effort (hours, blockers).
6. Usability (1–5 + free text). Failure report: command, input
shape (no secrets/keys), expected vs actual, evidence file.

## Acceptance criteria
All duplicate attempts blocked; zero blind retries; every settled
payout bound to ledger evidence; receipt verifies offline;
integration completed without author help.

## Interview + willingness-to-pay (template, unanswered)
How often do duplicate/UNKNOWN payouts occur? What does one cost
(money, support hours)? Current workaround? Who owns payout
assurance? Would you pay per payout, per run, or flat monthly —
at what price does it become obvious / too expensive? What proof
would you require before mainnet? Answers are recorded verbatim;
no answer is inferred.

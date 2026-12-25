# Operator pilot report — NOT COMPLETED (pilot 0)

<!-- docs-consistency: v1
status: current
commit: 2bc9c34
timestamp: 2026-12-25T19:43:35Z
reproduction: npm run pilot -- --help; npm run validate:independent -- --check
result: pilot NOT COMPLETED: external operators 0, feedback 0, willingness-to-pay not measured; template ready for the first operator
validation: operator-run
-->

**Pilot status: NOT COMPLETED.** External operators 0, operators
started 0, feedback received 0, integration time not measured,
willingness-to-pay not measured (docs/PILOT-METRICS.json, honest
zeros). Operator-led testnet runs by the author
(docs/PILOT-RESULTS.md 15/15 scenarios,
docs/OPERATOR-100-TESTNET-20261225.md) prove the controls compose
on testnet; they are **not** a pilot and are not counted as one.

## Run the pilot (testnet, self-serve, your signer)

Prerequisites: Node >= 22.13.0, your own testnet sender/destination,
your own signer. Praesidium never holds keys, signs, or submits.

```bash
git clone https://github.com/mohamad824/stellar-praesidium
cd stellar-praesidium && npm ci
npm run demo:a-g        # SIMULATION: GO/RISKY/WILL FAIL/BLOCKED/UNKNOWN/SETTLED/REJECTED+UNVERIFIED
npm run pilot -- --operator "Your Org" --network testnet \
  --sender G... --destination G... --amount 25 --asset XLM \
  --memo pay-1 --key <stable-idempotency-key>
```

Full kit: docs/PILOT-KIT.md. Scenarios to validate: duplicate
attempt refused; invalid recipient/asset/trustline flagged
pre-signing; UNKNOWN resolved by hash, never blind-reissued;
FAILED diagnosed with safe reissue eligibility; receipt verified
offline; tampered receipt rejected.

## Report template (publish pass or fail)

- Operator / org, date, commit tested, network (testnet/mainnet):
- Integration effort (hours, blockers, author help needed?):
- Duplicate payments prevented (count, scenario):
- UNKNOWN outcomes resolved (count, time to resolution):
- Reconciliation accuracy (matched/total, mismatches):
- Operator time vs current workflow (minutes, method):
- Usability (1–5 + free text):
- Failures (command, input shape without secrets, expected vs
  actual, evidence file):
- Willingness-to-pay, verbatim: how often do duplicate/UNKNOWN
  payouts occur, what does one cost, current workaround, who owns
  payout assurance, per-payout / per-run / flat price at which it
  becomes obvious / too expensive, proof required before mainnet.

Acceptance criteria: all duplicate attempts blocked; zero blind
retries; every settled payout bound to ledger evidence; receipt
verifies offline; integration completed without author help.

Until one such report exists, pilot stays 0 and market fit stays
NOT_VERIFIED (docs/MARKET-FIT-VALIDATION.md). Independent
reviewer 0, not production-ready.

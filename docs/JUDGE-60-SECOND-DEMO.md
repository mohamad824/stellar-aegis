# Judge 60-Second Demo — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 269fdfd
timestamp: 2026-12-25T20:36:00Z
reproduction: npm run demo:core && npm run judge:path
result: 60-second script: problem risk solution result; VALIDATE PROTECT RECOVER VERIFY; SIMULATED demo + real testnet evidence labelled; pilot 0, reviewer 0
validation: operator-run
-->

**Problem:** A marketplace payout operator sends hundreds of seller
payouts, and one response is lost — did that seller get paid, or not?
The outcome is UNKNOWN.
**Financial risk:** Blind-retry an UNKNOWN payout that actually
settled and the seller is paid twice; abandon one that did not settle
and the seller is never paid. Either way: support tickets, manual
reconciliation, and an audit trail that cannot prove what happened.
Operator-run daily scan of public mainnet data (5,000-transaction
windows, trading failures excluded) found 154, 174 and 205
payout-relevant failures on 23, 24 and 25 Dec 2026 — operator-run
pain evidence, not a pilot or customer claim
([PAIN-EVIDENCE.md](PAIN-EVIDENCE.md)).
**Solution:** VALIDATE before signing → PROTECT against duplicate
execution → RECOVER UNKNOWN outcomes by ledger evidence, never blind
retry → VERIFY settlement with evidence anyone can check. Praesidium
complements SDP/SDK/Horizon/wallets; it holds no keys and never signs
or submits.
**Benefit:** Every payout ends with a defensible status — paid
exactly once, failed with a diagnosis, or held UNKNOWN with evidence
— instead of a spreadsheet guess. Pilot 0, independent reviewer 0:
the demo below is how you check that claim yourself.

`npm run judge` prints exactly this opening (problem → financial risk
→ solution → benefit) before the 9-scenario demo, so the spoken
script and the command output cannot drift apart.

## 60 seconds
- 0–15s: README first screen — who, problem, four verbs.
- 15–40s: `npm run demo:core` (SIMULATED, labelled): duplicate
  blocked, UNKNOWN investigated by hash, FAILED diagnosed, receipt
  issued.
- 40–60s: Real testnet evidence — SDP 7.2.0 operator-run payment
  SUCCESS ledger 6434451, tx
  `b39c8a7417170bceb92d8ca52a28583f35fba8d62af8f8d8af2bc249fece05c5`
  verifiable on Horizon testnet; `./verify.sh` offline receipt check.

## Failure-recovery scenario
Submission times out → status UNKNOWN → Praesidium polls by hash,
never blind-retries → ledger shows success → SETTLED with evidence;
or ledger shows failure/absent after time bounds → safe reissue
eligibility decided explicitly. Pilot 0, reviewer 0, not
production-ready — stated, not hidden.

## Evidence behind the script

Every hash shown is catalogued in docs/EVIDENCE-MANIFEST.json
(classification REAL TESTNET, operator-run; stale hashes fail CI —
docs/EVIDENCE-PROVENANCE.md) and compiled in
docs/STELLAR-END-TO-END-REPORT.md. Performance claims use raw
per-request samples (docs/PERFORMANCE-METHODOLOGY.md); the
mapping-only baseline is a simulation, not SDP. Buyer/pilot/market
status with labelled ROI assumptions: docs/BUYER-PROBLEM-MAPPING.md,
docs/PILOT-EVALUATION-PLAN.md, docs/MARKET-FIT.md. Final readiness:
docs/FINAL-READINESS-REPORT.md.

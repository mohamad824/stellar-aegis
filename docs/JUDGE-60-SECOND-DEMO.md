# Judge 60-Second Demo — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 7666097
timestamp: 2026-12-25T12:27:00Z
reproduction: npm run demo:core && npm run judge:path
result: 60-second script: problem risk solution result; SIMULATED demo + real testnet evidence labelled; JS 430 pass
validation: operator-run
-->

**Problem:** A marketplace sends a payout, but the response becomes
ambiguous — did the seller get paid or not?
**Risk:** Retrying without knowing the outcome may send money twice.
**Solution:** Praesidium validates before signing, blocks duplicate
execution across systems, reconciles ledger evidence, and decides
whether recovery is safe. It complements SDP/SDK/Horizon/wallets;
it holds no keys and never signs or submits.
**Result:** Every payout has a defensible status and verifiable
evidence: VALIDATE → PROTECT → RECOVER → VERIFY.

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

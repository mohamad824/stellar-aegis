# Pilot plan — Stellar Praesidium (operator-led test, pilot 0)

<!-- docs-consistency: v1
status: current
commit: c7d876a
timestamp: 2026-12-25T10:07:09.596Z
reproduction: node scripts/pilot-validation.mjs && node scripts/verify-pilot-evidence.mjs
result: pilot plan; operator-led test, no customer pilot; pilot 0
validation: operator-run
-->

**No real pilot partner exists.** This is an operator-led test on Stellar
Testnet, not a customer pilot. Product-market fit is NOT claimed.

## Recruiting a real operator (checklist)
- [ ] Stellar marketplace / payout operator with recurring payouts
- [ ] Consent to testnet-first pilot, named contact, feedback session
- [ ] Their signer/wallet stays theirs; Praesidium gets no keys
- [ ] Baseline metrics recorded by the operator before integration
- [ ] Mainnet only with explicit authorization + strict spending limits

## Scenario
50 payout instructions prepared and validated against live Horizon testnet
evidence; valid payments handed off as unsigned XDR to the operator signer;
outcomes reconciled against ledger evidence; UNKNOWN investigated by hash,
never blindly reissued; settlement evidence independently verifiable.

## Acceptance criteria
Real operator workflow documented; >=1 actual testnet payout via operator
signer; reconciliation vs authoritative evidence; duplicate protection;
UNKNOWN handled without blind reissuance; tampered evidence rejected;
verification reproducible by another developer; business impact from actual
observations only. Unmet criteria are marked NOT VERIFIED — customer
validation and baseline impact are NOT VERIFIED (no partner).

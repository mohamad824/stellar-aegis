<!-- docs-consistency: v1
status: current
commit: 752e457
timestamp: 2026-12-25T20:26:34Z
reproduction: npm run verify:differential -- --testnet --write
result: 45 vectors, 35 match, 11 classified mismatches, 0 unclassified, testnet read-back PASS ledger 6434451; pilot 0, reviewer 0
validation: operator-run
-->

# Differential verification (26 Dec 2026)

Evidence classification used throughout: REAL TESTNET (Stellar testnet
ledger evidence), LOCAL INTEGRATION (real engines/stores on one host),
SIMULATION (deterministic fixtures), MOCK (labelled test doubles).
Author-run and CI results only: independent reviewer 0, external
operator pilot 0, production deployment 0. Nothing here is an audit,
customer adoption, or production-readiness claim.

Runner: `scripts/differential-verification.mjs`; machine-readable
docs/DIFFERENTIAL-VERIFICATION.json. Exit nonzero only on
unclassified mismatch.

- **Stellar SDK 17.4.0 vs Praesidium** (31 amount/address/asset
  vectors, stroop-exact): int64-max agrees exactly
  (9223372036854775807 stroops); secret seed refused by both sides.
  Classified expected-divergences: 4 non-canonical amount forms SDK
  accepts / Praesidium rejects (stricter fail-closed); 6 StrKey/asset
  forms the ecosystem layer treats as opaque strings (StrKey
  validation lives in preflight `src/validate.mjs`/sentinel —
  deployment must run preflight; recorded as a layer boundary).
  The 2 int64-overflow vectors originally classified **bug** are
  fixed in `stroopsOf` and now MATCH (regression-guarded in tests).
- **reconcileIndependent vs independent fixtures**: 14/14 match
  (settled, duplicate, wrong destination/asset/amount-by-1-stroop,
  failed, unknown, missing, transitions).
- **Python verifier**: NOT_COMPARABLE, proven by feeding it an
  ecosystem receipt (rejected): Python implements
  `stellar-aegis/payment-receipt/v1`, ecosystem receipts are
  `stellar-praesidium/verifiable-receipt/v1`. Not claimed comparable.
- **REAL TESTNET read-back** (`--testnet`): SDP deployment tx
  confirmed successful on Horizon testnet at ledger 6434451.
  Default run is offline; network failure = UNVERIFIED, never PASS.

Totals: 45 vectors, 35 match, 11 classified mismatches,
0 unclassified, verdict PASS.

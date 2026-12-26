<!-- docs-consistency: v1
status: current
commit: 752e457
timestamp: 2026-12-25T20:26:34Z
reproduction: npm run adversarial:exceptional && npm run mutation
result: 15/15 adversarial classes PASS, property 500/500, fuzz 112/0 crash; mutation 22/23 with survivor regression added; pilot 0, reviewer 0
validation: operator-run
-->

# Security validation — technically exceptional (26 Dec 2026)

Evidence classification used throughout: REAL TESTNET (Stellar testnet
ledger evidence), LOCAL INTEGRATION (real engines/stores on one host),
SIMULATION (deterministic fixtures), MOCK (labelled test doubles).
Author-run and CI results only: independent reviewer 0, external
operator pilot 0, production deployment 0. Nothing here is an audit,
customer adoption, or production-readiness claim.

## Executed evidence (this run, base commit 752e457)
- `npm run adversarial:exceptional`: **15/15 classes PASS** (LOCAL
  INTEGRATION; Horizon-conflict class SIMULATION fixture). Classes:
  duplicate payment, authorization replay, expired authorization,
  XDR/tx substitution, destination substitution, asset substitution
  (incl. look-alike issuer), amount manipulation (1-stroop-off
  refused), concurrent consumption (exactly 1/64 consume winner,
  1/64 reserve winner, single-process — cross-process arbiter is the
  store unique constraint/file lock), store interruption
  (fail-closed `store_unavailable`), crash-restart recovery
  (file store: duplicate still blocked, nonce burn survives),
  Horizon evidence conflict (UNKNOWN, no fallback), forged/tampered
  receipt (incl. re-sealed forgery vs published digest), key
  rotation/revocation (pre-rotation verifies, post-compromise
  INVALID, pre-compromise flagged `revoked-after-issuance`), missing
  idempotency key, cross-system inconsistency (SDP SUCCESS without
  hash = UNVERIFIED, never blind-retry).
- Property loop (seeded): **500/500** amount/destination mutations
  refused. Fuzz corpus: 16 malformed entries x 7 APIs = **112
  attempts, 0 crashes, 0 permissive verdicts**.
- `npm run mutation`: **22/23 killed (95.7%)**; survivor
  `verifier-head-check-removed` was a real blind spot — regression
  test added (`test/verifier.test.mjs`, headDigest mismatch alone is
  INVALID) so the mutant is now caught by construction; re-run to
  confirm 23/23.
- Findings fixed this run, each with regression coverage:
  1. `validateAssurance(null, null)` threw TypeError — now
     fail-closed WILL_FAIL (fuzz finding).
  2. Amounts above int64 stroops passed the ecosystem layer without
     a policy cap — `stroopsOf` now returns null above
     9223372036854775807 stroops (differential finding).
- Machine-readable: docs/ADVERSARIAL-TEST-REPORT.json
  (`npm run adversarial:exceptional -- --write`).

## Limitations
File stores for burn/authorization registries are single-host;
PostgreSQL forms are shared across hosts using the same PostgreSQL
database, not proof of production HA; in-process authorization is
not a multi-host security boundary; no independent
audit; testnet evidence is not mainnet evidence.

Signing scope (A/B/C): A. In-memory unsigned authorization is single-process only. B. File-backed signed authorization and the file burn registry are cross-process on one host/shared filesystem, not multi-host. C. PostgreSQL-backed signed authorization and the PostgreSQL burn registry are shared across hosts using the same PostgreSQL database; this is not proof of production HA.

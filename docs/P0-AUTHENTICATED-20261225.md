# P0 Authenticated Surfaces — 25 Dec 2026

<!-- docs-consistency: v1
status: historical
commit: a26b72f
timestamp: 2026-12-25T04:30:40Z
reproduction: node --test test/p0-authenticated.test.mjs && npm test
result: P0 regression 10/10 pass; full JS suite 318 pass / 0 fail / 18 skipped (baseline a26b72f: 308/0/18); pilot 0, independent reviewer 0
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Operator-run report, not independent validation. Pilot 0,
independent reviewer 0, not production-ready — unchanged. Baseline
commit `a26b72f`; this report describes the P0 work built on it.

## Gaps found (verified in code before changing anything)

1. **Signed Proof Certificate — was digest-only.** `issueCertificate`
   (`src/top5.mjs`) emitted a SHA-256 digest over the body and
   `verifyCertificate` recomputed it. Anyone could edit the amount
   and recompute the digest to get VERIFIED. (The proof-network
   package verifier already checked external Ed25519 signatures, but
   certificate issuance itself was unsigned.)
2. **Authenticated Approval & Policy — was unauthenticated.**
   `evaluateFirewall` counted plain-string approvals
   (`approvals: ['a', 'b']` satisfied `requiredApprovals: 2`) and the
   policy was an unsigned object anyone could swap.
3. **Persistent Recovery Autopilot — was in-memory only.**
   `RecoveryAutopilot` kept cases in a `Map`; a restart silently
   forgot every UNKNOWN payment. `RecoveryMachine` and
   `PostgresRecoveryRepository` already persisted the recovery
   lifecycle, but the autopilot reconciler was not wired to durable
   state, and terminal reconcile re-queried/re-audited.

## What was implemented

- `src/operator-auth.mjs` — Ed25519 operator cryptography
  (node:crypto): keypair generation (caller stores the PEM outside
  the repo; `*.pem`/`*.key` now gitignored; no default key; key from
  `PRAESIDIUM_OPERATOR_PRIVATE_KEY_PEM` env or explicit argument,
  never logged), domain-separated signing, and verification that
  fails closed unless the embedded key equals the pinned trusted
  public key for the named issuer/approver/signer.
  - Certificates: `issueSignedCertificate` requires a signer —
    unsigned issuance throws. `verifySignedCertificate` checks
    digest + Ed25519 signature against pinned `trustedIssuers` +
    expiry; unsigned or untrusted certificates are INVALID.
    `issueCertificate`/`verifyCertificate` in `src/top5.mjs` now
    delegate to these (breaking change, deliberate).
  - Approvals: `issueApproval` signs an approval bound to one
    subject fingerprint + policy digest with nonce + mandatory
    expiry. `verifyApproval` checks pinned approver key, binding,
    expiry, and replay registry. The firewall counts only verified
    approvals from distinct approvers; plain strings count for
    nothing; required approvals without pinned trusted approvers
    fail closed (`REAPPROVAL_REQUIRED`); hard allowlist/limit
    violations still DENY outright. Nonces are consumed only when
    the quorum is actually relied upon (final ALLOW).
  - Policies: `signPolicy`/`verifySignedPolicy`; the firewall
    honours a `signedPolicy` only if it verifies against pinned
    `trustedPolicySigners` and is unexpired — edited/forged policies
    DENY, expired signed policies return REAPPROVAL_REQUIRED, and
    there is no fallback to the unverified policy body.
- `src/persistent-recovery.mjs` — `PersistentRecoveryAutopilot`:
  atomic (tmp+fsync+rename+dir-fsync) JSON state file with a
  hash-chained audit log; snapshot-vs-chain cross-check on load, so
  editing a case state or erasing a case fails closed with a throw.
  `track` is idempotent (same id+payment) and conflicting re-track
  throws. After restart, pending cases resume UNKNOWN/WAIT_NO_RETRY;
  there is no reissue path — reconciliation only records
  CONFIRMED/FAILED from injected ledger lookup proof, and terminal
  outcomes replay idempotently without re-querying.
  `FileApprovalReplayRegistry` persists consumed approval nonces
  across restarts.
- Callers updated to the authenticated surfaces with clearly
  labelled ephemeral demo/bench keys: `demo/elite-demo.mjs`,
  `demo/judge-demo.mjs`, `scripts/bench-elite.mjs`, existing tests.
  Public exports added in `src/index.mjs`; types updated in
  `types/aegis.d.ts` (`npm run typecheck` clean).

## Test evidence (operator-run, 25 Dec 2026)

- Baseline at `a26b72f`: `npm test` → 308 pass / 0 fail / 18 skipped.
- New: `node --test test/p0-authenticated.test.mjs` → 10 pass / 0
  fail (digest-recompute forgery, attacker re-signing as the issuer,
  unpinned trust, expiry, plain-string approvals, subject/policy
  transplant, duplicate approver, replay in-process and across
  restart, nonce not burned on DENY, edited/forged/expired signed
  policy, autopilot restart/resume/idempotency/tamper).
- After: `npm test` → **318 pass / 0 fail / 18 skipped**.
- `npm run judge:path` and CI results are recorded in the commit/CI
  run that lands this report.

## Residual limits (honest)

- Operator private keys must be generated and stored outside the
  repo and public keys pinned out-of-band; this code cannot enforce
  an operator's key hygiene, and there is no key-rotation/revocation
  registry yet.
- The file autopilot and file replay registry are single-writer;
  multi-process/multi-host writers must use
  `PostgresRecoveryRepository` (row locks + CAS) — no file locking
  is claimed.
- Approval/policy/certificate trust is only as good as the pinned
  keys; a compromised operator key can sign false documents until
  the pin is rotated.
- Pilot 0, independent reviewer 0. Nothing here proves a payment;
  certificates bind whatever status/evidence the issuer asserts.

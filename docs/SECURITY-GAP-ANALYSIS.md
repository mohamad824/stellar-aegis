# Security Gap Analysis — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 303a967
timestamp: 2026-12-26T03:05:00Z
reproduction: npm ci && npm test && node scripts/docs-consistency.mjs
result: synchronized to anchor 303a967; JS 552 pass / 0 fail / 23 skipped operator-run; no security audit, pilot 0, independent reviewer 0
validation: operator-run
-->

Synchronized 26 Dec 2026 to `303a967`. JS 525 pass / 0 fail / 19
skipped (operator-run; PostgreSQL suites execute in CI).

This document separates **closed gaps** (mechanism shipped and
regression-tested) from **remaining risks** (not closed, stated
plainly). A closed gap means the specific attack shape named is
refused by the shipped code under its stated assumptions — not that
the system is audited, production-ready, or externally validated.
Pilot operator count is **0**, independent reviewer count is **0**,
and there has been **no security audit**.

## Closed gaps

| Gap | Closed by | Evidence |
|---|---|---|
| Unsigned policy accepted in multi-operator deployment (`evaluateFirewall`/`evaluatePolicy` honoured a plain policy object when `signedPolicy` was absent) | `deploymentMode: 'multi-operator'` (or `requireSignedPolicy`) makes a signed policy mandatory; plain policy is DENY `SIGNED_POLICY_REQUIRED`; unknown deployment modes fail closed | `src/top5.mjs`, `src/ecosystem.mjs`, `test/p1-deployment-mode.test.mjs` |
| Approval replay registry optional; in-memory registry forgets consumed nonces on restart | In multi-operator mode (or `requirePersistentApprovalReplayRegistry`), a policy requiring approvals refuses to run without a persistent registry (`FileApprovalReplayRegistry`, `persistent === true` with `has`/`record`); missing or in-memory registry is refused before any ALLOW | `src/top5.mjs`, `src/ecosystem.mjs`, `src/persistent-recovery.mjs`, `test/p1-deployment-mode.test.mjs` |
| `evaluatePolicy` checked the replay registry but never recorded consumed nonces, so an approval could be replayed across evaluations | Authenticated approval nonces are recorded on ALLOW; a failed record (already consumed) turns the decision into DENY | `src/ecosystem.mjs`, `test/p1-deployment-mode.test.mjs` |
| Approval nonce burn ignored its result in `evaluateFirewall` (a lost race could still ALLOW) | `record()` returning false now yields REAPPROVAL_REQUIRED `APPROVAL_REPLAYED` | `src/top5.mjs` |
| Policy-signer keys had no lifecycle (no validity window, no revocation), unlike receipt issuers | `verifySignedPolicy` accepts the same pinned-entry shape as `verifySignedReceipt` — `{publicKeyHex, validFromMs, validUntilMs, revokedAtMs}`; window judged at policy issuance, revocation at verification; future-issued and malformed-expiry policies fail closed | `src/operator-auth.mjs`, `test/p1-deployment-mode.test.mjs` |
| Policy-signer rotation/revocation not expressible in the operator key registry | Registry role `policy-signer` + `verifySignedPolicyWithKeyRegistry`, same not-before/rotation/revocation/compromise-window semantics as certificate issuers | `src/operator-key-registry.mjs`, `test/p1-deployment-mode.test.mjs` |
| Digest-only proof certificates forgeable by recomputing the digest | Ed25519-signed certificates only; unsigned issuance refused, unsigned verification INVALID | `src/operator-auth.mjs`, `test/p0-authenticated.test.mjs` |
| Plain-string approvals counted toward quorum | Approvals must be Ed25519-signed, bound to subject fingerprint + policy digest, expiring, replay-checked; unconfigured trust fails closed | `src/operator-auth.mjs`, `src/top5.mjs` |
| Receipt digest presented as authorship | Issuer-signed receipts with pinned key, validity window, revocation; unsigned receipts are integrity-only and rejected as authorship | `src/evidence-receipt.mjs` |
| Duplicate payout via blind retry of UNKNOWN outcomes | UNKNOWN is investigated by transaction hash; reissue only for proven-failed classes; duplicate guard is durable (file/SQLite/PostgreSQL UNIQUE) | `src/engines/guard.mjs`, recovery suites |
| REST exposure without authentication | Loopback default bind, exposed startup refused without auth, constant-time key comparison, rate limiting, tenant isolation | `src/rest.mjs`, REST suites |

## Remaining risks (not closed)

- **No external validation.** Pilot operator 0, independent
  reviewer 0, security audit none. All evidence is operator-run or
  CI-run; clean-room reproduction is author-run, not independent
  validation.
- **Default mode is permissive by design.** Without
  `deploymentMode: 'multi-operator'` (or the individual switches),
  `evaluateFirewall`/`evaluatePolicy` still accept plain policies
  and optional replay registries for single-operator/local use. A
  deployment that forgets to set the mode gets the weaker contract;
  nothing detects that misconfiguration from outside.
- **Timestamps are issuer-asserted.** Policy/approval/certificate
  issuance times are signed claims, not trusted time. A compromised
  key can backdate into its validity window; revocation and
  compromise windows bound exposure, they do not erase it.
- **Key custody is out of scope.** Operator, approver, policy-signer
  and registry-admin private keys live outside the repo; whoever
  holds the registry admin key can register/rotate/revoke. Cold
  custody is an operator procedure, not enforced by code.
- **File registries are single-host.** `FileApprovalReplayRegistry`
  and the burn registry are cross-process on one host (file lock);
  multi-host deployments need shared durable storage (PostgreSQL
  paths exist for reservations/recovery, not for every registry).
- **No production HA proof.** Standby promotion is manual;
  automated failover is not implemented. Two-VM chaos results are
  not production high-availability evidence, and anti-affinity of
  CI runners is not guaranteed.
- **Horizon/indexer trust.** Settlement verification trusts the
  configured Horizon/RPC evidence (dual-source agreement is
  available and fail-closed on disagreement, but both sources are
  still external infrastructure).
- **Testnet-weighted evidence.** SDP deployment, x402 settle and
  operator batches are proven on testnet/operator-run setups, not
  mainnet production traffic. MPP remains mapping-only.
- **Disk-full and several failure shapes are simulated**
  (injected ENOSPC), not physical fault injection.

## External validation status (26 Dec 2026, checked 10:05 WIB)

Outreach sent to Flyn, Payd, Fiatsend, Beans, Digitpay, Anclap,
CodeLn Pay and PeerPesa (details and public-address evidence in
docs/PILOT-RECRUITMENT.md). As of the 10:05 WIB check: zero replies,
zero bounces; the Flyn message is still undelivered (Gmail
temporary-delay, retrying). Gmail acceptance is not proof of
delivery or reading. Pilot operator count remains **0** and
independent reviewer count remains **0** until someone actually
replies and runs the pilot or the validation package.

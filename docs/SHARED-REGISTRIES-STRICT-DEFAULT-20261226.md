# Shared durable registries + strict-default config — 26 Dec 2026

<!-- docs-consistency: v1
status: historical
historical-reason: dated report (26 Dec 2026); counts/anchor are that stage, superseded by PG-FAILURE-IDENTITY-STRICT-20261226.md (JS 530, anchor 1f65954)
commit: 0233a8f
timestamp: 2026-12-26T03:35:00Z
reproduction: npm test (JS 529 pass / 0 fail / 20 skipped locally, PostgreSQL tests skipped without AEGIS_PG_URL); CI PostgreSQL job requires JS PG SECURITY REGISTRIES EXECUTED marker
result: all security registries have PostgreSQL shared-storage backends; permissive mode warns structured; pilot 0, reviewer 0, WTP not measured
validation: operator-run
-->

## 1. Every security registry on shared durable storage

`src/stores/postgres-registries.mjs` (`PostgresSecurityRegistries`)
puts all security state that must survive restart and be shared
across processes/hosts behind PostgreSQL UNIQUE constraints and
advisory transaction locks:

- approval replay nonces (`approvalReplay.record/has`)
- signing-envelope burns (`signingBurn.burn/has`)
- durable signing authorizations (`signingAuthorizations`
  register/consume/revoke/pruneExpired/get/export — the *same pure
  transitions* as the file/memory registries, exported as
  `signingAuthorizationTransitions`, so replay semantics cannot drift)
- payment-intent replay (`intentReplay.consume/has`)
- receipt replay/conflict identities (`registerReceipt`: digest,
  payment id, ledger operation, sender+idempotency key, one
  transaction)
- operator key-registry document with compare-and-swap version
  (`createOperatorKeyRegistry` / `operatorKeyRegistryDocument` /
  `updateOperatorKeyRegistry`; stale writers get `VERSION_CONFLICT`,
  history is never overwritten blindly)

DuplicateGuard reservations + hash chain already lived in
`src/stores/postgres-store.mjs`; recovery state in
`src/stores/postgres-recovery.mjs`. Together: no security registry
is file-only any more.

CI proof: the PostgreSQL job runs 8 child processes racing the same
approval nonce, burn key, intent id and authorization consumption —
exactly one winner each — plus receipt replay/conflict and key
registry CAS, and requires the `JS PG SECURITY REGISTRIES EXECUTED`
marker (no silent skip).

**File registries remain, labelled single-host**: `shared: false` on
`FileApprovalReplayRegistry`, `FileSigningBurnRegistry`,
`FileSigningAuthorizationRegistry`, `FileOperatorKeyRegistry`.
They are cross-process on one host/shared filesystem only; multi-host
deployments must use the PostgreSQL backends (`shared: true`).
Honest limit: one PostgreSQL server (or an operator-run HA pair);
DB credentials are inside the trust boundary; this is not
production-HA proof. Async API: the synchronous file/memory
registries remain for single-host use.

## 2. Fail-safe deployment configuration

The permissive single-operator default is no longer silent
(`src/deployment-mode.mjs`, wired into `evaluateFirewall` and
`evaluatePolicy`):

- Every permissive evaluation returns structured high-severity
  `warnings` (`SINGLE_OPERATOR_PERMISSIVE_MODE`,
  `PLAIN_UNSIGNED_POLICY`, with remediation text) and fires
  `onWarning` when supplied.
- `deploymentMode: 'strict'` is an alias for `'multi-operator'`
  (signed policy mandatory; persistent approval replay registry
  mandatory when approvals are required).
- `PRAESIDIUM_DEPLOYMENT_MODE=multi-operator|strict|single-operator`
  sets the deployment default once.
- `PRAESIDIUM_STRICT_DEFAULT=1` makes strict the default when no
  mode is named (strict-default deployment).
- `requireExplicitDeploymentMode: true` (or
  `PRAESIDIUM_REQUIRE_EXPLICIT_DEPLOYMENT_MODE=1`) fails closed with
  `DEPLOYMENT_MODE_NOT_CONFIGURED` when nothing is configured —
  explicit config or DENY, so forgetting multi-operator cannot
  silently run the weak configuration.

Risk that remains: a deployment that sets none of these still runs
permissive — now loudly, in every result, but it runs. The strict
options above are the documented production configuration.

## 3. Reproducibility, demo, market evidence

- Clean-clone reproduction recorded 26 Dec 2026: fresh clone at
  commit `fa02d75`, `RIVF_SEED=shared-registries-20261226 ./verify.sh`
  → RESULT: PASS (adversarial 11/11 suites, blind 80/80). Author-run,
  not independent validation; anyone can rerun with their own seed.
- One demo scenario, start to proof: `npm run demo:60-7`
  (marketplace payout → duplicate blocked → UNKNOWN → blind retry
  refused → ledger evidence → verified receipt → tampered rejected;
  SIMULATION labelled, `--testnet` read-back of the real anchor).
- Market evidence: outreach rechecked 26 Dec 2026 10:35 WIB — zero
  replies, zero bounces from all prior operators; one additional
  personalised outreach sent to PayQin `hello@payqin.com` (public
  support address). **Pilot operator count remains 0, independent
  reviewer count remains 0, security audit: none, WTP not measured.**
  Nothing is fabricated.

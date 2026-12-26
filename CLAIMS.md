# Claims — STELLAR PRAESIDIUM

<!-- docs-consistency: v1
status: current
commit: 2b3951e
timestamp: 2026-12-25T20:40:00Z
reproduction: npm ci && npm run judge:path && npm test && node scripts/docs-consistency.mjs
result: synchronized to anchor 2b3951e; JS 588 pass / 0 fail / 31 skipped operator-run; pilot 0, independent reviewer 0, not production-ready
validation: operator-run
-->

**Payment Assurance Infrastructure**

**Secure Every Payment. Recover Every Failure.**

GateCheck + SettleBack = Stellar Praesidium


> GateCheck and SettleBack are historical engine names, not separate active
> products. The one product is Stellar Praesidium — PROTECT → RECOVER →
> VERIFY, with validation as the first step inside Protect.

| Module | Claim | Evidence | Limit |
|---|---|---|---|
| Praesidium Validate — GateCheck engine | Preflight verdict GO/RISKY/WILL FAIL + unsigned repair | stellar-gatecheck@2.1.7 dependency; verdict aggregation in Rust kernel `rust/src/verdict.rs` | GO is not a guarantee; re-check before signing |
| Praesidium Execute — payment execution | Anti-duplicate reservation + final gate before signing | Rust kernel `rust/src/guard.rs` + `rust/src/gate.rs`, Rust gate/guard tests + 15 PostgreSQL integration tests in CI (verified settlement matrix, 8/32/100/200-client and multi-process races, crash recovery, partition simulation; not run in latest local verification); JS reservePlan + verifyBeforeSigning with XDR-to-plan binding and one-time signing authorization (src/signing-gate.mjs, 21 adversarial tests) | Unsigned handoff only: Praesidium never signs, never submits, holds no keys. Execution is the operator's human signer. Rust PostgreSQL transactional store (`rust/src/pg_store.rs`, feature `postgres`, UNIQUE(sender, idempotency_key), race + verified-settlement integration tests in CI against real PostgreSQL) — multi-client simulation on one server, not production multi-server deployment. Unsigned authorization is in-process only; a file-backed signed authorization registered in the durable signing authorization registry (pinned authorizer key, nonce + expiry) may be consumed exactly once cross-process on one host/shared filesystem, not multi-host; a PostgreSQL-backed signed authorization is shared across hosts using the same PostgreSQL database, not proof of production HA; a serialized token alone never authorizes signing; the duplicate-signing burn is shared cross-process on one host/shared filesystem via the P1 locked file registry (`FileSigningBurnRegistry`, fail-closed) when that registry is supplied — one host only, not multi-host; the PostgreSQL burn registry is shared across hosts using the same PostgreSQL database; without a supplied registry the burn scope is the single process; Rust kernel does not parse XDR (JS binding required before signing); out-of-band signing bypassing Praesidium cannot be prevented (no custody) |
| Praesidium Recover — SettleBack engine | Diagnosis per operation + staged repair verification + explicit submission states (NOT_SUBMITTED/SUBMITTED/PENDING/CONFIRMED/FAILED/UNKNOWN, uncertain never confirmed) + unsigned recovery plan + one-to-one reconciliation | Rust kernel `rust/src/diagnosis.rs` + `rust/src/recovery.rs` + `rust/src/submission.rs`; JS mirrors `src/engines/recovery-verification.mjs` + `src/engines/submission-state.mjs` | A plan or submitted repair proves nothing: reissue eligibility requires fresh trustline/balance/authorization evidence; unknown/stale fails closed. Operator-run evidence; not a third-party audit. Ambiguous identical rows need memo/idempotency key |
| Praesidium Verify — cryptographic evidence | Receipt binding verdict, gate, recovery, reconciliation; claims mapped to evidence | Rust `rust/src/receipt.rs` + JS `src/evidence-receipt.mjs` (canonical serialization, SHA-256 integrity, replay registry, cross-language digest vector); this file; evidence page | Evidence proves what was decided and bound, not that a payment settled; settlement proof is verified from the ledger (`rust/src/settlement.rs`, `src/engines/settlement.mjs`): successful tx + exactly matching payment operation; a bare hash is an operator assertion, not proof; PostgreSQL settlement is `mark_settled_verified` only, bare-hash helper is test-only |
| Rust main engine | Verdict, reservation, final gate, diagnosis/recovery decision, fee-bump pricing decided in Rust | `cargo test` 62/62 at `2c23fd5` clean clone (57/57 at `f6191f9`) + PostgreSQL suites JS 16/16 / Rust 15/15 in CI, CI rust-kernel job | JS layer remains Horizon/XDR transport; kernel decision core in-memory; shared-host safety via the PostgreSQL transactional store above; production multi-host deployment not proven |
| No custody, no keys, no execution | No signing code in product path | Code inspection; receipt states it | Signer is outside Praesidium |

Known gaps, stated plainly (synchronized 26 Dec 2026 to `2b3951e`):
customer pilot 0 (highest impact), no independent reviewer, no
independent validation, no security audit, traction 0 stars / 0 forks,
not production-ready. Production high availability does not exist yet: an automated failover controller (fencing epoch, quorum, split-brain protection) is tested in-process plus a durable PostgreSQL fencing authority in CI, but no real multi-host orchestrator deployment exists and the two-VM chaos evidence is not HA. Pilot 0, independent reviewer 0, security audit 0. Physical multi-host evidence is one operator-run
two-VM chaos PASS (GitHub Actions run 51739053477, verdict 16/16,
standby 63/63, duplicate=0, lostAcked=0/18, lostSyncAcked=0/10,
3 partition cycles, fencing epoch 1→2; strengthened over run
51722520659, 13/13) — two separate runner VMs, but chassis/AZ
anti-affinity is not guaranteed by GitHub, and that is not a production
multi-server deployment. Unsigned authorization is in-process only;
file-backed signed authorization in the durable signing authorization registry
(pinned authorizer key) is consumable exactly once cross-process on
one host/shared filesystem, not multi-host; a serialized token alone
never authorizes signing; the file signing-burn registry is
single-host/shared-filesystem, and the PostgreSQL burn registry is
shared across hosts using the same PostgreSQL database (form C),
which is not proof of production HA.
Current anchor `2b3951e` is operator-run (JS suite: 588 pass / 0 fail / 31 skipped; earlier clean-clone reproduction at `2c23fd5` was JS 336/0/18,
Rust 62/0, judge:path 4/4, judge 8 PASS / 1 UNVERIFIED / 0 FAIL, all
exit 0 — TEST-RESULTS.md), not independent validation.

Final hardening evidence: rust/tests/final_hardening.rs + test/final-hardening.test.mjs (staged recovery, receipt integrity/replay, adversarial settlement/gate, 1,000 deterministic property cases), rust/tests/postgres_store.rs (verified settlement, 8/32/100/200-client and multi-process races, settlement/release race, expiration/rollback/reconnect/connection-interruption/partition), docs/FINAL-HARDENING.md, docs/VALIDATION.md and
docs/INDEPENDENT-VALIDATION.md (reviewer packages: threat model,
assumptions, exact reproduce commands, expected results, limitations,
failed/skipped, production risks, async-replication data-loss window;
no independent reviewer yet). JS suite: 588 pass / 0 fail / 31 skipped locally at anchor `2b3951e` operator-run (31 tests skip locally without a PostgreSQL server/environment and run in CI, never counted as passed; 336/0/18 at `2c23fd5` clean clone and 123/16 at `f6191f9` are historical). Latest operator-run results in TEST-RESULTS.md; machine-readable report docs/INDEPENDENT-VALIDATION.json; SECURITY.md / ARCHITECTURE.md / THREAT-MODEL.md at repo root. The Rust core has zero mandatory external dependencies; PostgreSQL is an optional feature with additional dependencies.
| TOP5 assurance + Monitor | Deterministic verdict incl. UNVERIFIED, lifecycle, polling monitor | src/assurance.mjs, test/top5-assurance.test.mjs | Polling not real-time; GO not a guarantee |
| P0-A ledger settlement | Settle only on Horizon evidence bound to reservation | src/ledger-settlement.mjs + testnet S1/S2/S5 hashes in docs/TESTNET-EVIDENCE.json | Horizon trusted; compare independent mirror |
| P0-B restart recovery | Persisted machine, UNKNOWN fail-closed, reissue once | src/recovery-machine.mjs + restart test | File persistence + PostgreSQL-backed recovery repository (src/stores/postgres-recovery.mjs) |
| P0-C hash chain | No fork SQLite+PG, standalone + browser verifier | src/chain.mjs, hashchain-store, Rust pg chain CI marker, verify.html | Tamper detection needs published head |
| Testnet evidence | 5 scenarios real hashes where tx involved | docs/TESTNET-EVIDENCE.json, demo/testnet-demo.mjs | Testnet only; ephemeral accounts; S4 local guard, S5 lost-response simulated |


**Signing authorization forms (A/B/C, verified against
`src/signing-gate.mjs` + `src/shared-registry.mjs` +
`src/stores/postgres-registries.mjs`):** A. In-memory unsigned
authorization — object identity, in-process only, never serialized.
B. File-backed durable authorization — signed (pinned authorizer
key, nonce + expiry), registered in the durable signing
authorization registry, consumed exactly once cross-process on one
host/shared filesystem, not multi-host. C. PostgreSQL-backed signed
authorization — the same signed record in PostgreSQL
(`PostgresSecurityRegistries.signingAuthorizations`,
`consumeSigningAuthorizationAsync`), consumed exactly once across
hosts sharing one PostgreSQL database; expiry, revocation and
replay are refused, a database outage fails closed with no
in-memory fallback, and one PostgreSQL server (or an operator-run
HA pair) is the arbiter — not production HA proof. A serialized
token alone never authorizes signing in any form. The
duplicate-signing burn follows the same split: file burn registry
on one host/shared filesystem (not multi-host), PostgreSQL burn
registry shared
across hosts sharing one PostgreSQL database.

## Fase 6–11 claims (operator-run, 24 Dec 2026)
| Claim | Evidence |
|---|---|
| Rust↔JS decisions agree on 10,000 deterministic cases | `test-vectors/parity-vectors.json`, JS+Rust harnesses, CI `parity-differential` |
| Verifier classifies VERIFIED/INVALID/INCOMPLETE/EXPIRED/UNVERIFIED incl. duplicate/missing/tamper/replay | `src/verifier.mjs`, `test/verifier.test.mjs`, CLI exit codes |
| Sample receipt/bundle downloadable; JS-built bundle verifies in Rust | `docs/sample-*.json`, Rust `sample_bundle_from_js_verifies_in_rust` |
| 10 testnet scenarios, all proven settlements reservation-bound + digest | `docs/TESTNET-EVIDENCE-10.json`, `test/testnet-evidence-10.test.mjs`, Horizon links |
| Dashboard/simulator/portal compute live, not hardcoded | `index.html`/`verify.html` module imports, `test/dashboard.test.mjs` |
| Internal receipt is not claimed as payment proof | verifier disclaimer, README Q6, DEMO-INSTRUCTIONS |

## V2 claims (operator-run, 25 Dec 2026)

JS suite at the V2 stage: 336/0/18 (PostgreSQL suites run in CI); current headline is the synchronized 588 pass / 0 fail / 31 skipped above.
Pilot 0, no independent reviewer, not production-ready — unchanged.

| Claim | Evidence | Limit |
|---|---|---|
| Distributed 2.0: 180 fault runs, invariant gate PASS (RECOVERED 150 / HELD_SAFE 30 / VIOLATION 0, duplicate settlements 0, lost 0/6,300, violations 0) | `src/distributed2.mjs`, `node demo/distributed2-outcomes.mjs`, docs/DISTRIBUTED2-SENTINEL-OUTCOMES.md | Deterministic single-host simulation, logical clock; not multi-host deployment or production proof |
| Sentinel outcomes: false ALLOW 0/180, attack HOLD 90/90, unassessable held 40/40, benign ALLOW 50/50 (false HOLD 0) | `src/sentinel-outcomes.mjs`, docs/DISTRIBUTED2-SENTINEL-OUTCOMES.md | Synthetic labelled corpus; not field precision/recall. Payroll burst ALLOWs via dispersed-payroll shape exemption; a burst mimicking that shape inside the caps is the declared residual risk |
| Proof stages: 8-stage package verification; unanchored packages labelled internally-consistent-only, never trusted | `verifyPublicVerificationPackageStaged[Async]` in `src/proof-network.mjs`, `test/distributed2-outcomes-stages.test.mjs` | Digest seal is tamper-evidence, not a signature; anchor is testnet, reference-only unless the anchored hash matches |
| Authenticated P0: Ed25519-signed proof certificates (unsigned issuance refused, digest-recompute forgery INVALID), signed approvals bound to fingerprint+policy digest with expiry + cross-restart replay registry, signed policies fail-closed, persistent autopilot resumes UNKNOWN without reissue | `src/operator-auth.mjs`, `src/persistent-recovery.mjs`, `test/p0-authenticated.test.mjs` (10 tests), docs/P0-AUTHENTICATED-20261225.md | Operator keys must be held outside the repo and public keys pinned out-of-band; file autopilot is single-writer (PostgreSQL repository for multi-process); pilot 0, no independent reviewer |
| Negative auth: invalid apiKey throws at construction; malformed/smuggled tokens 401 before body parse | `src/rest.mjs`, `test/negative-auth.test.mjs` | Shared-secret bearer check only; tenant mode below; gateway still required for production |
| P1 dual Horizon + shared burn + tenants + idempotency: two distinct-origin Horizons must agree exactly; disagreement is UNKNOWN/UNVERIFIED (favourable source never picked, no single-source fallback in dual mode); signing-envelope burn shared across processes via locked file registry (conflict/failure refuses signing); per-tenant keys + isolated guard state + per-tenant 429; `POST /v1/reserve` requires Idempotency-Key (replay same result, different payload 409) | `src/dual-horizon.mjs`, `src/shared-registry.mjs`, `src/rest.mjs`, `test/p1-dual-shared-tenant-idempotency.test.mjs` (15 tests), docs/P1-DUAL-SHARED-TENANT-IDEMPOTENCY-20261225.md | Dual Horizon corroborates the indexer view, not consensus; file burn registry is single-host/shared-filesystem; the PostgreSQL burn registry is shared across hosts using the same PostgreSQL database, not proof of production HA; idempotency records are in-memory (guard is the post-restart backstop); live dual-source run recorded 25 Dec 2026 (docs/DUAL-HORIZON-LIVE-20261225.md: testnet SDF+Tatum, mainnet SDF+LOBSTR+Tatum agree; disagreement/unavailable fault injections fail closed UNKNOWN); pilot 0, no independent reviewer |
| Fencing/quorum fail-closed: equal-token restore cannot resurrect a fenced writer; duplicate node ids cannot inflate quorum/acks; ambiguous ledger success flag never settles or reissues | `src/recovery-intelligence.mjs`, regression tests in `test/distributed2-outcomes-stages.test.mjs` | Decision layer only; orchestrator must execute plans and persist fencing state durably |
| Claim consistency + semantic documentation gate: headline counts, anchor, and the meaning of key claims (key registry, burn scope, unsigned in-process / signed durable-registry signing authorization, dual-Horizon limits, two-VM/anti-affinity limits, pilot/reviewer/audit/production status, reviewer package) identical across the living sync set | `src/claim-consistency.mjs`; `scripts/docs-consistency.mjs` (`SEMANTIC_CLAIMS`, CI docs-consistency workflow, fixture tests in `test/docs-consistency.test.mjs`) | Curated claim registry, not NLP: checks stated claims for drift/contradiction; does not make them true — tests and evidence do that. New mechanisms/limits must be added to the registry in the same change |
| Benchmarks refreshed from an actual run incl. Sentinel 2.0, outcomes, staged proof, Distributed 2.0 sweep | `node demo/bench-v2.mjs --write`, docs/BENCHMARKS-V2.md | Shared-VM local decision cost; not capacity, not an SLO, no competitor measured |
| Critical-path benchmarks incl. P0/P1 surfaces (validate, reserve race, signing gate, Ed25519 certificate, approval/policy, persistent recovery, dual-Horizon logic, REST reserve handler, evidence verify) with p50/p95/p99 + throughput + recorded environment; 60-second live-engine judge flow on the demo page | `npm run bench -- --write`, docs/BENCHMARKS.md, `test/benchmark-p2.test.mjs`, index.html flow stages | Operator-run, single process, synthetic fixtures; dual-Horizon fake fetch and REST handler-only (network/transport excluded); not production capacity or an SLO; pilot 0 |
| Physical multi-host chaos: two separate GitHub Actions runner VMs, verdict PASS 16/16, standby 63/63, duplicate=0, lostAcked=0/18, lostSyncAcked=0/10, 3 repeated bidirectional partition cycles, fencing epoch 1→2 with stale writer refused, distinct boot_ids and egress IPs, PostgreSQL 16 both runners; one-host failover-back 38/38 | dispatch run [51739053477](https://github.com/mohamad824/stellar-praesidium/actions/runs/51739053477) at `1ccd33f` (strengthened over run 51722520659, 13/13), docs/MULTIHOST-STRENGTHENING-20261225.md, docs/TWO-RUNNER-CHAOS-20261225.md | Chassis/AZ anti-affinity not guaranteed by GitHub; one operator-run dispatch, not a production multi-server deployment, not failover/replication proof for an operator's own hosts; pilot 0, no independent reviewer |
| Operator key rotation/revocation registry: append-only hash-chained event log signed by a pinned registry admin key; register/rotate require proof of possession, rotation preserves pre-rotation documents and refuses post-rotation old-key use, revocation refuses the compromise window (fully retroactive when unknown), tampered/unpinned registries fail closed | `src/operator-key-registry.mjs`, `test/operator-key-rotation.test.mjs` (8 tests, JS 336 → 344 at anchor `4fbcdfa`), docs/INDEPENDENT-VALIDATION.md | Document timestamps are issuer-asserted (backdating into a trusted window is bounded by revocation, not erased); registry admin key is the root of trust and needs cold custody; registry does not itself call the on-chain `rotate_authorizer`; operator-run ceremony drill with ephemeral keys run 25 Dec 2026 (19/19, testnet-anchored, docs/KEY-ROTATION-CEREMONY-20261225.md), not a production ceremony; pilot 0, no independent reviewer |
| Signing boundary: unsigned authorization is object-identity, in-process only; file-backed signed authorization (pinned authorizer key, nonce + expiry) registered in the durable signing authorization registry is consumable exactly once cross-process on one host/shared filesystem, not multi-host; a PostgreSQL-backed signed authorization is shared across hosts using the same PostgreSQL database, not proof of production HA; a serialized token alone never authorizes signing; envelope burn before the wallet call, optionally recorded in the shared locked file registry so a second process on the same host refuses the same envelope, or in the PostgreSQL burn registry shared across hosts using the same PostgreSQL database | `src/signing-gate.mjs`, `src/shared-registry.mjs`, `test/signing-and-recovery-states.test.mjs`, `test/signing-authorization-durable.test.mjs`, `test/p1-dual-shared-tenant-idempotency.test.mjs`, SECURITY.md "Signing security" | File durable registry + file burn are single-host/shared-filesystem (not NFS, not multi-host); PostgreSQL-backed signed authorization + PostgreSQL burn are shared across hosts sharing one PostgreSQL database, database outage fails closed, not production HA proof; Praesidium holds no keys and cannot prevent out-of-band signing in a wallet; on-chain sequence consumption is the backstop |
| Clean-clone synchronization at `2c23fd5`: fresh clone, `npm ci`, `npm run judge:path` 4/4, `npm run judge` 8 PASS / 1 UNVERIFIED / 0 FAIL, `npm test` 336/0/18, `cargo test` 62/0 — every step exit 0 | TEST-RESULTS.md "Synchronization + clean-clone validation at `2c23fd5`" | Operator-run on the operator's VM; UNVERIFIED judge scenario is not a pass; not independent validation; pilot 0, reviewer 0 |

| Ecosystem-native assurance layer at `0224292`: policy-as-code, cross-system idempotency, independent reconciliation, verifiable receipts, execution authorization gate, SDP-shaped adapter | `src/ecosystem.mjs`, `test/ecosystem.test.mjs` (13 tests), `scripts/comparative-validation.mjs`, docs/ECOSYSTEM-COMPATIBILITY.md, docs/SDP-INTEGRATION.md, docs/COMPARATIVE-VALIDATION.md | SDP adapter tested against actual SDP 7.2.0 testnet deployment 25 Dec 2026 (operator-run local, payment SUCCESS ledger 6434451, smoke mapped 1/1 ledgerVerified 1/1; docs/SDP-LIVE-DEPLOYMENT-20261225.md) — not a third-party tenant, not production; comparative validation is simulation of a submission-only baseline model, not a measurement of SDP; pilot 0, no independent reviewer |
| Final competition hardening (earlier stage, counts synchronized to current anchor): durable signing authorization registry; pilot feedback + operator-reported integration-time kit; MPP/x402 audit + fixture E2E | `src/shared-registry.mjs`, `src/signing-gate.mjs`, `test/signing-authorization-durable.test.mjs`, `docs/PILOT-KIT.md`, `docs/MPP-X402-AUDIT-20261225.md`, `test/pilot-mpp-x402-e2e.test.mjs` | Pilot 0, no feedback/timing data; MPP mapping-only; x402 mapping plus live testnet facilitator settle demonstrated 26 Dec 2026 (OpenZeppelin Channels exact v2, ledger 6443840, docs/X402-LIVE-TESTNET-20261226.md), fixture E2E simulation-only for MPP; JS suite: 588 pass / 0 fail / 31 skipped, Rust 62 pass / 0 fail, parity 10,000, PostgreSQL races 8/32/100/200 in CI; no independent reviewer, not production-ready |

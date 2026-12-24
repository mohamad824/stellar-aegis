# Claims — STELLAR AEGIS

**Payment Assurance Infrastructure**

**Secure Every Payment. Recover Every Failure.**

GateCheck + SettleBack = Stellar Aegis

| Module | Claim | Evidence | Limit |
|---|---|---|---|
| Aegis Validate — GateCheck engine | Preflight verdict GO/RISKY/WILL FAIL + unsigned repair | stellar-gatecheck@2.1.7 dependency; verdict aggregation in Rust kernel `rust/src/verdict.rs` | GO is not a guarantee; re-check before signing |
| Aegis Execute — payment execution | Anti-duplicate reservation + final gate before signing | Rust kernel `rust/src/guard.rs` + `rust/src/gate.rs`, Rust gate/guard tests + 13 PostgreSQL integration tests in CI (verified settlement matrix, 8/32/100-client and multi-process races, crash recovery, partition simulation; not run in latest local verification); JS reservePlan + verifyBeforeSigning with XDR-to-plan binding and one-time signing authorization (src/signing-gate.mjs, 21 adversarial tests) | Unsigned handoff only: Aegis never signs, never submits, holds no keys. Execution is the operator's human signer. Rust PostgreSQL transactional store (`rust/src/pg_store.rs`, feature `postgres`, UNIQUE(sender, idempotency_key), race + verified-settlement integration tests in CI against real PostgreSQL) — multi-client simulation on one server, not production multi-server deployment. Signing authorization/duplicate-signing burn are in-process only; Rust kernel does not parse XDR (JS binding required before signing) |
| Aegis Recover — SettleBack engine | Diagnosis per operation + staged repair verification + explicit submission states (NOT_SUBMITTED/SUBMITTED/PENDING/CONFIRMED/FAILED/UNKNOWN, uncertain never confirmed) + unsigned recovery plan + one-to-one reconciliation | Rust kernel `rust/src/diagnosis.rs` + `rust/src/recovery.rs` + `rust/src/submission.rs`; JS mirrors `src/engines/recovery-verification.mjs` + `src/engines/submission-state.mjs` | A plan or submitted repair proves nothing: reissue eligibility requires fresh trustline/balance/authorization evidence; unknown/stale fails closed. Operator-run evidence; not a third-party audit. Ambiguous identical rows need memo/idempotency key |
| Aegis Verify — cryptographic evidence | Receipt binding verdict, gate, recovery, reconciliation; claims mapped to evidence | Rust `rust/src/receipt.rs` + JS `src/evidence-receipt.mjs` (canonical serialization, SHA-256 integrity, replay registry, cross-language digest vector); this file; evidence page | Evidence proves what was decided and bound, not that a payment settled; settlement proof is verified from the ledger (`rust/src/settlement.rs`, `src/engines/settlement.mjs`): successful tx + exactly matching payment operation; a bare hash is an operator assertion, not proof; PostgreSQL settlement is `mark_settled_verified` only, bare-hash helper is test-only |
| Rust main engine | Verdict, reservation, final gate, diagnosis/recovery decision, fee-bump pricing decided in Rust | `cargo test` 57/57 at final commit `f6191f9` + PostgreSQL suites JS 16/16 / Rust 15/15 in CI, CI rust-kernel job | JS layer remains Horizon/XDR transport; kernel decision core in-memory; shared-host safety via the PostgreSQL transactional store above; production multi-host deployment not proven |
| No custody, no keys, no execution | No signing code in product path | Code inspection; receipt states it | Signer is outside Aegis |

Known gaps, stated plainly: customer pilot zero (highest impact), no
independent reviewer, no independent validation, traction 0 stars / 0 forks,
multi-host production deployment not proven (simulation only, from SettleBack).
Clean-clone reproduction is operator-run, not independent validation.

Final hardening evidence: rust/tests/final_hardening.rs + test/final-hardening.test.mjs (staged recovery, receipt integrity/replay, adversarial settlement/gate, 1,000 deterministic property cases), rust/tests/postgres_store.rs (verified settlement, 8/32/100-client and multi-process races, settlement/release race, expiration/rollback/reconnect/connection-interruption/partition), docs/FINAL-HARDENING.md, docs/VALIDATION.md and
docs/INDEPENDENT-VALIDATION.md (reviewer packages: threat model,
assumptions, exact reproduce commands, expected results, limitations,
failed/skipped, production risks, async-replication data-loss window;
no independent reviewer yet). JS suite 123 pass / 16 skipped locally at `f6191f9` (16 PostgreSQL tests run in CI). Latest operator-run results in TEST-RESULTS.md; machine-readable report docs/INDEPENDENT-VALIDATION.json; SECURITY.md / ARCHITECTURE.md / THREAT-MODEL.md at repo root. The Rust core has zero mandatory external dependencies; PostgreSQL is an optional feature with additional dependencies.
| TOP5 assurance + Monitor | Deterministic verdict incl. UNVERIFIED, lifecycle, polling monitor | src/assurance.mjs, test/top5-assurance.test.mjs | Polling not real-time; GO not a guarantee |
| P0-A ledger settlement | Settle only on Horizon evidence bound to reservation | src/ledger-settlement.mjs + testnet S1/S2/S5 hashes in docs/TESTNET-EVIDENCE.json | Horizon trusted; compare independent mirror |
| P0-B restart recovery | Persisted machine, UNKNOWN fail-closed, reissue once | src/recovery-machine.mjs + restart test | File persistence; PG-backed recovery state not yet |
| P0-C hash chain | No fork SQLite+PG, standalone + browser verifier | src/chain.mjs, hashchain-store, Rust pg chain CI marker, verify.html | Tamper detection needs published head |
| Testnet evidence | 5 scenarios real hashes where tx involved | docs/TESTNET-EVIDENCE.json, demo/testnet-demo.mjs | Testnet only; ephemeral accounts; S4 local guard, S5 lost-response simulated |

## Fase 6–11 claims (operator-run, 24 Dec 2026)
| Claim | Evidence |
|---|---|
| Rust↔JS decisions agree on 2,000 deterministic cases | `test-vectors/parity-vectors.json`, JS+Rust harnesses, CI `parity-differential` |
| Verifier classifies VERIFIED/INVALID/INCOMPLETE/EXPIRED/UNVERIFIED incl. duplicate/missing/tamper/replay | `src/verifier.mjs`, `test/verifier.test.mjs`, CLI exit codes |
| Sample receipt/bundle downloadable; JS-built bundle verifies in Rust | `docs/sample-*.json`, Rust `sample_bundle_from_js_verifies_in_rust` |
| 10 testnet scenarios, all proven settlements reservation-bound + digest | `docs/TESTNET-EVIDENCE-10.json`, `test/testnet-evidence-10.test.mjs`, Horizon links |
| Dashboard/simulator/portal compute live, not hardcoded | `index.html`/`verify.html` module imports, `test/dashboard.test.mjs` |
| Internal receipt is not claimed as payment proof | verifier disclaimer, README Q6, DEMO-INSTRUCTIONS |

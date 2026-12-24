# Claims — STELLAR AEGIS

**Payment Assurance Infrastructure**

**Secure Every Payment. Recover Every Failure.**

GateCheck + SettleBack = Stellar Aegis

| Module | Claim | Evidence | Limit |
|---|---|---|---|
| Aegis Validate — GateCheck engine | Preflight verdict GO/RISKY/WILL FAIL + unsigned repair | stellar-gatecheck@2.1.7 dependency; verdict aggregation in Rust kernel `rust/src/verdict.rs` | GO is not a guarantee; re-check before signing |
| Aegis Execute — payment execution | Anti-duplicate reservation + final gate before signing | Rust kernel `rust/src/guard.rs` + `rust/src/gate.rs`, 29 Rust tests + 6 PostgreSQL integration tests (verified settlement matrix, 8/20-client races, concurrency/resilience/partition simulation); JS reservePlan + verifyBeforeSigning | Unsigned handoff only: Aegis never signs, never submits, holds no keys. Execution is the operator's human signer. Rust PostgreSQL transactional store (`rust/src/pg_store.rs`, feature `postgres`, UNIQUE(sender, idempotency_key), 8/20-client race + verified-settlement integration tests in CI against real PostgreSQL) — multi-client simulation on one server, not production multi-server deployment |
| Aegis Recover — SettleBack engine | Diagnosis per operation + staged repair verification + unsigned recovery plan + one-to-one reconciliation | Rust kernel `rust/src/diagnosis.rs` + `rust/src/recovery.rs`; JS mirror `src/engines/recovery-verification.mjs` | A plan or submitted repair proves nothing: reissue eligibility requires fresh trustline/balance/authorization evidence; unknown/stale fails closed. Operator-run evidence; not a third-party audit. Ambiguous identical rows need memo/idempotency key |
| Aegis Verify — cryptographic evidence | Receipt binding verdict, gate, recovery, reconciliation; claims mapped to evidence | Rust `rust/src/receipt.rs` + JS `src/evidence-receipt.mjs` (canonical serialization, SHA-256 integrity, replay registry, cross-language digest vector); this file; evidence page | Evidence proves what was decided and bound, not that a payment settled; settlement proof is verified from the ledger (`rust/src/settlement.rs`, `src/engines/settlement.mjs`): successful tx + exactly matching payment operation; a bare hash is an operator assertion, not proof; PostgreSQL settlement is `mark_settled_verified` only, bare-hash helper is test-only |
| Rust main engine | Verdict, reservation, final gate, diagnosis/recovery decision, fee-bump pricing decided in Rust | `cargo test` 39/39 + 6 PostgreSQL integration, CI rust-kernel job | JS layer remains Horizon/XDR transport; kernel decision core in-memory; shared-host safety via the PostgreSQL transactional store above; production multi-host deployment not proven |
| No custody, no keys, no execution | No signing code in product path | Code inspection; receipt states it | Signer is outside Aegis |

Known gaps, stated plainly: customer pilot zero (highest impact), no
independent reviewer, no independent validation, traction 0 stars / 0 forks,
multi-host production deployment not proven (simulation only, from SettleBack).
Clean-clone reproduction is operator-run, not independent validation.

Final hardening evidence: rust/tests/final_hardening.rs + test/final-hardening.test.mjs (staged recovery, receipt integrity/replay, adversarial settlement/gate, 1,000 deterministic property cases), rust/tests/postgres_store.rs (verified settlement, 8/20-client races, settlement/release race, expiration/rollback/reconnect/connection-interruption/partition), docs/FINAL-HARDENING.md, docs/VALIDATION.md and
docs/INDEPENDENT-VALIDATION.md (reviewer packages: threat model,
assumptions, exact reproduce commands, expected results, limitations,
failed/skipped, production risks, async-replication data-loss window;
no independent reviewer yet). JS suite 45 tests. The Rust core has zero mandatory external dependencies; PostgreSQL is an optional feature with additional dependencies.

# Claims — STELLAR AEGIS

**Payment Assurance Infrastructure**

**Secure Every Payment. Recover Every Failure.**

GateCheck + SettleBack = Stellar Aegis

| Module | Claim | Evidence | Limit |
|---|---|---|---|
| Aegis Validate — GateCheck engine | Preflight verdict GO/RISKY/WILL FAIL + unsigned repair | stellar-gatecheck@2.1.7 dependency; verdict aggregation in Rust kernel `rust/src/verdict.rs` | GO is not a guarantee; re-check before signing |
| Aegis Execute — payment execution | Anti-duplicate reservation + final gate before signing | Rust kernel `rust/src/guard.rs` + `rust/src/gate.rs`, 15 Rust tests + PostgreSQL integration (race + partition simulation); JS reservePlan + verifyBeforeSigning | Unsigned handoff only: Aegis never signs, never submits, holds no keys. Execution is the operator's human signer. Rust PostgreSQL transactional store (`rust/src/pg_store.rs`, feature `postgres`, UNIQUE(sender, idempotency_key), 8-client race integration test in CI against real PostgreSQL) — multi-client simulation on one server, not production multi-server deployment |
| Aegis Recover — SettleBack engine | Diagnosis per operation + unsigned recovery plan + one-to-one reconciliation | Rust kernel `rust/src/diagnosis.rs`; SettleBack engines in src/engines | Operator-run evidence from SettleBack; not a third-party audit. Ambiguous identical rows need memo/idempotency key |
| Aegis Verify — cryptographic evidence | Receipt binding verdict, gate, recovery, reconciliation; claims mapped to evidence | receipt() in src/aegis.mjs; this file; evidence page | Evidence proves what was decided and bound, not that a payment settled; settlement proof is verified from the ledger (`rust/src/settlement.rs`, `src/engines/settlement.mjs`): successful tx + exactly matching payment operation; a bare markSettled hash is an operator assertion, not proof |
| Rust main engine | Verdict, reservation, final gate, diagnosis/recovery decision, fee-bump pricing decided in Rust | `cargo test` 15/15, CI rust-kernel job | JS layer remains Horizon/XDR transport; kernel decision core in-memory; shared-host safety via the PostgreSQL transactional store above; production multi-host deployment not proven |
| No custody, no keys, no execution | No signing code in product path | Code inspection; receipt states it | Signer is outside Aegis |

Known gaps, stated plainly: customer pilot zero (highest impact), no
independent reviewer, no independent validation, traction 0 stars / 0 forks,
multi-host production deployment not proven (simulation only, from SettleBack).
Clean-clone reproduction is operator-run, not independent validation.

Roadmap P0–P3 evidence: test/roadmap.test.mjs (property/fault/replay/recovery + P3 adapters/MCP), rust/tests/postgres_store.rs (race + partition fail-closed), docs/VALIDATION.md (reviewer package; no independent reviewer yet). JS suite 18 tests.

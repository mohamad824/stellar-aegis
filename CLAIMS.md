# Claims — STELLAR AEGIS

**Payment Assurance Infrastructure**

**Secure Every Payment. Recover Every Failure.**

GateCheck + SettleBack = Stellar Aegis

| Module | Claim | Evidence | Limit |
|---|---|---|---|
| Aegis Validate — GateCheck engine | Preflight verdict GO/RISKY/WILL FAIL + unsigned repair | stellar-gatecheck@2.1.7 dependency; verdict aggregation in Rust kernel `rust/src/verdict.rs` | GO is not a guarantee; re-check before signing |
| Aegis Execute — payment execution | Anti-duplicate reservation + final gate before signing | Rust kernel `rust/src/guard.rs` + `rust/src/gate.rs`, 12 Rust tests; JS reservePlan + verifyBeforeSigning | Unsigned handoff only: Aegis never signs, never submits, holds no keys. Execution is the operator's human signer. Single-host store in this repo; PostgreSQL store carried from SettleBack |
| Aegis Recover — SettleBack engine | Diagnosis per operation + unsigned recovery plan + one-to-one reconciliation | Rust kernel `rust/src/diagnosis.rs`; SettleBack engines in src/engines | Operator-run evidence from SettleBack; not a third-party audit. Ambiguous identical rows need memo/idempotency key |
| Aegis Verify — cryptographic evidence | Receipt binding verdict, gate, recovery, reconciliation; claims mapped to evidence | receipt() in src/aegis.mjs; this file; evidence page | Evidence proves what was decided and bound, not that a payment settled; settlement proof is the on-chain hash recorded via markSettled |
| Rust main engine | Verdict, reservation, final gate, diagnosis/recovery decision, fee-bump pricing decided in Rust | `cargo test` 12/12, CI rust-kernel job | JS layer remains Horizon/XDR transport; kernel store in-memory, multi-host via shared transactional store semantics |
| No custody, no keys, no execution | No signing code in product path | Code inspection; receipt states it | Signer is outside Aegis |

Known gaps, stated plainly: customer pilot zero (highest impact), no
independent reviewer, no independent validation, traction 0 stars / 0 forks,
multi-host production deployment not proven (simulation only, from SettleBack).
Clean-clone reproduction is operator-run, not independent validation.

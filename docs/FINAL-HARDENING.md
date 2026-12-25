# Stellar Praesidium — Final Security & Production Hardening

<!-- docs-consistency: v1
status: historical
commit: 2480274
timestamp: 2026-12-24
reproduction: verification commands and evidence recorded in body
result: hardening evidence recorded in body; not independent validation or audit
validation: operator-run
historical-reason: dated report (2026-12-24); kept as evidence, superseded by later reports where applicable
-->

**Payment Assurance Infrastructure — Secure Every Payment. Recover Every Failure.**

Operator-run engineering evidence, 24 Dec 2026. Not independent
validation, not a security audit, no customer pilot. Video held by
Zul; BUIDL not submitted.

## Security issues fixed

1. **PostgreSQL bare-hash settlement.** Before: `pg_store::mark_settled(id, hash)`
   settled on a supplied hash alone. After: production settlement is
   `mark_settled_verified(reservation_id, expected_hash, ledger_tx,
   operation_index)` — one atomic transaction, `SELECT ... FOR UPDATE`,
   verifies success, expected hash, sender, destination, asset, amount,
   memo and bound operation index against the reservation's own payout,
   stores ledger + operation index + evidence digest, and only then
   transitions. Rejection leaves the reservation reserved. Duplicate
   settlement with the same proven evidence is idempotent; conflicting
   evidence is rejected. The bare-hash helper remains only as
   `mark_settled_unverified_test_only` (Rust kernel, PostgreSQL store
   and JS guard alike).
2. **Recovery plan counted as recovery.** Before: a generated repair /
   reissue plan could be read as recovery. After: staged state machine
   `DIAGNOSED → REPAIR_REQUIRED → REPAIR_PROPOSED →
   REPAIR_EXECUTED_BY_OPERATOR → REPAIR_VERIFIED → REISSUE_ELIGIBLE →
   REISSUE_PROPOSED → SETTLEMENT_VERIFIED` (`rust/src/recovery.rs`, JS
   mirror `src/engines/recovery-verification.mjs`). Repair submission
   proves submission only; eligibility requires fresh trustline
   existence/limit headroom, sender balance, authorization state and
   explicit operator authorization, revalidated immediately before
   reissue. Unknown/stale/ambiguous fails closed. Every transition —
   accepted or rejected — writes an audit event with evidence digest.
3. **Ambiguous settlement evidence.** Identical payment operations
   without a bound operation index now prove nothing (`Ambiguous`);
   `verify_settlement_at` binds the exact operation. Memo must match
   exactly, including empty.
4. **Receipt integrity.** Payment receipts bind payment id, sender,
   destination, asset, amount, memo, idempotency key, preflight
   verdict, final gate result, status
   (PROPOSED/EXECUTED/VERIFIED/FAILED/UNKNOWN), tx hash, operation
   index, ledger, ledger verification, recovery actions,
   reconciliation, timestamps and evidence freshness — deterministic
   length-prefixed canonical serialization, SHA-256 integrity
   (implemented in-kernel; zero mandatory dependencies), replay /
   conflict / duplicate-operation registry, cross-language Rust/JS
   digest vector.

## Architecture

- Rust kernel (`rust/`, `aegis-kernel`) is the authoritative decision
  engine: verdict, reservation, final gate, diagnosis, staged
  recovery, settlement verification, receipts, fee-bump.
- The Rust core has zero mandatory external dependencies, while
  PostgreSQL is an optional feature (`postgres`) with additional
  dependencies.
- JavaScript is Horizon/XDR transport plus evidence collection
  (`fetchAccountEvidence` distinguishes exists / missing / unknown)
  and must not override kernel decisions.
- No custody, no keys, no automatic signing or submission anywhere.

## Tests (actual local output)

```
cargo test --manifest-path rust/Cargo.toml
  final_hardening: 7 passed (recovery, receipt, adversarial, property 1000)
  kernel: 20 passed · p0_regression: 2 passed
npm test
  tests 29 · pass 29 · fail 0
cargo fmt --check · cargo clippy --all-targets --features postgres -- -D warnings
  clean
cargo doc --no-deps --features postgres (RUSTDOCFLAGS=-D warnings)
  clean
```

PostgreSQL integration (6 tests, real PostgreSQL 17 in CI):
verified-settlement acceptance matrix, 8/20-client races (exactly one
winner), different keys all win, missing-key similarity one winner,
concurrent settlement (1 settled + 7 idempotent), settlement-vs-release
race (8 rounds, exactly one winner), expiration, rollback, reconnect
persistence, connection interruption via backend termination
(fail-closed), partition fail-closed/heal-blocked. Log lines
`PG ... EXECUTED` prove execution, never silent skip (missing
`AEGIS_PG_URL` in CI is a hard failure).

GitHub Actions: https://github.com/mohamad824/stellar-praesidium/actions/runs/51584143703
(all jobs success: JS Node 22.13.0 + 24, rust-kernel fmt/clippy/tests/
doc, rust-postgres against real PostgreSQL 17).

## Before / after (critical)

- Bare hash → settled **before**; rejected without ledger proof **after**.
- Repair proposed/submitted → reissue counted **before**; eligibility
  only after fresh verified repair evidence **after**.
- Two identical operations, no index → first match proven **before**;
  `Ambiguous`, nothing proven **after**.

## Remaining limitations

- No customer pilot (highest impact), no independent reviewer,
  validation or security audit; traction 0/0.
- PostgreSQL evidence is multi-client simulation against one real
  server — not production multi-server deployment, partition/failover
  of a real cluster, or database-server restart (reconnect persistence
  and backend termination are tested; server restart is not claimed).
- Horizon evidence freshness is bounded by the caller's max-age;
  Praesidium cannot prove evidence the transport did not fetch.
- Not production-ready until independently reviewed and piloted.

## Independent validation checklist

See docs/VALIDATION.md. A reviewer should reproduce clean-clone JS +
Rust suites, run the PostgreSQL integration against their own server,
attack the final gate / reissue allowlist / verified settlement /
receipt replay, and publish pass or fail.

## Recommended next milestone

One independent reviewer reproduction + one operator pilot with the
staged recovery flow on a real failed payout, published either way.

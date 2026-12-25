# Stellar Praesidium — Security Hardening Acceptance (24 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 2480274
timestamp: 2026-12-24
reproduction: commands/evidence recorded in body; no single reproduction command stated
result: actual results recorded in body at stated commit/date; gate does not re-run
validation: operator-run
historical-reason: dated report (2026-12-24); kept as evidence, superseded by later reports where applicable
-->

Operator-run verification; not independent validation, not a customer
pilot, not production multi-host proof.

## P0 before/after proof
`rust/tests/p0_regression.rs` uses only the pre-fix public API.
- Vulnerable commit `58f5356` (separate worktree, same test file):
  0 passed, 2 failed — missing sequence metadata returned READY;
  unknown failure was reissued.
- Current kernel: 2 passed, 0 failed.

## Criteria
- Final gate: missing `sequence_used`, missing signer sequence,
  negative/invalid sequence metadata, stale/inconsistent sequences all
  BLOCK (DRAFT — DO NOT SIGN). READY only with complete fresh metadata,
  bound reservations, safe simulation, no blocked step.
- Recovery reissue: explicit allowlist only
  (`success`, `op_no_trust`, `op_line_full`, `op_underfunded`) with
  verified destination/asset/positive amount. Unknown, ambiguous,
  bad-auth, unconfirmed, incomplete-metadata and no-repair classes
  ESCALATE / manual review in Rust, JS planner and batch mode.
- PostgreSQL: optional `postgres` Cargo feature, conditional
  `pg_store`, transactional reserve (advisory xact lock + UNIQUE
  sender/idempotency-key arbiter), conditional settle/release, exact
  identity `holds`. GitHub Actions runs a real PostgreSQL 17 service;
  missing `AEGIS_PG_URL` in CI is a hard failure, race/partition tests
  print EXECUTED markers.
- Evidence: settlement proven only by a successful ledger transaction
  with an exactly matching payment operation (sender, destination,
  asset, exact stroop amount, memo), bound to hash + operation index.
  Duplicate operation citations count once; omitted payouts cannot
  yield Proven; a plan alone is `planned_not_proven`.

## Tests
Rust 22/22 + 2 PostgreSQL integration tests in CI; JS 24/24.

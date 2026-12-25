# Adversarial validation — operator-run, NOT independent review

<!-- docs-consistency: v1
status: historical
commit: 39e09f4
timestamp: 2026-12-24
reproduction: adversarial checks recorded in body (24 Dec 2026 run)
result: operator-run adversarial validation results in body; not independent review
validation: operator-run
historical-reason: dated report (2026-12-24); kept as evidence, superseded by later reports where applicable
-->

Run 24 Dec 2026 by the project operator (Critical Fix 5). This is not
independent reviewer validation and not a customer pilot; both remain
absent and are stated as such everywhere.

| Scenario | Where | Result |
|---|---|---|
| Concurrent payment (16 threads, one idempotency key) | rust/tests/kernel.rs `adversarial_concurrent_stale_ambiguous_duplicate` | exactly 1 reservation |
| Concurrent PostgreSQL race (8 clients, real PostgreSQL 17 in CI) | rust/tests/postgres_store.rs, CI rust-postgres job `--nocapture` | exactly 1 winner; CI log prints `PG RACE EXECUTED` |
| Stale XDR (sequence moved on / metadata missing / signer sequence unavailable) | gate block matrix test | BLOCK, DRAFT — DO NOT SIGN |
| Ambiguous transaction (unknown/bad-auth/not-authorized classes) | reissue every-class matrix + JS critical-fixes test | ESCALATE/manual review, never reissue |
| Duplicate settlement (replay settle, release settled, re-reserve) | adversarial test | AlreadySettled / release refused / blocked |
| Database partition (unreachable PostgreSQL, then heal) | postgres_store.rs partition test, CI log `PG PARTITION EXECUTED` | fail-closed, heal blocked by winner |
| Evidence binding (hash + operation index; plan alone) | settlement evidence test + JS receipt test | proven only with ledger evidence |
| XDR tamper after validation (destination/amount/asset/memo/extra op/fee/network/source/sequence) | test/signing-and-recovery-states.test.mjs | DO NOT SIGN, no authorization issued |
| Gate bypass (forged/serialized verdict) + duplicate signing (incl. concurrent, re-issued authorization, wallet failure) | test/signing-and-recovery-states.test.mjs | wallet never called / exactly one signing / envelope burned |
| Uncertain outcome (lookup error, ambiguous ops, hash mismatch, unproven payout) | JS + rust/tests/signing_recovery_states.rs | UNKNOWN, never CONFIRMED/FAILED, never reissued |

Limits: single-server PostgreSQL simulation, not production multi-host
deployment, partition of physical servers, or failover. Async
replication window applies to any future deployment.

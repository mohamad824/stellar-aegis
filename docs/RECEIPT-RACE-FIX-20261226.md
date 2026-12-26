<!-- docs-consistency: v1
status: historical
historical-reason: dated fix report (26 Dec 2026, anchor 7464a07, JS 529); superseded as current state by PG-FAILURE-IDENTITY-STRICT-20261226.md
commit: 7464a07
timestamp: 2026-12-26T03:55:00Z
reproduction: PostgreSQL race test in test/postgres-final-hardening.test.mjs (CI marker JS PG RECEIPT RACE EXECUTED); JS 529 pass / 0 fail / 20 skipped
result: registerReceipt locks all identities in sorted order, rowCount checked, conflict rolls back; pilot 0, independent reviewer 0
validation: operator-run
-->

# Critical fix: registerReceipt race (26 Dec 2026)

Finding (Zul, 26 Dec 2026 10:50 WIB): `registerReceipt()` in
`src/stores/postgres-registries.mjs` took an advisory lock only on
`integrityDigest`. Two different receipts for the same `paymentId`
(different digests) took different locks, both passed the owner
checks, and the loser's conflicting `INSERT ... ON CONFLICT DO
NOTHING` was silently ignored because `rowCount` was unchecked — both
could return `{ ok: true }`, breaking one-receipt-per-payment across
processes.

Reproduced before the fix: the new 8-process race test against the
previous code produced **two** `ok: true` results for one paymentId.

Fix:

- All claimed identities (digest, payment, ledger operation,
  sender+idempotency) are computed before locking; advisory
  transaction locks cover **every** identity.
- Locks are acquired in one global sorted order, so overlapping
  claim sets cannot deadlock.
- `rowCount` is checked for every insert; any identity that fails
  to claim throws inside the transaction, rolling back **all**
  claims — a rejected receipt burns nothing and returns
  `ok: false`, never `ok: true` on a lost conflict.

Audit of the same pattern elsewhere: `#claim` (approval replay,
signing burn, intent replay) is a single insert with `rowCount`
checked; signing authorizations run under one global advisory lock
with plain inserts (PK violation rolls back); operator key-registry
create/CAS check `rowCount`; `postgres-store.mjs` reservation insert
and `postgres-recovery.mjs` check `rowCount`. No other unchecked
multi-identity claim was found.

Test: `scripts/pg-receipt-child.mjs` + the security-registries test
in `test/postgres-final-hardening.test.mjs` race 8 processes with
different receipts for one paymentId — exactly one succeeds, seven
are rejected, the payment row binds to the winner's digest, and no
loser digest row exists (rollback). CI requires the
`JS PG RECEIPT RACE EXECUTED` marker (17 PostgreSQL markers).

Honest limits unchanged: pilot 0, independent reviewer 0, no
security audit, production HA not proven.

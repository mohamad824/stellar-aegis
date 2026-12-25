# Top-5 final hardening — baseline audit (Fase 1)

<!-- docs-consistency: v1
status: historical
commit: 4ee8998
timestamp: 2026-12-24
reproduction: npm test
result: baseline audit findings recorded in body; operator-run, pilot 0
validation: operator-run
historical-reason: dated report (2026-12-24); kept as evidence, superseded by later reports where applicable
-->

Date: 24 Dec 2026. Branch: `top5-final-hardening` (from `4ee8998`).
Operator-run audit, not independent validation; pilot 0.

## Baseline verified before changes

| Suite | Result |
|---|---|
| `npm test` | 88 pass / 0 fail |
| `cargo test --manifest-path rust/Cargo.toml` | 48 pass / 0 fail |
| PostgreSQL (Rust, CI) | 8/32/100-client + multi-process races, verified settlement, crash probes, chain no-fork — CI-only at baseline, no local server |

## Gaps found (what Fase 2–5 must close)

### Settlement (Fase 2)
1. **Production path calls the test-only API.** `settleWithLedgerProof`
   (`src/engines/settlement.mjs`) and `settleReservationFromLedger`
   (`src/ledger-settlement.mjs`) verify evidence, then apply it via
   `markSettledUnverifiedTestOnly(id, hash)`. The verified evidence is
   discarded at the state transition: no digest, ledger, operation
   index or timestamp is stored, and nothing re-validates the evidence
   against the reservation record itself (the caller supplies the
   payout — evidence for a *different* reservation with a similar
   payout is only as safe as the caller).
2. **No `markSettledVerified(reservationId, ledgerEvidence)`** on the
   JS guard (sync or async/Postgres). Rust PG has
   `mark_settled_verified`, but without network binding, evidence
   freshness, settled-at timestamp, or a database UNIQUE constraint
   on the evidence identity — the same ledger operation could settle
   two reservations carrying identical payouts.
3. **Evidence validation holes (JS `verifySettlement`):** ledger
   number not validated (0/missing accepted), network not checked,
   memo type not checked (a `hash` memo whose bytes print like the
   text memo would match), no evidence freshness/expiry, no
   reservation-expiry check at settlement, hash format unchecked.
4. **Horizon fetch is not fail-closed on partial data:**
   `fetchSettlementProof` treats an operations-page failure as zero
   operations; `fetchHorizonSettlement` silently truncates after 10
   pages, trusts the `next` href origin, lets JSON/parse errors throw,
   and has no timeout. Partial evidence must never settle.

### Reservation binding (Fase 3)
5. Reservations bind sender/destination/asset/amount/memo/
   idempotency key (checked at the final gate), but **not** network,
   plan digest, envelope hash/digest, operation index, or receipt
   digest. A reservation made for a testnet plan is indistinguishable
   from a mainnet one in the record.

### PostgreSQL atomicity (Fase 4)
6. JS `PostgresGuardStore.reserve` is check-then-insert: safe for the
   keyed identity (UNIQUE arbiter) but the no-key similarity path can
   race (NULL keys never conflict). No advisory lock, no transaction.
7. JS Postgres store has no settlement-evidence columns/unique
   constraint and no hash-chain append/verify (Rust has both).
8. Concurrency proof stops at 100 clients (Rust CI); 200 not covered.
   JS Postgres path has no real-server integration test in CI.

### Recovery repository (Fase 5)
9. Recovery lifecycle persistence is a single-host JSON file
   (`RecoveryMachine`). No PostgreSQL-backed repository: no atomic
   multi-worker transition, no version compare-and-swap, no
   per-action receipt, no idempotent retry after a lost response,
   no database-level max-one-reissue-proposal constraint.

## Plan

- Fase 2: `markSettledVerified(reservationId, ledgerEvidence)` as the
  only production settlement path (JS sync + async PG + Rust PG),
  full evidence validation, atomic unique evidence identity,
  timestamp + digest stored; Horizon fetch fail-closed
  (timeout/404/partial).
- Fase 3: reservation binding extended with network/plan/envelope/
  operation-index/receipt; gate and settlement enforce it.
- Fase 4: JS PG advisory-lock reserve, evidence unique constraint,
  chain append/verify; 8/32/100/200 concurrency + multi-process on
  a real server for both JS and Rust.
- Fase 5: PostgreSQL recovery repository with atomic audited
  transitions, per-action receipts, idempotent action keys,
  restart-to-UNKNOWN, two-worker race safety, max-one proposal.

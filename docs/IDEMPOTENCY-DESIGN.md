# Idempotency Design — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 5725d22
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && node --test test/ecosystem.test.mjs && npm run compare:ecosystem
result: ecosystem-native assurance layer operator-run; SDP adapter tested against an operator-run local SDP 7.2.0 deployment (testnet payment SUCCESS ledger 6434451, smoke ledger-verified 1/1); not a third-party tenant, not production; pilot 0, independent reviewer 0
validation: operator-run
-->

Two different duplicates, never conflated:

- **Duplicate business instruction** — the same sender + idempotency
  key (or the same external instruction id arriving from SDP, a
  wallet flow, a facilitator, or a retrying worker). Blocked by
  `CrossSystemIdempotencyGuard` over the existing DuplicateGuard
  backends: in-memory, file (single host, cross-process lock), SQLite,
  and PostgreSQL `UNIQUE(sender, idempotency_key)` (multi-host).
- **Duplicate Stellar transaction hash** — the same envelope observed
  again. Safe to reconcile by hash; never resubmit a changed
  transaction. A *different* hash for one business instruction is a
  duplicate-payout risk and escalates.

Atomicity: the store's unique constraint is the final arbiter; check
and insert run inside the store transaction, so concurrent workers,
multiple instances, retries, and restarted processes converge on one
reservation (tested: 32 concurrent instructions → 1 reservation;
durable file store across instances; PostgreSQL races in CI).
Store failure fails closed — nothing is reserved, nothing proceeds.
Without an idempotency key there is no hard protection: similar prior
payouts require explicit operator confirmation.

# Quickstart — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: aa3185b
timestamp: 2026-12-26T10:10:00Z
reproduction: npm ci && npm run judge:path && npm test
result: synchronized to anchor aa3185b; JS 600 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

**Never Lose Track of a Stellar Payout.** Payment assurance for
marketplace payout operators: PROTECT prevents duplicate payouts,
RECOVER resolves uncertain outcomes without blind resubmission, VERIFY
proves settlement from Stellar ledger evidence. Non-custodial: no keys,
never signs, never submits.

## 1. See it work (60 seconds, offline)

```bash
npm ci
npm run judge
```

Duplicate blocked → uncertain outcome held → settlement verified.
Simulation is labelled SIMULATION; nothing here is a live transaction.

## 2. Run the test suite

```bash
npm test
npm run judge:path
node scripts/docs-consistency.mjs
```

PostgreSQL-gated tests skip without a database and run in CI; skipped
is never counted as passed. With Docker, one command runs them against
the same digest-pinned PostgreSQL CI uses — no manual install:

```bash
npm run test:postgres:docker   # compose up --wait, PG suite (fail, never skip), teardown
npm run setup:guided           # probe x402/SDP testnet prerequisites, exact next command
```

Horizon investigation falls back to a second operator source when the
primary is down; if every source is down, previously fetched evidence is
labelled `UNVERIFIED_STALE_CACHE` — never a fresh pass.

## 3. Try the operator demo

- Live demo: https://mohamad824.github.io/stellar-praesidium/
- Plain-language guide: https://mohamad824.github.io/stellar-praesidium/start.html
- Dashboard (demo data labelled SIMULATION):
  https://mohamad824.github.io/stellar-praesidium/dashboard.html

## 4. Evaluate as an operator (self-service)

Follow [docs/PILOT-KIT.md](docs/PILOT-KIT.md) on testnet with your own
data. Pilot operators so far: 0 — your run would be the first, and the
kit says exactly what to record.

## 5. Integrate

See [INTEGRATION.md](INTEGRATION.md) for where Praesidium sits beside
SDP, wallets, Horizon/RPC, Soroban anchoring, and x402 — and where it
stops. Production/multi-operator deployment requires explicit strict
configuration and PostgreSQL; see [SECURITY.md](SECURITY.md).

> Binary name: the active CLI is `praesidium` (`bin/praesidium.mjs`).
> `package.json` also declares an `aegis` bin alias pointing at
> `bin/aegis.mjs` — that is a deprecated compatibility shim kept only so
> historical commands and evidence references keep working. It is not an
> active product identity; new usage must use `praesidium`.

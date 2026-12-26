# x402 live testnet E2E — OpenZeppelin Channels facilitator (26 Dec 2026)

<!-- docs-consistency: v1
status: historical
historical-reason: dated report (26 Dec 2026); counts/anchor are that stage, superseded by PG-FAILURE-IDENTITY-STRICT-20261226.md (JS 530, anchor 1f65954)
commit: 0233a8f
timestamp: 2026-12-26T06:54:00+07:00
reproduction: npm ci && npm run x402:live
result: real x402 exact v2 settle through OpenZeppelin Channels testnet facilitator, 0.1 testnet USDC, Horizon ledger 6443840 successful, replay refused, Praesidium assurance around it; JS 529 pass / 0 fail / 20 skipped; pilot 0, independent reviewer 0
validation: operator-run
-->

Classification: **REAL TESTNET, operator-run, disposable accounts.**
This supersedes the x402 half of the 25 Dec audit
(`docs/MPP-X402-AUDIT-20261225.md`, historical): x402 is no longer
mapping-only. MPP remains mapping-only. Customer pilot 0,
independent reviewer 0, not production, not mainnet.

## What ran

`scripts/x402-live-testnet.mjs` (approved by Zul 26 Dec 2026):

1. Fresh OpenZeppelin Channels testnet API key generated from the
   public endpoint, held **in memory only** — never printed, never
   written to disk or repo. (A probe key that briefly appeared in a
   local tool output during development was discarded unused.)
2. Facilitator `GET /supported` via the official `@x402/core`
   `HTTPFacilitatorClient`: exact scheme, `stellar:testnet`, x402 v2,
   fees sponsored.
3. Disposable payer/payee friendbot accounts; payer bought testnet
   USDC on the testnet DEX with friendbot XLM (path payment,
   tx `307e96cf…115df`). The hosted facilitator rejects other assets:
   an own-issued SAC asset was refused with `unsupported_asset`
   (verified same day), so the settle uses real testnet USDC
   (SAC `CBIELTK6…QDAMA`).
4. Praesidium assurance **before** signing: requirement mapped via
   `x402RequirementToPreflight`, `validatePaymentInput` ok,
   `reservePlan` reserved, duplicate reservation refused.
5. Payer signed only the Soroban authorization entry
   (`@x402/stellar` `ExactStellarScheme`); facilitator `/verify`
   valid, `/settle` success:
   tx `14b03bbb1f8fb19dcdf002af4c338b6e73fa4350a90a589ad0ef360674c1b051`.
6. Replay of the same payload refused by the facilitator
   (`invalid_exact_stellar_payload_simulation_failed` — auth-entry
   nonce is single-use). No double settle.
7. Independent Horizon read-back: successful, ledger **6443840**,
   payee USDC 0 → 0.1000000, payer 17.3292581 → 17.2292581.
   `x402SettleToRecovery` classified the settle `success` with the
   verify-against-ledger action.

Machine-readable evidence: `docs/X402-LIVE-TESTNET-20261226.json`
(secret-free; guarded by `test/x402-live-testnet.test.mjs`).
Reproduce: `npm ci && npm run x402:live` — generates its own key and
disposable accounts each run; amounts/hashes will differ.

## Honest limits

- Testnet only; testnet USDC has no value; not mainnet/production.
- Operator-run by the author around disposable accounts — proves
  facilitator interop and the assurance composition, not customer
  adoption. Pilot 0, reviewer 0, WTP unmeasured.
- Praesidium itself still never signs or submits: the payer's signer
  signed the auth entry and the facilitator submitted, exactly the
  non-custodial boundary the product claims.
- `@x402/core`/`@x402/stellar` 2.35.0 are devDependencies used by
  this script only; the assurance library has no x402 dependency.

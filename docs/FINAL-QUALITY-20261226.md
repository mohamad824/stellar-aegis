# Final Quality Upgrade — Stellar Praesidium (26 Dec 2026)

<!-- docs-consistency: v1
status: current
commit: d8b4a51
timestamp: 2026-12-26T10:20:00Z
reproduction: npm ci && npm run demo:60 && npm run validate:full
result: synchronized to anchor d8b4a51; JS 602 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

One product, three pillars: PROTECT, RECOVER, VERIFY. Non-custodial;
never holds keys, never signs, never submits. Complements Stellar SDK,
Horizon/RPC, SDP, wallets, and signers — replaces none of them.
Pilot operators: 0. Independent reviewers: 0. Security audits: 0.
Willingness-to-pay: not measured. Not production-ready; shared
PostgreSQL is not proof of production HA.

## Identity cleanup (Aegis rename, safe)

- Primary CLI is now `bin/praesidium.mjs`; `package.json` bin
  `praesidium` points there. Verify/independent-verify/MCP bins renamed
  the same way (`bin/praesidium-verify.mjs`, etc.).
- `bin/aegis*.mjs` remain only as deprecated compatibility shims so
  historical commands and evidence references keep working; the `aegis`
  bin alias points at the shim, not at product code.
- CLI help, usage strings, dashboard, and REST messages say
  `praesidium` / `PRAESIDIUM_API_KEY` / `PRAESIDIUM_GUARD_DB` (legacy
  `AEGIS_*` env names still accepted as fallback).
- Judge surfaces (README, index, start, dashboard, judge, compare)
  carry no active Aegis branding — asserted by
  `test/final-quality-identity.test.mjs`. Internal protocol identifiers
  (`aegis-*` evidence kinds, `src/aegis.mjs`) are retained for evidence
  provenance; renaming them would break verification of published
  bundles, so they are documented as historical, not active branding.
- The SettleBack daily-scan link on evidence.html is labelled a
  historical predecessor-project scan, not a separate active product.

## Developer experience

- One judge demo command: `npm run demo:60` (offline, deterministic,
  under 60 seconds; alias of `judge:path`).
- One full-validation command: `npm run validate:full` (docs gate +
  counted JS/Rust suites + evidence verifier + simulated demo).
- Specialist scripts remain available for engineering; the judge
  workflow needs only the two commands above.

## Testnet hash verification (live Horizon, 26 Dec 2026, operator-run)

Scenario hashes in `docs/TESTNET-EVIDENCE-10.json` re-fetched from
Horizon testnet: S1/S2/S6/S7/S8/S10 successful on-ledger (ledgers
6419169–6419176), S3 failed on-ledger as recorded (missing trustline),
S5 rejected `tx_too_late` and correctly absent from Horizon (404).
Chain-entry hashes are evidence-chain digests, not transaction hashes.
This is operator-run testnet evidence, not external validation.

## First screen

Landing page and README now open with: "A marketplace pays hundreds of
sellers. One network timeout creates uncertainty: was the seller paid
or not?" followed by prevent-duplicate / hold-uncertain /
verify-settlement.

## Honest score (operator-assessed, aspirational target 9.5)

| Category | Score | Basis |
|---|---|---|
| Code Quality | 9.0 | JS 602 pass / 0 fail / 31 skipped, Rust 62, semantic docs gate |
| Innovation | 8.5 | Assurance layer around execution, not a new chain/token |
| Working Product | 9.0 | Testnet evidence re-verified live; demo reproducible offline |
| Security | 9.0 | Fail-closed gates, replay/idempotency, PostgreSQL atomicity in CI |
| UX/UI | 9.0 | Three pillars, plain language, one demo command |
| Stellar Integration | 9.0 | Horizon/RPC, SDP smoke, Soroban anchor, x402 testnet |
| Market Fit | 5.5 | Pilot 0, reviewer 0, audit 0, WTP not measured |

Total remains capped near 8.4/10 by market evidence that no code change
can fabricate. Next real step: one external operator running the
self-service pilot (`npm run pilot:self-service`).

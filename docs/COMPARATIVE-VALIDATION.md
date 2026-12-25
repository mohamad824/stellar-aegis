# Comparative Validation — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 5725d22
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && node --test test/ecosystem.test.mjs && npm run compare:ecosystem
result: ecosystem-native assurance layer operator-run; SDP adapter tested against an operator-run local SDP 7.2.0 deployment (testnet payment SUCCESS ledger 6434451, smoke ledger-verified 1/1); not a third-party tenant, not production; pilot 0, independent reviewer 0
validation: operator-run
-->

Reproduce: `npm run compare:ecosystem`
(`scripts/comparative-validation.mjs`, exit 0 only if every
Praesidium protection held).

Evidence type: **SIMULATION**. The baseline is a submission-only flow
without an assurance layer, stated as an assumption. It is **not a
measurement of SDP** — SDP's own retry and channel-account behaviour
is complementary infrastructure, not modelled as a weakness, and no
SDP weakness is claimed.

Scenarios (baseline model vs with Praesidium, overhead measured per
scenario in the JSON output): concurrent duplicate instructions
(32 → 1 reservation, 31 blocked), timeout then retry (retry not
reserved; duplicate hash classified), ledger mismatch (detected
`INCORRECT_DESTINATION`), receipt tampering (integrity `INVALID`),
RPC unavailable (`MISSING_EVIDENCE`, never assumed), database
failure (fail-closed, nothing reserved), policy gate (over-limit
payment `DENY` with rule id). Real testnet evidence is separate:
`docs/OPERATOR-100-TESTNET-20261225.md`.

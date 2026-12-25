# Ecosystem Compatibility — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 5725d22
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && node --test test/ecosystem.test.mjs && npm run compare:ecosystem
result: ecosystem-native assurance layer operator-run; SDP tested on an actual operator-run local SDP 7.2.0 testnet deployment (ledger 6434451), adapter mapping regression-tested, simulation labelled separately; pilot 0, independent reviewer 0
validation: operator-run
-->

**Independent Payment Assurance for the Stellar Ecosystem.**
**Works with Stellar. Protects what happens around every payment.**

Praesidium is an assurance and control layer beside existing Stellar
infrastructure. It does not build a competing payment platform.

| Existing component | What it already does (not recreated) | What Praesidium adds |
|---|---|---|
| Stellar Disbursement Platform (SDP) | Bulk disbursements, dashboard/API, Transaction Submission Service, channel accounts, queueing, retry/resubmission, distribution accounts | Independent policy decision, cross-system idempotency identity, reconciliation against ledger evidence, verifiable receipts |
| Stellar RPC | Real-time state, Soroban simulation, submission, recent history in a bounded retention window (about 7 days by default) | UNKNOWN handling that respects retention limits; archival/indexer strategy for older evidence |
| Horizon | Parsed classic history, accounts/payments/operations; SDF-hosted history is bounded and Horizon is nearing end-of-life | Dual-source corroboration; disagreement fails closed as UNKNOWN/UNVERIFIED |
| Stellar SDK | Transaction building, signing primitives, network access | Unsigned handoff bound to a validated plan; Praesidium never holds keys |
| Wallets / signers | Key custody and signing | One-time execution authorization bound to exact content + network |
| x402 / MPP facilitators | Machine-payment protocol flows | Assurance mapping (preflight + recovery lookup); x402 live testnet facilitator settle demonstrated 26 Dec 2026 (docs/X402-LIVE-TESTNET-20261226.md), MPP mapping-only |

Overlap audit conclusion: bulk processing, RPC, wallet infrastructure,
submission, basic monitoring, and SDP retry/channel-account management
already exist and are deliberately not recreated. The differentiating
layer is `src/ecosystem.mjs`: policy-as-code, cross-system
idempotency, independent reconciliation, verifiable receipts,
execution authorization, and external adapters.

**Positioning:** Stellar Praesidium protects marketplace payouts against duplicate payments, uncertain settlement outcomes, and unsafe recovery. Stages: VALIDATE → PROTECT → RECOVER → VERIFY.

**SDP evidence levels, kept separate:** actual deployment testing =
operator-run local SDP 7.2.0 on Stellar testnet, real disbursement
SUCCESS at ledger 6434451, Praesidium smoke mapped 1/1 and
Horizon-verified (docs/SDP-LIVE-DEPLOYMENT-20261225.md) — not a
third-party tenant, not production. Adapter mapping = `mapSdpPayment`
against verified upstream JSON shapes with regression tests. Local
simulation = labelled mock/comparative fixtures (`compare:ecosystem`),
never presented as SDP. Stellar testnet evidence = operator-run
hashes (pilot 0), distinct from all three above.

Sources (official Stellar docs, checked 25 Dec 2026):
https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/design-and-architecture
and https://developers.stellar.org/docs/data/apis

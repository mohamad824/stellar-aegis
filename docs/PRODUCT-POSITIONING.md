# Product Positioning — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 37d7dbf
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && npm run demo:market-fit && npm run judge:path
result: canonical metadata block at anchor a07e01d; JS 489 pass / 0 fail / 18 skipped operator-run; pilot 0, independent reviewer 0, no customer validation claimed
validation: operator-run
-->

**Headline:** Never Lose Track of a Stellar Payout.

**Category:** Payment Assurance Infrastructure for Stellar.

**Subtitle:** Prevent duplicate marketplace payouts, resolve uncertain payment
outcomes, and verify every settlement with ledger-backed evidence.

**Tagline retained:** Secure Every Payment. Recover Every Failure.

## Canonical metadata (copy verbatim on every surface)

- **Name:** Stellar Praesidium
- **Headline:** Never Lose Track of a Stellar Payout.
- **Category:** Payment Assurance Infrastructure for Stellar.
- **Description:** Never Lose Track of a Stellar Payout. Payment
  Assurance Infrastructure for marketplace payout operators:
  prevent duplicate payouts, recover UNKNOWN outcomes, verify
  settlement with ledger-backed evidence.
- **Tagline:** Secure Every Payment. Recover Every Failure.
- **Boundary:** No custody, no keys, never signs, never submits.
- **Repo:** https://github.com/mohamad824/stellar-praesidium
- **Demo:** https://mohamad824.github.io/stellar-praesidium/

Surfaces aligned to this block: GitHub About, `package.json`
description, README first screen, landing/judge/live/evidence/verify
page titles + meta descriptions, BUIDL draft. Page-specific suffixes
(judge page, live demo, evidence) may follow the canonical
description; the canonical sentences themselves do not change.
Historical dated reports keep their original wording.

**Who (primary):** marketplace payout operators using Stellar.
**Secondary:** payroll providers, remittance platforms, and batch
disbursement infrastructure.

**What:** pre-signing validation, duplicate-payout protection, UNKNOWN recovery
from ledger evidence, and independently verifiable settlement receipts.

**Why it matters:** a payout that fails silently, lands twice, or cannot be
proven creates support cost, reconciliation work, and audit risk. Public
mainnet pain evidence: docs/PAIN-EVIDENCE.md (154–174 payout-relevant failures
per 5,000 sampled transactions, trading noise excluded; pilot still 0).

**Positioning (one story, every surface):** Stellar Praesidium protects marketplace payouts against duplicate payments, uncertain settlement outcomes, and unsafe recovery.

**Primary problem:** an operator cannot safely retry a payment when its
outcome is uncertain. **Primary value:** prevent duplicate payouts,
determine whether a payment actually settled, and provide verifiable
evidence.

**How:** VALIDATE (check payments before execution) → PROTECT (prevent
duplicate and unauthorized payment execution) → RECOVER (resolve
uncertain and failed payments safely) → VERIFY (prove payment outcomes
with verifiable evidence), beside the operator's signer. Internal
components map into these four stages; internal APIs, Rust modules,
protocol identifiers, and historical evidence keep their names.

**SDP claim levels (never conflated):** (1) actual SDP deployment
testing — operator-run local SDP 7.2.0 on testnet, real disbursement
SUCCESS at ledger 6434451, smoke mapped 1/1 Horizon-verified
(docs/SDP-LIVE-DEPLOYMENT-20261225.md); (2) adapter mapping —
`mapSdpPayment` against verified upstream JSON shapes, regression-tested;
(3) local simulation — labelled mock/comparative fixtures, not SDP;
(4) Stellar testnet evidence — operator-run hashes, pilot 0. No
third-party SDP tenant, no production claim.
No custody, no keys, never signs, never submits.

**Different:** integrated assurance loop, not a generic blockchain security
platform and not a replacement for SDP, wallets, or x402 facilitators.

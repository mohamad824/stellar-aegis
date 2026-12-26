# Competitive Analysis (honest, no invented competitor scores)

> **HISTORICAL — superseded snapshot** (base `2480274`). Statements below describe that stage only and are not current claims; current signing scope is A/B/C in SECURITY.md and current counts are in TEST-RESULTS.md.
Field sampled 23 Dec: ~95 unique builds of 791; ~15-20 at/above our class
(Veil, Stellar Policy Pay, KLYRO, Tella, Navline...). Competitors stronger:
on-chain enforcement, mainnet value, consumer surface, ZK, live fund demos.
Praesidium differentiation: prevent+reserve+recover+verify closed loop, Rust
kernel, reservation-bound ledger evidence, UNKNOWN-safe recovery, independent
verifier. Judge-visible weaknesses: pilot/reviewer/traction zero, entry #3
perception. Highest-impact remaining: pilot, independent reproduction, video.

## Alternatives and why an operator would switch (25 Dec 2026)
- **SDP / disbursement platforms** send payouts; Praesidium sits beside
  them as the assurance/recovery layer, it does not replace sending.
- **Spending guardrails** (OrbitGuard/Policy Pay class) enforce caps
  on-chain — stronger enforcement, but no UNKNOWN recovery or batch
  reconciliation.
- **Preflight-only tools** (Agent Guard class) stop at DENY; Praesidium
  adds repair, reservation, recovery, and proof.
- **x402 recovery** (Encore402 class) is deep but narrow to API payments;
  Praesidium covers batch payout operators plus x402/MPP adapters.
Switching cost is low by design: unsigned handoff, operator keeps keys
and signer, CSV in, evidence out. Underserved problem: the uncertain
middle — timeout/UNKNOWN/duplicate — where double-pay actually happens.
No competitor weakness or market statistic is invented here; field
sample limits (~600 of 791 builds not publicly visible) apply.

# Updated Competitive Analysis — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 38e950c
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && npm run demo:market-fit && npm run judge:path
result: market-fit final refinement at anchor 38e950c; JS 400 pass / 0 fail / 18 skipped operator-run; pilot 0, independent reviewer 0, product-market fit not claimed
validation: operator-run
-->

Basis: sampled Stellar Full Orbit field (~95 public builds of 791,
23 Dec 2026; ~600 builds not publicly visible, so this is a sample,
not the field) plus the ecosystem alternatives below. No competitor
is claimed unable to perform a function without evidence.

## The specific advantage: one integrated loop
**VALIDATE → EXECUTE → RECOVER → VERIFY** for marketplace payout
operators: recipient-readiness validation before signing,
idempotency-bound duplicate protection with unsigned handoff,
UNKNOWN recovery from ledger evidence (never blind reissue), and
offline-verifiable settlement receipts. Individual capabilities
exist elsewhere; the claim is the closed loop in one workflow,
beside existing infrastructure.

Praesidium does **not** replace payment infrastructure, wallets,
signers, SDP, or Stellar RPC/Horizon. It holds no custody and no
keys, never signs, never submits.

| Alternative | What it does well | Where Praesidium adds value / loses |
|---|---|---|
| Stellar simulation / wallet preflight | catches some failures pre-signing | adds batch risk summary, duplicate guard, recovery, receipts; preflight alone has no UNKNOWN state machine |
| SDP / payment orchestration | sends disbursements at scale | assurance layer beside SDP; SDP remains the sender |
| Transaction monitoring | observes outcomes | explicit UNKNOWN handling that refuses blind reissue, tied to reservations |
| Reconciliation tools | matches records after the fact | one-to-one ledger reconciliation bound to reservations and receipts |
| On-chain guardrail vaults (sampled: OrbitGuard, Policy Pay) | enforcement on-chain, stronger than off-chain checks | Praesidium has no vault enforcement; adds recovery/reconciliation/evidence depth they lack |
| x402 recovery tools (sampled: Encore402) | narrow agent-payment idempotency recovery, testnet-proven | Praesidium scope is batch marketplace payouts; its x402/MPP adapters are mapping-only, no wire protocol or peer interop |
| Preflight agents (sampled: Stellar Agent Guard) | XDR rule checks + MCP | stops at DENY; Praesidium adds repair plan, reservation, recovery, proof |
| Consumer/ZK/mainnet entries (sampled: Veil, KLYRO, Tella, Navline) | user surface, mainnet or ZK appeal to judges | Praesidium is operator infrastructure, testnet-only today, no consumer surface |

## Weaknesses that remain
Pilot 0 and reviewer 0 (adoption unproven), no on-chain
enforcement, signing authorization bounded to one host/shared
filesystem for the durable registry, MPP/x402 mapping-only,
Freighter path not yet exercised with a physical wallet, not
production-ready. Differentiation is credible on workflow depth
and verifiable evidence; it is not evidence of market demand.

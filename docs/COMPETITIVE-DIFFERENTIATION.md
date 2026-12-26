# Competitive Differentiation — Stellar Praesidium

<!-- docs-consistency: v1
status: current
commit: 38e950c
timestamp: 2026-12-25T09:35:00Z
reproduction: npm ci && npm run demo:market-fit && npm run judge:path
result: market-fit transformation at anchor a07e01d; JS 507 pass / 0 fail / 18 skipped operator-run; pilot 0, independent reviewer 0, no customer validation claimed
validation: operator-run
-->

Individual capabilities exist elsewhere; the claim is the integrated loop.
No competitor is claimed unable to perform a function without evidence.

| Alternative | What it does well | Where Praesidium adds value |
|---|---|---|
| Stellar simulation / wallet preflight | catches some failures pre-signing | batch risk summary + duplicate guard + recovery + receipts in one workflow |
| Payment orchestration / SDP | sends disbursements at scale | assurance layer beside SDP: validate, reserve, recover, prove |
| Transaction monitoring | observes outcomes | explicit UNKNOWN state machine that refuses blind reissue |
| Reconciliation tools | matches records after the fact | one-to-one ledger reconciliation tied to reservations/receipts |
| On-chain guardrail vaults (sampled field) | enforcement on-chain | recovery/reconciliation/evidence depth; Praesidium has no vault enforcement |
| x402 recovery tools (sampled field) | narrow agent-payment recovery | batch operator scope beyond x402; adapters here are mapping-only |

Differentiation = pre-execution validation + duplicate protection + execution
controls + UNKNOWN recovery + ledger-backed verification + verifiable receipts,
with no custody. Weaknesses: pilot 0, reviewer 0, testnet only, no consumer
surface. Field sampling basis: COMPETITIVE-ANALYSIS.md (23 Dec 2026, ~95 builds).

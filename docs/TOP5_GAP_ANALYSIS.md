# TOP5 Gap Analysis — Stellar Praesidium (24 Dec 2026, baseline 8707b8b)

<!-- docs-consistency: v1
status: historical
commit: 8707b8b
timestamp: 2026-12-24
reproduction: npm test
result: actual results recorded in body at stated commit/date; gate does not re-run
validation: operator-run
historical-reason: dated report (2026-12-24); kept as evidence, superseded by later reports where applicable
-->

Baseline verified before changes: JS 67/67 (`npm test`), Rust 43/43
(`cargo test`), CI green at HEAD. Pitch: **Secure Every Payment. Recover
Every Failure.** Payment Assurance Infrastructure. GateCheck + SettleBack
= Stellar Praesidium. Honest state: pilot 0, no independent reviewer/audit,
traction 0/0, not production-ready.

## Existing capabilities
- Validate: GateCheck preflight GO/RISKY/WILL FAIL + unsigned repair;
  fail-closed destination/issuer/asset/passphrase validation.
- Execute (unsigned handoff): Duplicate Guard reservation
  (memory/SQLite/PostgreSQL, UNIQUE(sender,idempotency_key), 8/32/100
  client + multi-process races in CI), final gate verifyBeforeSigning
  (sequence freshness, XDR-to-plan binding, one-time in-process signing
  authorization, tamper/substitution/duplicate-signing refused).
- Recover: diagnosis per operation, staged repair verification (plan ≠
  proof), explicit submission states NOT_SUBMITTED..UNKNOWN, fee-bump
  pricing, one-to-one reconciliation, 100-payment simulation.
- Verify: canonical SHA-256 receipt, replay registry, Rust/JS digest
  vector, ledger settlement proof (successful tx + matching op).
- Rust kernel: verdict/guard/gate/diagnosis/recovery/receipt/settlement/
  submission/fee-bump; PG feature; clippy/fmt/rustdoc/CodeQL/audits in CI.
- REST/MCP decision-only, wallet/Soroban/x402/PSP unsigned adapters,
  demo60 page, benchmarks (JS only).

## Missing / gaps (this upgrade)
| # | Gap | Risk | Fix phase |
|---|---|---|---|
| G1 | No unified deterministic assurance verdict with reason codes, evidence timestamp/expiry, remediation, UNVERIFIED state | GO mistaken for guarantee; stale evidence reused | 2 |
| G2 | No Monitor module | Uncertain/expired/duplicate events invisible | 2 |
| G3 | Lifecycle states implicit across modules | Illegal transitions possible at seams | 2 |
| G4 | Receipt is single digest, no hash-chain / standalone verifier CLI / export | Truncation/reorder of history undetectable | 2,6 |
| G5 | No real testnet end-to-end evidence (hashes) | Claims rest on simulation only | 3 |
| G6 | Asset look-alike / suspicious-issuer intelligence absent | Fake USDC-style asset paid | 2,3 |
| G7 | Rust types are mostly String/i64; no parity vectors JS↔Rust for new logic | Cross-language disagreement | 4 |
| G8 | PG proven single-server only; chain fork across writers untested; SQLite chain absent | Audit history fork | 5 + P0-C |
| G9 | Settlement proof not bound to reservation record end-to-end via Horizon fetch (memo/op-index/hash strictness) | Forged/mismatched evidence settles | P0-A |
| G10 | Recovery not restart-resumable persisted machine | Restart → duplicate reissue | P0-B |
| G11 | Dashboard is one-button text; no simulator, no verification portal | Judges cannot self-verify in 60s | 6,9 |
| G12 | Benchmarks JS-only, no Rust comparison / PG / recovery | Unverifiable performance claims | 8 |
| G13 | Soroban decision undocumented | Anchor value unexamined | 3 |
| G14 | Docs stale counts (evidence.html), no DEMO-SCRIPT/SECURITY-TEST-RESULTS | Claim drift | 7,9,10 |

## Differentiation vs GateCheck / SettleBack / generic tooling
GateCheck prevents (preflight), SettleBack recovers (post-failure);
neither alone covers the uncertain middle + duplicate-before-signing +
independent verification. Praesidium = closed loop Validate→Execute(unsigned)
→Monitor→Recover→Verify, one receipt chain, beside SDP/wallets/x402 —
not a replacement. Differentiators to prove: deterministic simulator
(12 scenarios), browser verification portal (no trust in app),
ledger-verified settlement bound to reservation, restart-resumable
recovery, fork-proof hash chain on SQLite+PostgreSQL.

## Priorities
P0-A ledger-verified settlement, P0-B restart-resumable recovery,
P0-C fork-proof hash chain (both backends), testnet 5 scenarios.
Then Monitor, simulator+portal, Rust parity, benchmarks, docs.

## Measurable acceptance
1. Assurance verdict deterministic: same input+evidence → same verdict/
   codes; UNVERIFIED when evidence missing/stale; expiry enforced.
2. Lifecycle: only validated transitions DRAFT..EXPIRED; illegal rejected.
3. Monitor: polling with bounded backoff + checkpoint; alerts for 8 event
   classes; labelled polling, not real-time.
4. Chain: tamper/reorder/truncate/replay detected; standalone CLI exit≠0.
5. Testnet: ≥5 scenarios, real hashes where tx involved, explorer links,
   simulation labelled; no fake hash.
6. Rust/JS parity vectors: identical verdicts/digests on shared corpus.
7. PG 8/32/100 + multi-process exactly-one-winner (CI); chain no-fork
   under concurrent writers both backends.
8. Simulator 12/12 deterministic; portal verifies receipt in browser.
9. Adversarial suite passes; SECURITY-TEST-RESULTS honest residual list.
10. Benchmarks median/p95/p99 both languages, same inputs, no invented gain.
11. Clean clone: npm ci + JS + Rust green; CI green; claims match tests.

## Addendum 25 Dec 2026 — Top5 Domination mission
Gaps closed: operator CSV import + explainable batch risk, signed
webhook delivery, MPP adapters, TOP5_TECHNICAL_REPORT / MARKET_FIT_REPORT
/ SECURITY_MODEL, expanded competitive analysis. Gaps that code cannot
close: pilot 0, independent reviewer 0, video held, BUIDL unsubmitted.

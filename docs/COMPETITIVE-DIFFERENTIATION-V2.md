# Competitive Differentiation V2 — Stellar Praesidium (Full Orbit)

<!-- docs-consistency: v1
status: current
commit: 958609f
timestamp: 2026-12-25T01:55:00Z
reproduction: field sampling in COMPETITIVE-ANALYSIS.md (23 Dec 2026); outcomes via node demo/distributed2-outcomes.mjs
result: category comparison recorded in body; no competitor capability invented
validation: operator-run
-->

Honest comparison against competitor **categories** from the field
sampling already in this repo. No competitor capability is invented:
where the sampling did not assess a named project, this document says
so instead of filling the gap.

## Basis and method

- Field context: `COMPETITIVE-ANALYSIS.md` — sampled 23 Dec 2026,
  ~95 unique builds of 791; ~15–20 at/above our class (names listed
  there: Veil, Stellar Policy Pay, KLYRO, Tella, Navline, …). The
  sampling recorded category-level strengths only; it did **not**
  audit any named competitor's internals, so no per-name capability
  or score is claimed here.
- Praesidium position: `COMPETITIVE-ADVANTAGE.md`, `CLAIMS.md`,
  `SECURITY-GAP-ANALYSIS.md`, `TOP-5-READINESS-REPORT.md`, plus the
  V2 surfaces (Sentinel, Proof Network, Recovery Intelligence,
  Soroban testnet anchor, judge demo, V2 benchmarks).
- Pilot 0, independent reviewer 0, traction 0/0. Every advantage
  below is capability evidence, not market proof. Video is held and
  the BUIDL is not submitted at the time of writing; both are
  judge-visible gaps, listed as such.

## Where competitor categories are stronger

| Category (from field sampling) | Field position | Praesidium V2 position | Evidence in repo | Gap / missing proof |
|---|---|---|---|---|
| On-chain enforcement (Soroban-anchored controls) | Competitors stronger | Partially closed since V1: a Soroban anchor contract is deployed on **testnet** and one evidence hash is anchored (first-write-wins, duplicate rejected, single authorized submitter). It anchors evidence; it does not enforce payment policy on-chain, and the instance is frozen at one anchor (ephemeral deployer discarded). | `docs/SOROBAN-ANCHOR.md`; `contracts/aegis-anchor/` (8 unit tests); judge demo scenario 9 re-reads `get`/`count`/`has`/`submitter` + Horizon live; `docs/TESTNET-DEPLOYMENT.md`; `scripts/verify-testnet-anchor.sh` | Testnet only, not mainnet; no on-chain policy enforcement; single-submitter centralization; not audited; anchor proves commitment, not correctness |
| Mainnet value moved | Competitors stronger | None. Praesidium has moved no mainnet value and holds no custody by design. | `LIMITATIONS.md`; testnet evidence `docs/TESTNET-EVIDENCE-10.json` | No mainnet deployment, no live funds, no production operator |
| Consumer-facing surface | Competitors stronger | Operator/developer surfaces only (CLI, REST reference, dashboard/simulator, SDK/MCP). No consumer product. | `docs/INTERFACES.md`; `TOP-5-READINESS-REPORT.md` (UX 6/10, self-assessed) | No consumer UX, no onboarding funnel, no users to measure |
| ZK privacy features | Competitors stronger | None. Praesidium hashes destinations in certificates and redacts secret-shaped input, but offers no zero-knowledge proofs or privacy protocol. | `src/top5.mjs` certificate; `src/sentinel.mjs` redaction | No ZK; privacy story is minimization/redaction only |
| Live-fund demos | Competitors stronger | Demos are offline simulations with labelled fixture evidence plus read-only testnet verification. Nothing in the judge demo signs, submits, or settles. | `demo/judge-demo.mjs` (9 scenarios, per-scenario labels); `docs/JUDGE-BRIEFING.md`; `demo/elite-demo.mjs` | No live-fund demonstration; a judge who weights "real money moved" will score this below live demos |
| Traction: pilots, users, reviewers | Decisively stronger elsewhere | Zero across all three. This is the single largest competitive deficit and no V2 engineering changes it. | `CLAIMS.md`; `TOP-5-READINESS-REPORT.md` (Applicability 6, Demo 6, Submission 5, self-assessed) | One pilot and one independent reproduction would outweigh further features; neither exists |

## Where Praesidium differentiates (composition claim, not absence claim)

The sampling did not establish that competitors lack these pieces
individually. The claim is narrower: Praesidium composes them into one
closed loop with verifiable evidence, beside SDP/wallets/x402
facilitators rather than replacing them.

| Differentiator | What it is | Evidence a judge can re-run |
|---|---|---|
| Prevent + reserve + recover + verify closed loop | Validate → Execute (unsigned handoff) → Recover → Verify in one system; predecessors GateCheck (prevent) and SettleBack (recover) each cover half | `demo/elite-demo.mjs`; `demo/judge-demo.mjs` scenarios 1–8 |
| Exactly-once before signing | Reservation bound to `(sender, idempotency_key)`, PostgreSQL as arbiter; duplicate/concurrent attempts blocked before any signer sees the payment | CI race proof at 8/32/100 clients; judge demo scenario 3 (single-process labelled; PG race is the multi-client proof) |
| UNKNOWN as a first-class state | Uncertain submission is held (`WAIT_NO_RETRY`), expired UNKNOWN reservations are never reclaimable/reissuable on expiry alone; settlement only from bound ledger operations | Judge demo scenarios 5–6; `src/recovery-intelligence.mjs`; `src/top5.mjs` RecoveryAutopilot |
| Sentinel (V2) | Deterministic anomaly/duplicate/conflict/replay detection with explainable findings and digest-bound verdicts; HOLD/UNKNOWN both block | `src/sentinel.mjs`; judge demo scenarios 1, 3; cost in `docs/BENCHMARKS-V2.md` |
| Proof Network (V2) | Merkle-batched, replay-resistant inclusion proofs over evidence payloads; offline verification against a published root; single-use proof registry | `src/proof-network.mjs`; judge demo scenario 8 (forged proof INVALID, replay REPLAY) |
| Recovery Intelligence (V2) | Failover safety: quorum + fencing token above epoch + complete replica required to promote; unsafe variants HOLD; stale-primary writes rejected | `src/recovery-intelligence.mjs`; recovery-intelligence tests (labelled simulation, one host) |
| Envelope-vs-intent binding | XDR bytes checked against declared intent/policy under a pinned passphrase at the final gate; substitution blocked even with an approval present | `src/top5.mjs` firewall/inspector; `demo/elite-demo.mjs` |
| Verifiability as a feature | Claims mapped to tests, hash-chained evidence, standalone verifiers (JS/Rust/Python/browser), Rust↔JS parity vectors, reviewer package with reproduce commands | `CLAIMS.md`; `docs/INDEPENDENT-VALIDATION.md`; test suites |
| Rust decision kernel | Zero-mandatory-dependency decision logic under a JS transport layer, auditable in isolation | `rust/`; `docs/RUST-JS-CONTRACT.md` |
| No custody, no keys, no execution | Adoptable beside existing signers; blast radius bounded by design — also the reason mainnet-value and live-fund categories score zero | `SECURITY.md`; `THREAT-MODEL.md` |
| Measured overhead, not claimed speed | V2 composition cost quantified before/after on one machine (e.g. validate+Sentinel vs validate alone); after-paths do more work and cost more, stated plainly | `demo/bench-v2.mjs`; `docs/BENCHMARKS-V2.md` |

## Gaps and missing evidence (ranked by judge impact)

1. **Pilot / traction zero.** No operator runs this on real payouts.
   Missing proof: one pilot, even unpaid, with a named operator.
2. **Independent reviewer zero.** All validation is self-produced.
   Missing proof: one external reproduction of the evidence package
   (`docs/INDEPENDENT-VALIDATION.md` is the invitation, not the result).
3. **Video held, BUIDL not submitted.** The 9-scenario judge demo now
   runs in seconds and is script-ready, but at writing time no video
   is published and no BUIDL is in. Missing proof: the submitted
   artifacts themselves.
4. **Trust gaps between distrusting parties** (`SECURITY-GAP-ANALYSIS.md`
   G1/G2): certificate is digest-only, not signed; firewall approvals
   are unauthenticated strings. Competitors with on-chain enforcement
   do not have this exact gap. Missing proof: issuer-signed
   certificates + authenticated, versioned policy/approvals.
5. **Mainnet / live value zero; anchor testnet-only and frozen.**
   Missing proof: mainnet deployment or a retained-operator anchor
   registry — both need decisions and funding that do not exist yet.
6. **Production multi-host proof missing.** PostgreSQL-backed
   registries are shared across hosts using the same PostgreSQL
   database (not proof of production HA), but the chaos evidence
   is one-host/two-CI-VM; async replication can lose acknowledged
   commits (window = lag at kill). Missing proof: real multi-host
   orchestrator/failover run.
7. **Single Horizon view trusted** for sequence/settlement evidence
   (G4). Missing proof: dual-source evidence with disagreement →
   UNKNOWN.
8. **Entry-#3 perception.** Third entry from the same builder after
   GateCheck and SettleBack; judges may discount novelty. The honest
   counter is the closed loop neither predecessor had — stated, not
   proven to persuade.
9. **No consumer surface, no ZK.** Categories the field rewards that
   Praesidium deliberately does not contest; listed so the trade-off is
   explicit, not hidden.

## Claims Praesidium must not make

- Not production-ready; not audited; no pilot, reviewer, or traction.
- Anchor is testnet, one hash, frozen instance — not a mainnet
  registry and not proof the underlying evidence is true.
- Certificate proves decision consistency, not authorship or payment.
- Benchmarks bound local decision cost on a shared VM — not capacity,
  not an SLO, not a speedup over any competitor (none was measured).
- Judge/elite demos prove controls compose under labelled simulation
  — not that a payment settled or that operators will adopt it.

## What would change the ranking

In order: (1) submit BUIDL + publish the demo video; (2) one pilot;
(3) one independent reproduction; (4) signed certificates +
authenticated approvals; (5) multi-host failover evidence. Until
1–3 happen, the honest position remains: **a credible contender with
the most completely verifiable payment-assurance loop in its class,
unproven in the market** — capability-strong, evidence-of-adoption
empty, and not guaranteed a top-5 place.

## Measured outcomes update (25 Dec 2026)

Positioning sharpened from feature list to measured outcomes a judge
can re-run in seconds. Pilot 0, no independent reviewer, not
production-ready — the adoption gaps above are unchanged and remain
the largest deficit; what changed is that three capability claims now
carry outcome numbers with their failure side stated:

| Claim | Measured outcome | Failure side, stated | Re-run |
|---|---|---|---|
| Sentinel blocks attacks without blocking operators | 180 labelled cases: false ALLOW 0, attack HOLD 90/90, unassessable held 40/40, benign ALLOW 50/50 | Payroll burst ALLOWs only via the dispersed-payroll shape exemption; a burst mimicking that shape inside the caps is the declared residual risk. Synthetic corpus, not field precision/recall | `node demo/distributed2-outcomes.mjs` |
| Distributed recovery never double-pays or loses intents | 180-run sweep (5 seeds × 3/5/7 nodes × 20/50 payouts × 6 scenarios): VIOLATION 0, duplicate settlements 0, lost 0/6,300, reconciliation 500/500 | Single-host simulation, logical clock; stale-replica runs HELD_SAFE 30/30 by design (promote nobody). Not multi-host proof | `node demo/distributed2-outcomes.mjs` |
| Proof packages verify in stages, trust never upgraded | 8 stages; unanchored package = internally-consistent-only; forged Ed25519 INVALID, real signature PASS (async) | Digest seal is not a signature; anchor testnet/reference-only; staged cost scales with proofs carried (~494 ms p50 for all-1024-proofs package on shared VM) | `node --test test/distributed2-outcomes-stages.test.mjs`, docs/BENCHMARKS-V2.md |
| Auth surface fails closed | Invalid apiKey throws at construction; malformed/smuggled tokens 401 before body parse | Shared-secret only; no users/scopes/rate limiting | `node --test test/negative-auth.test.mjs` |

The differentiator is not any single number: it is that the dangerous
error (false ALLOW, duplicate settlement, dangerous false reissue,
upgraded trust) is gated at zero in re-runnable benchmarks, while the
friction side (false HOLDs, held scenarios, unanchored packages) is
counted in the same table instead of hidden. Competitor categories
stronger on mainnet value, consumer surface, ZK and traction remain
stronger; Praesidium does not contest those and says so above.

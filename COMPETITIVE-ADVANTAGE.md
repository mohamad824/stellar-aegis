# Competitive Advantage — Stellar Praesidium (25 Dec 2026, base `f63df66`)

> **HISTORICAL — superseded snapshot** (base `f63df66`). Statements below describe that stage only and are not current claims; current signing scope is A/B/C in SECURITY.md and current counts are in TEST-RESULTS.md.

Honest positioning, no invented competitor scores. Field context from
COMPETITIVE-ANALYSIS.md (sampled 23 Dec: ~95 unique builds of 791,
~15–20 at/above our class) and TOP-5-READINESS-REPORT.md. Pilot 0,
independent reviewer 0, traction 0 — any advantage below is
capability, not market proof.

## The wedge

Most payment tooling stops at "submit and check the hash." Praesidium owns
the uncertain middle: the space between deciding to pay and proving
exactly-once settlement. One closed loop — Validate → Execute
(unsigned handoff) → Recover → Verify — beside SDP/wallets/x402
facilitators rather than replacing them.

## Differentiators (each mapped to evidence)

1. **Three signature controls composing in one flow** — Payment
   Firewall (allowlists/limits/velocity/approvals, substitution =
   BLOCK), Recovery Autopilot (UNKNOWN held, never blind-retried,
   approval-gated repair plan), Proof-of-Payment Certificate
   (portable, destination-hashed, independently verifiable).
   Demonstrated end-to-end in `demo/elite-demo.mjs`; measured in
   docs/BENCHMARKS-ELITE.md. Predecessors each cover half: GateCheck
   prevents, SettleBack recovers, neither closes the loop.
2. **Exactly-once before signing, not detection after paying twice** —
   reservation bound to `(sender, idempotency_key)` with PostgreSQL
   as arbiter and CI race proof at 8/32/100 clients.
3. **Envelope-vs-intent binding** — XDR bytes checked against declared
   intent and plan metadata under a pinned passphrase at the final
   gate; metadata alone never authorizes.
4. **UNKNOWN as a first-class state** with staged, evidence-verified
   recovery; settlement proven from bound ledger operations, never a
   bare hash or operator assertion.
5. **Verifiability as a feature** — claims mapped to tests
   (CLAIMS.md), hash-chained evidence, standalone verifiers in
   JS/Rust/Python/browser, 1,200 Rust↔JS parity vectors, reviewer
   package with reproduce commands. A third party can check Praesidium
   without trusting Praesidium.
6. **Rust decision kernel** with zero mandatory dependencies under a
   JS transport layer — decision logic auditable in isolation.
7. **No custody, no keys, no execution** — adoptable beside existing
   signers; the blast radius of adopting Praesidium is bounded by design.

## Where competitors are stronger (from field sampling)

On-chain enforcement (Soroban-anchored controls), mainnet value
moved, consumer-facing surfaces, ZK privacy features, live-fund
demos, and — decisively — traction: pilots, users, reviewers. Praesidium
has none of those yet. Its certificate is unsigned, its approvals
unauthenticated, its multi-host story simulated
(SECURITY-GAP-ANALYSIS.md).

## Moat assessment (plainly)

There is no moat yet. The loop is copyable by a competent team; what
is harder to copy quickly is the accumulated adversarial test corpus,
parity discipline, and evidence plumbing — months of edge cases, not
a network effect. The durable advantage, if any, will come from
being the layer operators already integrated when an incident hits,
which requires the pilot that does not exist today.

## What would convert capability into advantage

1. One real pilot (even unpaid) running the loop on live payouts.
2. One independent reviewer reproducing the evidence package.
3. Signed certificates + authenticated approvals, closing the trust
   gaps competitors with on-chain enforcement do not have.
4. A 60-second judge/operator demo on the real surfaces (video held
   at `f63df66`).

Until 1–2 happen, the honest claim is: **the most completely
verifiable payment-assurance loop in its class, unproven in the
market.** That is a contender's position, not a winner's.

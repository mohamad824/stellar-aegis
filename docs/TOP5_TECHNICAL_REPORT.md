# Stellar Praesidium — Top 5 Technical Report (25 Dec 2026)

<!-- docs-consistency: v1
status: current
commit: 22952bd
timestamp: 2026-12-25T08:00:16Z
reproduction: npm ci && ./verify.sh && npm test
result: JS 362 pass / 0 fail / 18 skipped operator-run at product commit after 22952bd; pilot 0, no independent reviewer
validation: operator-run
-->

**The payment assurance and recovery infrastructure for Stellar.**
Secure Every Payment. Recover Every Failure.
Workflow: VALIDATE → AUTHORIZE → EXECUTE (unsigned handoff) → RECONCILE →
RECOVER → VERIFY. No custody, no keys, Praesidium never signs or submits.

## Before / after this mission
Before (22952bd): closed loop, Rust kernel, RIVF verifier, live testnet
demo, operator-100 evidence — but no operator CSV import, no signed
webhook delivery, no MPP adapter, competitive analysis was 8 lines, and
the five differentiators were not stated in one judge-readable report.
After: `src/operator.mjs` (RFC4180 CSV, explainable SAFE/WARNING/
BLOCKED/UNVERIFIED batch risk, HMAC webhooks with replay window and
bounded retry, 100-row sample), MPP challenge/receipt adapters, this
report set. JS 357 → 362 pass, 0 fail, 18 skipped (PostgreSQL in CI).

## Five differentiators (shipped, evidence-linked)
1. **Adaptive payment risk** — deterministic rules (trustline, issuer,
   balance/reserve, memo, stale ledger, anomaly/Sentinel), explainable
   rule id + evidence + ledger + timestamp + confidence limit. No LLM
   authority. GO/SAFE is not a guarantee.
2. **Exactly-once effect, honestly bounded** — idempotency keys, atomic
   reservations (PostgreSQL), fencing, crash recovery. Claim is
   at-most-once submission under documented assumptions plus ledger
   reconciliation for uncertain outcomes — never literal exactly-once
   network execution.
3. **Settlement recovery** — UNKNOWN is investigated by hash, never
   blindly reissued; reissue allowlist; durable recovery state.
4. **Cryptographic proof network** — canonical receipts, SHA-256 hash
   chain, Merkle batches, Soroban testnet anchor, offline Python
   verifier (RIVF) that does not trust this backend. A digest/signature
   proves integrity relative to a pinned key, not claim truth.
5. **Sentinel** — deterministic monitoring, HOLD/UNKNOWN, never silently
   modifies or authorizes a payment.

## Evidence a judge can reproduce
`./verify.sh` (Python stdlib only), `npm run judge:path` (4/4),
`npm run operator:100` (100 testnet payments, exactly-once settled,
docs/OPERATOR-100-TESTNET-20261225.md), live demo live.html, judge.html.
Adversarial: RIVF 10 suites/79 checks + blind 80/80 seed-generated;
parity Rust–JS 10,000 vectors, differential 100,000 zero mismatch;
physical multi-host two GitHub VMs 13/13→16/16 (anti-affinity not
guaranteed; not production HA).

## Remaining weaknesses (not hidden)
Pilot 0, independent reviewer 0, traction 0, testnet only, signing
authorization in-process (operator outside Praesidium uncontrolled),
video held and BUIDL not submitted at report time — without submission
competition odds are 0%. Estimated Top 5 if video released and BUIDL
submitted before 30 Dec 2026 03:00 WIB: **10–20%** (field 791 builds,
~15–20 at/above class, shared pilot-zero weakness; not a promise).

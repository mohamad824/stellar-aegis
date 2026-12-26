# Stellar Praesidium — Top 5 Technical Report (25 Dec 2026)

<!-- docs-consistency: v1
status: current
commit: 58ab20b
timestamp: 2026-12-25T20:40:00Z
reproduction: npm ci && ./verify.sh && npm test
result: synchronized to anchor 58ab20b; JS 611 pass / 0 fail / 31 skipped, Rust 62 pass / 0 fail operator-run; pilot 0, no independent reviewer; video held, BUIDL not submitted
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
After (through anchor `646d028`; counts below re-synced to current anchor `58ab20b`): `src/operator.mjs` (RFC4180 CSV,
explainable SAFE/WARNING/BLOCKED/UNVERIFIED batch risk, HMAC webhooks
with replay window and bounded retry, 100-row sample), operator CSV
journey CLI, durable signing authorization registry, pilot feedback +
operator-reported integration-time kit (pilot 0, no data yet), and an
MPP/x402 audit classifying both adapters mapping-only (fixture E2E
simulation-only; no wire protocol, facilitator client, or peer
interop), this report set. JS suite: 611 pass / 0 fail / 31 skipped
(PostgreSQL in CI); Rust 62 pass / 0 fail.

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
Adversarial: RIVF 11 suites/88 checks + blind 80/80 seed-generated;
parity Rust–JS 10,000 vectors, differential 100,000 zero mismatch;
PostgreSQL races 8/32/100/200 clients in CI; physical multi-host two
GitHub VMs 13/13→16/16 (anti-affinity not guaranteed; not production HA).

## Canonical claims at anchor 58ab20b (same wording as the sync set)
Operator key rotation/revocation registry shipped: append-only
hash-chained, pinned registry admin key, proof of possession;
operator-run ceremony drill with ephemeral keys run 25 Dec 2026
(19/19, testnet-anchored), not a production ceremony. Duplicate-signing
burn shared cross-process on one host/shared filesystem via the locked
file registry when supplied, not multi-host; the PostgreSQL burn
registry is shared across hosts using the same PostgreSQL database
(form C), not proof of production HA. Unsigned authorization is
in-process only; a file-backed signed authorization registered in the durable
signing authorization registry (pinned authorizer key, nonce + expiry)
may be consumed exactly once cross-process on one host/shared
filesystem, not multi-host; a serialized token alone never authorizes
signing. Dual-Horizon: two distinct-origin sources must agree exactly,

disagreement is UNKNOWN/UNVERIFIED, no single-source fallback,
corroborates the indexer view not consensus, mock sources in tests,
live dual-source run recorded operator-run. Physical two-VM chaos run
51739053477 PASS 16/16; chassis/AZ anti-affinity not guaranteed; not a
production multi-server deployment. Pilot 0, independent reviewer 0,
no security audit, not production-ready.

**Signing authorization forms (A/B/C, verified against
`src/signing-gate.mjs` + `src/shared-registry.mjs` +
`src/stores/postgres-registries.mjs`):** A. In-memory unsigned
authorization — object identity, in-process only, never serialized.
B. File-backed durable authorization — signed (pinned authorizer
key, nonce + expiry), registered in the durable signing
authorization registry, consumed exactly once cross-process on one
host/shared filesystem, not multi-host. C. PostgreSQL-backed signed
authorization — the same signed record in PostgreSQL
(`PostgresSecurityRegistries.signingAuthorizations`,
`consumeSigningAuthorizationAsync`), consumed exactly once across
hosts sharing one PostgreSQL database; expiry, revocation and
replay are refused, a database outage fails closed with no
in-memory fallback, and one PostgreSQL server (or an operator-run
HA pair) is the arbiter — not production HA proof. A serialized
token alone never authorizes signing in any form. The
duplicate-signing burn follows the same split: file burn registry
on one host/shared filesystem (not multi-host), PostgreSQL burn
registry shared
across hosts sharing one PostgreSQL database.

## Remaining weaknesses (not hidden)
Pilot 0, independent reviewer 0, traction 0, testnet only, signing
authorization forms A/B/C above (operator outside Praesidium uncontrolled),
video held and BUIDL not submitted at report time — without submission
competition odds are 0%. Estimated Top 5 if video released and BUIDL
submitted before 30 Dec 2026 03:00 WIB: **10–20%** (field 791 builds,
~15–20 at/above class, shared pilot-zero weakness; not a promise).

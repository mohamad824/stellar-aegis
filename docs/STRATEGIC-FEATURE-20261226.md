# Strategic Feature Addition & Scope Reduction (26 Dec 2026)

<!-- docs-consistency: v1
status: historical
historical-reason: dated report (26 Dec 2026); counts/anchor are that stage, superseded by PG-FAILURE-IDENTITY-STRICT-20261226.md (JS 530, anchor 1f65954)
commit: 0233a8f
timestamp: 2026-12-26T07:07:00+07:00
reproduction: npm ci && node --test test/payment-intent.test.mjs && node scripts/verify-receipt-standalone.mjs examples/receipt-bundle-valid.json
result: payment intent binding + settlement states + standalone verifier; JS 529 pass / 0 fail / 20 skipped; pilot 0, independent reviewer 0
validation: operator-run
-->

## Positioning vs agent wallet

Agent wallets decide how much an agent can spend. Praesidium ensures
every payment is authorized, safely executed, recoverable, and
independently verifiable. Agent wallet = wallet access, budgets,
approved merchants. Praesidium = authorization assurance, execution
protection, UNKNOWN recovery, verifiable settlement evidence. It
complements Stellar infrastructure, wallets, Soroban, and facilitators;
it replaces none of them.

Workflow: **AUTHORIZE → PROTECT → RECOVER → VERIFY**
(VALIDATE is the check inside AUTHORIZE; existing surfaces keep their
labels, mapped in docs/CORE-WORKFLOW.md).

## Addition 1 — Payment Intent Binding (`src/payment-intent.mjs`)

Unique immutable intent ID, Ed25519-signed, bound to sender,
destination, asset+issuer, exact amount, network, expiry, idempotency
key. Explicit rejection reasons: AMOUNT/DESTINATION/ASSET/SENDER
substitution, NETWORK_MISMATCH, INTENT_EXPIRED, SIGNING_KEY_REVOKED,
signature invalid, INTENT_REPLAYED. Atomic single-use consumption:
32 concurrent consumes, exactly one winner. 9 security scenarios in
`test/payment-intent.test.mjs`.

## Addition 2 — Settlement verification states

`verifySettlementForIntent` over authoritative Horizon evidence
(existing ledger-settlement engine): **VERIFIED** only when hash,
ledger, success, sender, destination, asset, exact amount match the
intent; **FAILED** when evidence proves mismatch/failure;
**INCONCLUSIVE** when evidence unavailable/incomplete — never upgraded
to VERIFIED. Testnet default; mainnet (`public`) via explicit network
config in the intent. Real testnet evidence: x402 settle ledger
6443840, SDP ledger 6434451 (prior reports).

## Addition 3 — Standalone receipt verifier

`scripts/verify-receipt-standalone.mjs` — node:crypto only, zero
imports from `src/` (non-circular). Verifies pinned signer, revocation,
intent signature, expiry, hash-chain order/completeness, record-to-
intent binding, settlement evidence presence. Results PASS / FAIL /
INCONCLUSIVE (exit 0/1/2), machine-readable JSON. Examples:
`examples/receipt-bundle-valid.json` (PASS),
`examples/receipt-bundle-tampered.json` (FAIL). Trust assumption: the
pinned public key must arrive out-of-band; a bundle cannot vouch for
its own signer. Settlement PASS means evidence is present and bound;
re-fetch the tx hash on Horizon for authoritative confirmation.

## Scope classification

Core: authorization, intent binding, duplicate prevention,
idempotency, UNKNOWN recovery, settlement verification, signed
receipts, independent verification. Supporting: Rust kernel, JS
interface, PostgreSQL, concurrency, crypto. Optional integrations:
x402 (live testnet proven), MPP (mapping-only), SDP adapter. Deferred:
cross-chain, redundant policy surfaces, analytics. Nothing deleted —
dependency analysis showed each module carries a tested invariant;
complexity reduced at the product surface, not by removing security.

## Acceptance

- [x] Intent cryptographically bound; substitution/replay rejected
- [x] Settlement verified from authoritative evidence; INCONCLUSIVE ≠ VERIFIED
- [x] Standalone verifier independent; tampered receipts rejected
- [x] UNKNOWN recovery safe (existing, regression-tested)
- [x] Rust–JS parity intact (existing gates)
- [x] Docs consistent at JS 507; judge demo reproducible

Limitations: pilot 0, reviewer 0, production 0, WTP unmeasured.

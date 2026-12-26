# Final Gap Closure — 26 Dec 2026

<!-- docs-consistency: v1
status: historical
historical-reason: dated report (26 Dec 2026); counts/anchor are that stage, superseded by PG-FAILURE-IDENTITY-STRICT-20261226.md (JS 530, anchor 1f65954)
commit: 0233a8f
timestamp: 2026-12-26T07:20:00+07:00
reproduction: npm ci && node --test test/final-gap-closure.test.mjs && ./verify.sh
result: authenticated ecosystem approvals + signed receipts + exact stroops + Python verifier; JS 529 pass / 0 fail / 20 skipped; pilot 0, independent reviewer 0
validation: operator-run
-->

Primary message: Praesidium protects Stellar marketplace payouts against
duplicate execution, uncertain outcomes, and unverifiable settlement.
It complements Stellar and SDP. Workflow: VALIDATE → PROTECT → RECOVER → VERIFY.
Pilot count 0. Independent reviewer count 0. No external security audit.
Not production-ready. Testnet evidence is operator-run; mainnet evidence
is read-only pain data only.

## Current-HEAD gap audit (HEAD 7cdd838 before this change)

| Finding | Status | Code evidence | Reproduction | Required fix |
|---|---|---|---|---|
| REST exposure/auth/rate limit | FIXED | src/rest.mjs assertRestExposure, timingSafeEqual, per-IP+tenant limits; bin defaults 127.0.0.1 | existing REST tests | none |
| Signed policy/approval (firewall) | FIXED | src/operator-auth.mjs, src/top5.mjs evaluateFirewall | p0-authenticated tests | none |
| Ecosystem policy approvals caller-asserted | OPEN → FIXED | src/ecosystem.mjs evaluatePolicy counted plain {approver} | new test: requireAuthenticatedApprovals + legacy approval was ALLOW | authenticated Ed25519 approvals + signed policy, fail-closed, assurance labelled |
| Receipt digest-only authorship | PARTIALLY FIXED → FIXED | certificates signed; evidence-receipt digest only | resealed tampered receipt verified integrity | signReceipt/verifySignedReceipt pinned issuer, validity, revocation; unsigned = FAIL |
| Signing authorization replay/expiry/revocation | FIXED | src/signing-gate.mjs, shared-registry, durable registry tests | existing suites | multi-host production remains NEEDS EXTERNAL VALIDATION |
| Float amount identity/limits | OPEN → FIXED | src/top5.mjs Number amount compare/limit; src/batch.mjs Number key | 1-stroop boundary tests | exact BigInt stroop arithmetic |
| Settlement verification scope | FIXED | ledger-settlement + settlement-evidence: sender/destination/asset/amount/memo/hash/op index/network/success; payment ops only proven | existing suites | path-payment not claimed |
| Python verifier signed receipt/Merkle/intent | OPEN → FIXED | independent-validation formats.py lacked these | new adversarial suite 9/9 | verify_signed_receipt PASS/FAIL/INCONCLUSIVE, verify_merkle_proof, verify_intent_binding + CLI |
| Pilot/reviewer/WTP/production | NEEDS EXTERNAL VALIDATION | outreach sent, no replies | docs/PILOT-RECRUITMENT.md | real operator/reviewer; not fabricable |

## Scope reduction
Core: GateCheck, duplicate protection, final authorization, UNKNOWN
recovery, ledger reconciliation, verifiable receipts. Supporting: Sentinel
(risk monitoring), Recovery Intelligence, Proof Network (evidence
aggregation). Optional adapters: x402 (live testnet settle proven),
MPP (mapping-only), Soroban anchor (optional evidence anchoring).
No module deleted: each carries tested invariants (dependency analysis
in docs/FEATURE-INVENTORY.md).

## Verification
- JS 529 pass / 0 fail / 20 skipped (`npm test`, operator-run)
- New: test/final-gap-closure.test.mjs 5/5
- Python adversarial signed-receipt-merkle-intent 9/9; full verify.sh below in CI
- Skipped tests remain skipped (PostgreSQL suites run in CI), never counted pass.

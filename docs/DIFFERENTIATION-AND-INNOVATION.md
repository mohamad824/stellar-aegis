# Differentiation and Innovation

Praesidium is a payment assurance layer around existing Stellar
infrastructure. It replaces none of: Stellar SDK (build/sign/submit),
Horizon/RPC (ledger reads), SDP (disbursement operations; SDP has
payment status, FAILED retry, stellar_transaction_id — verified in
official docs, see FINAL-MARKET-FIT.md), wallets/signers (custody),
x402/MPP facilitators (HTTP payment flows).

Three defensible advantages, each with a reproducible test:
1. Cross-system idempotency + signing authorization: one reservation
   winner, duplicate refused before signing, one-time authorization
   burn. Test: `npm run demo:core` duplicate scenario; judge E2E
   stage 2 (recorded refusal).
2. Safe UNKNOWN resolution: UNKNOWN preserved, investigated by hash,
   zero blind reissues, fail-closed. Test: demo:core UNKNOWN scenario;
   judge E2E stage 3 tx 19afc7f4... ledger 6431138.
3. Independently verifiable evidence: receipt/bundle verifier with
   VERIFIED/INVALID/INCOMPLETE/EXPIRED/UNVERIFIED/UNANCHORED; without
   an externally anchored head the verdict is UNANCHORED, never
   VERIFIED. Test: `node --test test/verifier.test.mjs`.

Baseline without Praesidium: operator retries on timeout and risks
paying twice, or strands the seller; audit evidence is internal logs.
Limitations: pilot 0, reviewer 0, willingness-to-pay unmeasured, no
production multi-host guarantee, no custody/signing by design.

<!-- docs-consistency: v1
status: current
commit: 868bf7c
timestamp: 2026-12-25T12:50:00Z
reproduction: npm ci && ./verify.sh && npm run demo:core && npm run verify:e2e
result: synchronized to anchor a07e01d; JS 513 pass / 0 fail / 18 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

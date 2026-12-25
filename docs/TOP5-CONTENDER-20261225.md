<!-- docs-consistency: v1
status: historical
commit: 4054d63
timestamp: 2026-12-25T11:59:54Z
reproduction: npm ci && npm run validate:top5 && npm run demo:core && npm run judge:path
result: 12-scenario validation 12/12 PASS operator-run; JS 422 pass / 0 fail / 18 skipped; pilot 0, independent reviewer 0
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

# Stellar Praesidium — Top 5 Contender Assessment (25 Dec 2026)

One story: **Stellar Praesidium protects marketplace payouts against
duplicate payments, uncertain settlement outcomes, and unsafe recovery.**
Workflow: **VALIDATE → PROTECT → RECOVER → VERIFY**. It complements the
Stellar SDK, Horizon/RPC, SDP, wallets and signers; it replaces none,
holds no keys, never signs, never submits.

## Prioritized audit (before this change, HEAD 6cefe01)

1. **P1 — No single reproducible validation program** covering the 12
   competition scenarios with machine-readable, honestly labelled
   results. Evidence existed but was scattered across pilot/operator/
   chaos reports. **Fixed:** `npm run validate:top5`
   (`scripts/top5-validation.mjs`) executes all 12 and emits JSON;
   recorded run `docs/TOP5-VALIDATION-20261225.json`, **12/12 PASS**.
2. **P2 — Stale SDP claim in source comments.** `src/ecosystem.mjs`
   still said the SDP adapter was "NOT tested against an actual SDP
   environment", contradicting the operator-run SDP 7.2.0 deployment
   test (testnet SUCCESS, ledger 6434451, Horizon-verified 1/1).
   **Fixed** in the same commit; limits restated (local operator-run,
   not a third-party tenant, not production).
3. **P2 — No single external-review entry point.** Threat model,
   security model, attack scenarios, reproduction, limitations and
   reviewer template existed in separate files. **Fixed:**
   `docs/EXTERNAL-REVIEW-PACKAGE.md` indexes them with exact commands.
4. **Not code-fixable:** pilot operator 0 (outreach to Flyn and Payd
   sent 25 Dec 2026, no reply claimed), independent reviewer 0,
   production use 0, willingness-to-pay not measured. These cap the
   Market score; no document in this repo claims otherwise.

## The 12 scenarios (actual execution, labelled)

| # | Scenario | Kind | Result |
|---|----------|------|--------|
| 1 | Real testnet transaction refetched from Horizon (SDP payment, ledger 6434451) | real-testnet-evidence | PASS |
| 2 | Failed payment | simulation | PASS (FAILED_ON_LEDGER) |
| 3 | Duplicate attempt refused | integration | PASS |
| 4 | UNKNOWN outcome, no blind retry | simulation | PASS |
| 5 | Delayed ledger visibility | simulation | PASS |
| 6 | Conflicting evidence (amount mismatch) | simulation | PASS |
| 7 | Tampered receipt INVALID; no-ledger UNVERIFIED | integration | PASS |
| 8 | Restart recovery (file-backed guard) | integration | PASS |
| 9 | Concurrent requests, exactly 1 of 32 wins | integration | PASS |
| 10 | Database interruption fails closed | integration | PASS |
| 11 | Unauthorized execution denied by policy | integration | PASS |
| 12 | Expired authorization and replay refused | integration | PASS |

Simulated results are never labelled real. Operator-run throughout;
not independent validation.

## Three defensible advantages

1. **Cross-system payment identity + duplicate protection** that sits
   above SDP/wallets/facilitators: the same business instruction
   retried through another system is refused before signing
   (PostgreSQL/file/memory guards, single-winner under concurrency,
   restart-durable).
2. **UNKNOWN recovery without blind resubmission**, decided from
   ledger evidence (dual-Horizon agreement or UNKNOWN), with an
   explicit safe/not-safe recommendation instead of a retry button.
3. **Independently verifiable settlement evidence**: receipts bound to
   payment identity + tx hash + ledger, offline Python verifier that
   shares no application code, tamper rejected, and a digest alone
   never counts as proof of payment.

Competitors were not re-audited for this report; no competitor
weakness is claimed here. Earlier field sampling stands in
`docs/UPDATED-COMPETITIVE-ANALYSIS.md`.

## Judge demo (6 steps)

`npm run demo:core` (SIMULATED, labelled): valid payout SAFE TO
PROCEED → duplicate BLOCKED → UNKNOWN, RECOVERY NOT SAFE → settlement
VERIFIED with receipt → tampered evidence BLOCKED. Real testnet:
`npm run operator:100` (100/100 settled exactly once, operator-run)
and the live page https://mohamad824.github.io/stellar-praesidium/live.html

## Readiness, honestly

JS 422 pass / 0 fail / 18 skipped; Rust kernel retained for
deterministic decisions; SDP deployment-tested operator-run locally.
Top 5 estimate unchanged: **10–20%** if the held video is released
and the BUIDL submitted before 30 Dec 2026 03:00 WIB; **0%** without
submission. The binding constraints are a real pilot operator and an
independent reviewer, not more code.

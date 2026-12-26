# P0 count consistency + P1 multi-host / SDP / x402 — 26 Dec 2026

<!-- docs-consistency: v1
status: historical
commit: a07e01d
timestamp: 2026-12-26
reproduction: npm test && npm run docs:check
result: canonical JS 513 pass / 0 fail / 18 skipped re-run 26 Dec 2026; living docs synced, dated snapshots relabelled historical, gate rejects current-doc count drift; pilot 0, independent reviewer 0
validation: operator-run
historical-reason: dated 26 Dec 2026 snapshot; body anchor/count pairing (JS 513 at a07e01d, "synced to 489") was drift found by the 26 Dec evidence-sync audit, and its x402 mapping-only section is superseded by docs/X402-LIVE-TESTNET-20261226.md; current anchor/count live in README.md and TEST-RESULTS.md
-->

Operator-run; pilot 0, independent reviewer 0, not production-ready.

## P0 — one canonical count

`npm test` re-run 26 Dec 2026 at anchor `a07e01d`: **JS suite:
513 pass / 0 fail / 18 skipped** (512 tests); Rust 62 pass / 0 fail.
README and TEST-RESULTS.md now carry that canonical banner at the
top. The audit found the drift was wider than the two files named:
27 living documents outside the sync set still stated JS 400–448 in
their headers (BUIDL draft, demo script, operator guide, positioning,
quickstart, external-review package, SDP integration report, …) and
16 dated snapshot reports were labelled `status: current` with their
stage counts (308–473). Living documents are synced to 489; dated
snapshots are relabelled `status: historical` with a dated reason —
their stage counts stay, explicitly not the current result.
TEST-RESULTS.md sections previously labelled "(current)" or
unlabelled are now "Historical: … (superseded; counts below are that
stage's)".

Gate: `checkCurrentDocCounts` in `scripts/docs-consistency.mjs` —
every `status: current` report (not only SYNC_DOCS) must state the
canonical count in its header result and first body JS headline, or
CI fails. Regression assertions in `test/docs-consistency.test.mjs`
(current 413 vs canonical 489 rejected; historical 308 allowed).
The extended gate immediately caught two more dated reports
(P0/P1 20261225) before they were relabelled.

## P1 — multi-host evidence, refreshed 26 Dec 2026

Fresh workflow dispatches on current HEAD, both success:

- Physical Multihost Chaos (Two Runners)
  https://github.com/mohamad824/stellar-praesidium/actions/runs/51863694029
  — verdict **16/16 PASS**: two separate GitHub-hosted runner VMs,
  PostgreSQL 16, 3 bidirectional partition cycles, SIGKILL primary,
  promote, fencing epoch 1→2 with stale writer refused,
  duplicate=0, lost synchronous-acknowledged writes=0 (10 acked).
- Multihost Chaos
  https://github.com/mohamad824/stellar-praesidium/actions/runs/51863700635
  — **38/38 PASS** (one-host label): failback, second SIGKILL
  promote, lost acknowledged=0/11, duplicate=0/11, one row per
  idempotency key.

Honest bound unchanged: GitHub does not guarantee chassis/AZ
anti-affinity; this is not production multi-host proof (no
production deployment, no third-party operator, synchronous-commit
configuration remains the operator's).

## P1 — SDP surface consistency

Stale "not tested against an actual SDP deployment" claims in
ARCHITECTURE.md, THREAT-MODEL.md, COMPARATIVE-VALIDATION,
IDEMPOTENCY-DESIGN, RECEIPT-VERIFICATION and
RECONCILIATION-DESIGN are corrected to the proven bound: tested
against an operator-run local SDP 7.2.0 deployment, testnet payment
SUCCESS ledger 6434451, Praesidium smoke ledger-verified 1/1; not a
third-party tenant, not production.

## P1 — x402 facilitator: found, E2E not yet run

A real Stellar testnet facilitator exists: OpenZeppelin Channels
(`https://channels.openzeppelin.com/x402/testnet`, /verify /settle
/supported, testnet API key self-serve, per Stellar developer
docs). Generating that testnet key was attempted 26 Dec 2026 but
the approval for that action was not answered in time, so it was
**not performed** and was not retried. Until Zul approves retrying
key generation and an E2E settle is actually executed and verified
on Horizon, x402 stays honestly **mapping-only** — no facilitator
interop claimed.

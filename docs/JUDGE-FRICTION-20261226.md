# Judge friction fixes — 26 Dec 2026

<!-- docs-consistency: v1
status: current
commit: d95f266
timestamp: 2026-12-26T11:45:00Z
reproduction: npm run demo:60 && npm test && node scripts/docs-consistency.mjs
result: JS 613 pass / 0 fail / 31 skipped operator-run; pilot 0, no independent reviewer
validation: operator-run
-->

Three frictions a judge could hit, and what now happens instead.
Operator-run; pilot 0, reviewer 0, audit 0, WTP not measured.

## 1. PostgreSQL suites needed a manual install
`npm run test:postgres:docker` — brings up `docker-compose.yml`
(postgres:17 pinned by the same manifest digest CI uses, loopback
only, healthcheck), runs the JS PostgreSQL suite with
`AEGIS_PG_REQUIRE=1` (missing database fails, never skips), tears
down. On a machine without Docker it prints the plan and exits 2
NOT RUN — verified on this VM, which has no Docker; the suites
themselves run in CI on the identical digest.

## 2. Horizon down meant a bare UNVERIFIED
`fetchLedgerEvidenceWithFallback` (src/horizon-fallback.mjs) and the
dashboard investigation now try the second operator source
(Tatum testnet) when SDF Horizon is unavailable, 404s, or returns
mismatched/partial evidence; the answering source is labelled and
single-source status is explicit (dual-source corroboration remains
`fetchDualLedgerEvidence`). If every source is down, previously
fetched evidence is returned only as `UNVERIFIED_STALE_CACHE` with
its age — `ok:false`, never a fresh verification, never a resend
authorization. Verified live 26 Dec 2026 against the x402 settle
hash: primary sdf-testnet evidence ledger 6443840 successful, then
all-sources-down returned the stale-cache label.

## 3. x402/SDP setup was unguided
`npm run setup:guided` probes Node, dependencies, Horizon testnet,
and the x402 facilitator, then prints the exact next command per
path. `--x402` runs the real testnet settle; `--sdp` runs the SDP
smoke only with the operator's own `SDP_BASE_URL`, otherwise NOT
RUN exit 2. Verified live: all x402 prerequisites READY, SDP
honestly MISSING/NOT RUN without a tenant.

Market Fit is unchanged by this work: still no external operator,
pilot 0, WTP not measured.

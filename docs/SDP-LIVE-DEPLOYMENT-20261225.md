# SDP Live Deployment Test — 25 Dec 2026

<!-- docs-consistency: v1
status: historical
commit: 646d028
timestamp: 2026-12-25T10:55:00Z
reproduction: SDP_BASE_URL=<your-sdp> SDP_API_TOKEN=<redacted> node scripts/sdp-live-smoke.mjs
result: real SDP 7.2.0 testnet deployment operator-run; 1 payment SUCCESS ledger 6434451; Praesidium smoke mapped 1/1, ledgerVerified 1/1; JS 421 pass / 0 fail / 18 skipped; pilot 0, no independent reviewer
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Status upgrade: the SDP adapter is no longer only schema-verified.
It was tested against an **actual Stellar Disbursement Platform
deployment** (operator-run, local, testnet) on 25 Dec 2026.
Machine-readable evidence:
[sdp-live-evidence-20261225.json](sdp-live-evidence-20261225.json).

## How the deployment was run (no Docker daemon)

The VM has no Docker/Podman/Go and ~0.5 GB free RAM, below SDP's
documented Docker + 4 GB+ full-stack requirement. Feasible path
found and used, without faking anything:

1. Official image `stellar/stellar-disbursement-platform-backend:latest`
   (index digest `sha256:6e44f8bb…`, SDP **7.2.0**) layers were
   extracted through the Docker Registry HTTP API; the image's
   static Go binary runs directly on the host.
2. Embedded PostgreSQL 16.4 binaries (zonky) in `/tmp`, small
   buffers (32 MB shared_buffers, 20 connections).
3. `db admin migrate up` (8 migrations), `db tss migrate up`
   (10 migrations), `tenants ensure-default` — tenant `default`
   provisioned, distribution account
   `GBZILATDK5HBD2PLPPBCUTCT4GUL7HWYFQQNBFYQ742TANYJB63I7TEF`
   funded with 5 XLM + trustlines on testnet by SDP itself.
4. SDP core `serve` (single-tenant mode) + `channel-accounts
   ensure 1` (sponsored channel account created on-chain) + TSS.
   `GET /health` → 200, `status: pass`, version 7.2.0, database pass.
5. Real flow over the SDP API: login as tenant owner → create
   disbursement (XLM, `EMAIL_AND_WALLET_ADDRESS`) → upload
   instructions CSV (1 receiver, 1 XLM) → start disbursement →
   payment `READY → PENDING → SUCCESS`, disbursement `COMPLETED`.
6. Ledger proof: tx
   `b39c8a7417170bceb92d8ca52a28583f35fba8d62af8f8d8af2bc249fece05c5`,
   Horizon testnet `successful: true`, ledger **6434451**.
7. Praesidium smoke against the live tenant:
   `paymentsListed 1, mapped 1, unknownStatus 0, successPayments 1,
   ledgerVerified 1, outcomes {SETTLED_CLAIMED_BY_SDP: 1},
   directIntegrationClaim: true` (exit 0). The smoke now verifies
   every SDP SUCCESS hash against Horizon and fails closed when
   Horizon cannot confirm it (`test/sdp-live-smoke.test.mjs`).

Ephemeral testnet keys were generated for this run, kept only in
`/tmp` mode-600 files, and discarded; none are recorded in the repo.

## Honest limits

Operator-run local deployment — **not** a third-party SDP tenant,
not production, not mainnet. One 1 XLM payment; SDP UI/dashboard
not run; multi-tenant subdomains, MFA, reCAPTCHA, SEP-24 receiver
registration, and Circle paths not exercised. Pilot operator
remains 0 and independent reviewer 0. What is proven: the adapter
maps real SDP Payment JSON from a running SDP 7.2.0, classifies its
outcome without blind retry, and the settlement claim verifies
against authoritative Horizon ledger evidence.

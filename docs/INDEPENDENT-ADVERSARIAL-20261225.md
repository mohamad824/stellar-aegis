# Independent adversarial testing — 25 Dec 2026

<!-- docs-consistency: v1
status: historical
commit: 9a3a38797d05ec468dbb0595b6ba1830c21d7f4d
timestamp: 2026-12-25
reproduction: npm ci && npm test
result: adversarial findings recorded in body; operator-run, not external audit
validation: operator-run
historical-reason: dated report (2026-12-25); kept as evidence, superseded by later reports where applicable
-->

Reviewer-run from a clean clone, without trusting documentation or CI.
Baseline recorded before any source change. This is an operator-run
adversarial review by a separate agent, **not** an external audit:
no independent reviewer, customer pilot 0, not production-ready.

- Commit reviewed: `9a3a38797d05ec468dbb0595b6ba1830c21d7f4d`
- Environment: Node 24.22.1, cargo 1.100.1, embedded PostgreSQL
  (max_connections=300, matching CI), Stellar testnet RPC/Horizon live.

## Reproduced results (baseline, before fixes)

| Suite | Command | Result |
|---|---|---|
| JS | `npm ci && npm test` | 250 pass / 0 fail / 16 skipped (PG) |
| Rust kernel | `cargo test --manifest-path rust/Cargo.toml` | 58 pass / 0 fail |
| Parity JS | `node --test test/parity-vectors.test.mjs` | 11/11, marker `PARITY VECTORS EXECUTED: 5000 cases` (8 categories × 625, counted from the JSON) |
| Parity Rust | in `cargo test` (parity_vectors 9/9) | 5,000 shared vectors pass |
| Soroban contract | `cargo test` in `contracts/aegis-anchor` | 8/8 |
| JS PostgreSQL | `AEGIS_PG_URL=… node --test test/postgres-final-hardening.test.mjs` | 16/16 |
| Rust PostgreSQL | `AEGIS_PG_URL=… cargo test --features postgres` | 15/15; races 8/32/100/200 clients exactly 1 winner; partition fail-closed; crash SIGKILL rollback/idempotent |

## Reviewer-written adversarial probes (31/31 pass)

Concurrent duplicate 200× same idempotency key → 1 winner;
16 separate processes on the file guard → 1 winner; XDR destination/
amount tamper after validation rejected; approval forgery (plain
`{ok:true}`, serialized gate, cloned authorization, null) never
reaches the wallet signer; real authorization signs once, replay
rejected; receipt tamper (amount/destination/status/hash) and
certificate tamper rejected; UNKNOWN evidence never CONFIRMED;
autopilot lookup failure → UNKNOWN/WAIT_NO_RETRY; REST unauthorized
(no/wrong/query/basic/trailing-space token) → 401, correct token
passes, `/health` open by design; stale-standby failover → HOLD,
not promoted.

## Testnet verification (live, read-only)

`scripts/verify-testnet-anchor.sh` → VERIFIED 12/12: contract
`CCXOM627Y7ZQSOPPMMUPNAVW5TVWOFBTSSUKFAM2R3U37BSEKHLV7XHI`, anchor tx
`18f36595457f6452d15da366ab0d2b16f2799a541c6681b66008f48903ce2e4c`
ledger 6425129, count 1, anchored hash equals evidence chain head.
Reviewer simulation probes: unauthorized submitter → Contract #1,
duplicate anchor → Contract #2. Nothing signed or submitted.
An anchor proves commitment, not correctness; the instance is
frozen at one anchor (ephemeral submitter key discarded).

## Findings

1. **Medium — REST exposure without auth (confirmed, fixed).**
   `HOST=0.0.0.0 node bin/aegis.mjs rest` without `AEGIS_API_KEY`
   started unauthenticated state-changing routes (reserve returned
   200) while logging "local use only". Default bind was already
   loopback; the missing guardrail was refusing exposed binds.
   Fix: `assertRestExposure()` in `src/rest.mjs`, enforced by the
   CLI (exit 2), regression test in `test/negative-auth.test.mjs`.
   Residual: auth remains optional on loopback and is a shared
   bearer token only — no users/scopes/rate limiting; a gateway is
   still required for production exposure.
2. **Low — documentation drift (confirmed, fixed).** Headline
   numbers lagged reality: Rust 57 (actual 58), TOP-5 report
   JS 132/parity 1,200 (actual 251/5,000), CLAIMS "13 PostgreSQL
   tests" (actual 15) and "PG-backed recovery not yet" (it exists).
   Synchronized; historical figures now labelled with their commit.
3. **Theoretical / accepted:** signing authorization is in-process
   only (serialized copies correctly rejected, but a second process
   cannot consume it); receipt/certificate digests are tamper
   evidence, not signatures; Horizon/RPC are trusted for ledger
   evidence; multi-host production failover/replication is
   simulated on one host, not proven; pilot/reviewer/traction zero.

## Verdict: PARTIALLY VALIDATED

Core claims reproduced from a clean clone: parity 5,000, duplicate
prevention under concurrency (in-process, multi-process, and
PostgreSQL), UNKNOWN-safe recovery, tamper/forgery rejection, and
the live testnet anchor. Not validated: production multi-host
deployment, external adoption, and any external audit — none exist
yet, and the documentation now says so consistently.

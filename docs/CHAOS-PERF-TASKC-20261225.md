# Task C — chaos / DB integrity / testnet 15 / performance / frontend / observability

<!-- docs-consistency: v1
status: historical
commit: 291a3b8
timestamp: 2026-12-25
reproduction: npm test
result: chaos/DB/testnet/perf results recorded in body (25 Dec 2026 run)
validation: operator-run
historical-reason: dated report (2026-12-25); kept as evidence, superseded by later reports where applicable
-->

Operator-run, 25 Dec 2026, base commit `291a3b8`. Pilot 0, no independent
reviewer, not production-ready — unchanged. Nothing signed or submitted;
no mainnet, no video, no BUIDL work in this task. Working tree also carried
parallel agents' uncommitted changes during the run (fuzz/parity/rest-shape),
so suite totals below are the tree as measured, not `291a3b8` alone.

## Tools provided (feasible set)

Installed outside the repo in `~/workspace/stellar-aegis-tools/` (not a repo
dependency):

| Tool | Version | How | Used for |
|---|---|---|---|
| k6 | v1.4.2 (go1.25.4, linux/amd64) | prebuilt tarball from GitHub releases | REST load 10/50/100/500/1000 VU |
| Playwright | playwright-core 1.66.1 (npm) + cached Chromium 161.0.8219.4 (`chromium-1260`) | npm, `executablePath` to the cached browser | dashboard/verify/evidence, console, a11y basics |
| Toxiproxy | server+cli 2.12.0 | prebuilt binaries | PG/REST latency + partition |
| Testcontainers | 12.2.3 (npm) | npm | **cannot run**: `Could not find a working container runtime strategy` — no Docker/Podman on this VM (`command -v docker podman` empty). The CI `multiserver-sim` job covers the container path. |
| Embedded PostgreSQL | 19.0 (`~/pg-tools`, @embedded-postgres linux-x64) | binaries copied to `/tmp/pg-native` (the `postgres` OS user cannot traverse `/home/hatch`, mode 2770), `initdb` as that user, port 54329, `max_connections=300` | real-PG suites locally |

## Confirmed defects found and fixed

1. **Vacuous empty-plan reservation.** `POST /v1/reserve` with
   `steps: []` (or steps without payments) returned `200 reserved:true,
   reservationIds: []` — duplicate protection that does not exist.
   `reservePlan` now refuses plans with zero payouts (REST: 409).
2. **`PostgresChainStore` spread one transaction across Pool connections.**
   `BEGIN`/advisory-lock/`INSERT`/`COMMIT` as separate `Pool.query` calls:
   32 concurrent appends via a Pool → 9 ok, 23 errors, 4 rows, broken
   chain. Now checks out one connection for the whole transaction:
   32/32 ok, 32 rows, 32 distinct `prev_hash`, verify ok. Chain timestamps
   are also clamped monotonic in both chain stores (concurrent writers
   with skewed `atMs` previously made the store's own `verify()` report
   "timestamp goes backwards" on a healthy chain).
3. **pg Pool idle-error crash.** Killing the Toxiproxy partition terminated
   idle pool connections and crashed the process with an unhandled
   `'error'` event. All three PG stores now attach a pool error handler
   (only if the operator installed none) that logs a structured
   `pg_pool_idle_error` event. Verified: process survives partition with
   no harness handler.
4. **Assurance validator threw / said GO on malformed evidence.**
   `BigInt('abc')` sequence and malformed trustline balance crashed
   `validateAssurance`; a 40-UTF-8-byte memo (`é`×20, 20 chars), a
   fractional fee, an above-int64 amount, a negative `subentryCount`
   (negative reserve) and a future `minTime` all returned GO. All now
   fail closed with explicit codes (`MEMO_TOO_LONG` by UTF-8 bytes,
   `SEQUENCE_INVALID/UNVERIFIED`, `TRUSTLINE_UNVERIFIED`,
   `ASSET_BALANCE_UNVERIFIED`, `FEE_INVALID`, `AMOUNT_INVALID`,
   `SUBENTRY_UNVERIFIED`, `TIMEBOUNDS_NOT_YET_VALID/INVALID`).
   Control: `é`×14 = exactly 28 bytes stays GO.
5. **No observability.** REST emitted no request logs and no request id.
   Now one structured JSON line per request
   (`ts/level/event=http_request/requestId/method/path/status/durationMs`,
   never body/headers/key; `opts.logger` function or `false`) plus an
   `x-request-id` response header. New `src/observability.mjs`
   (`createStructuredLogger`, `formatLogLine`, `attachPoolErrorHandler`,
   secret-field redaction), exported with types.
6. **Multi-instance CLI guard was silently per-process.** Three REST
   instances with the default in-memory guard reserved the same payout
   3 times. `AEGIS_GUARD_DB=/path/guard.db` now points every instance at
   one shared SQLite file (verified: 200 then 409/409 across two CLI
   processes); without it the startup line states in-memory
   single-instance-only plainly.
7. **Frontend a11y/console.** Portal inputs had placeholder-only labels,
   no `aria-live` result regions, no `main` landmark, favicon 404 in
   console. Fixed on index/verify/evidence (labels, `aria-live="polite"`,
   `<main>`, inline SVG favicon, `:focus-visible`, `th scope="col"`,
   sample-EXPIRED explanation). Playwright after: console errors 0.

Regression tests: `test/chaos-observability.test.mjs` (6 tests).

## Chaos / multi-instance results

- Distributed 2.0 sweep (deterministic single-host simulation, logical
  clock — not multi-host proof): 180 runs, RECOVERED 150 / HELD_SAFE 30 /
  VIOLATION 0, duplicate settlements 0, lost 0, reconciliation 500/500,
  dangerous false reissues 0.
- REST ×3 instances, shared SQLite file, 30 concurrent identical reserves:
  exactly 1 reserved, 29×409, 0 other; after closing/reopening the store
  the duplicate is still blocked; 1 row in DB.
- REST ×3 instances, default in-memory guard: 3 reservations (the defect
  in #6; now warned + shared-DB path provided).
- Toxiproxy PG latency 400 ms downstream, 8-way reserve race: exactly
  1 winner, 7,986–8,492 ms wall (advisory-lock serialization × round
  trips). Baseline reserve via proxy 82–129 ms.
- Toxiproxy partition (proxy disabled): reserve throws
  `connect ECONNREFUSED` in 14–25 ms, never `reserved:true`; after heal
  the same key reserves exactly once (partition attempt did not commit),
  second attempt refused.
- Toxiproxy REST latency 600 ms: `/health` 200 in 611–618 ms; client
  abort at 150 ms → `TimeoutError` at ~171 ms; healed 200 in 5–7 ms.
- SQLite kill -9 mid-reserve-loop: child reached ~3,650 reserves in
  1.5 s; after SIGKILL 3,664 rows, 3,664 distinct keys/ids, 0 duplicate
  (sender,key) groups, `integrity_check = ok`.
- PostgreSQL `pg_terminate_backend` mid-transaction: inserted row absent
  after termination (rollback), pool error logged, process alive.
- One unexplained REST process death during the first 500-VU stage
  (log truncated mid-line, DB `integrity_check = ok`, 4,507 rows);
  not reproduced on rerun (500/1000 VU completed, RSS 183–193 MB).
  Cause not established — recorded, not claimed fixed.

## DB integrity

- Embedded PostgreSQL 19.0 locally: JS PG suite 16/16 (races
  8/32/100/200 clients exactly-one-winner, multi-process, verified
  settlement, settle/release, 64-writer chain, recovery lifecycle/
  restart/crash), Rust PG suite 15/15. Previously these were CI-only
  locally.
- CI evidence at `291a3b8`: run 51688305586 success, 9/9 jobs including
  `rust-postgres` and `multiserver-sim` (two-container primary/standby
  simulation on one runner — not physical multi-host).
- Constraints present (live `\d`-equivalent query): PK, UNIQUE(store_key),
  UNIQUE(sender, idempotency_key), status CHECK, partial UNIQUE evidence
  identity index, chain UNIQUE(prev_hash)/UNIQUE(hash).
- SQLite: WAL, `integrity_check = ok`, foreign-key check empty; flipping
  300 bytes in a copy → `database disk image is malformed` on open;
  tampering one chain payload → verify `entry 10: hash mismatch`.
- Boundary, stated plainly: directly rewriting the JSON record inside
  SQLite/PostgreSQL (e.g. payout amount) is not detected by `check()` —
  a DB writer is inside the trust boundary; the reservation still blocks
  duplicates. Tamper evidence for records would need a MAC/signature the
  design deliberately does not claim.

## Testnet — 15 scenarios (real vs simulation labelled)

Anchor first: `scripts/verify-testnet-anchor.sh` **VERIFIED**, 12/12
checks, contract `CCXOM627Y7ZQSOPPMMUPNAVW5TVWOFBTSSUKFAM2R3U37BSEKHLV7XHI`,
anchor tx `18f36595…ce2e4c` ledger 6425129, count 1, latestLedger
6426621 at check time, duplicate-anchor simulation rejected (Contract #2).
Read-only; nothing signed/submitted.

Live Horizon re-read of the 8 hashes in `docs/TESTNET-EVIDENCE-10.json`:
S1/S2/S6/S7/S8/S10 HTTP 200 successful at ledgers 6419169/6419171/
6419173/6419174/6419175/6419176; S3 HTTP 200 `successful=false` ledger
6419172; S5 HTTP 404 — that envelope was rejected and never landed, so
its hash is an envelope hash, not ledger evidence.

| # | Scenario | Label | Result |
|---|---|---|---|
| 1 | valid payment | REAL tx S1, live re-read | settlement proven, 1 op |
| 2 | invalid issuer | SIM verdict + REAL 404 read | WILL_FAIL (checksum) / WILL_FAIL `ISSUER_MISSING` |
| 3 | invalid asset code | SIM | WILL_FAIL `ASSET_INVALID` |
| 4 | missing trustline | REAL failed S3 + SIM | WILL_FAIL `DESTINATION_NO_TRUSTLINE`, tx unsuccessful |
| 5 | insufficient balance | SIM + REAL balance read (9,985.9999400 XLM) | WILL_FAIL `INSUFFICIENT_BALANCE_OR_RESERVE` |
| 6 | memo 40 UTF-8 bytes | SIM | WILL_FAIL `MEMO_TOO_LONG` (was GO before fix) |
| 7 | XDR tamper/malformed | SIM local SDK parse | WILL_FAIL `XDR_TAMPER`; malformed XDR rejected by parser |
| 8 | expired timebounds | REAL rejected S5 + SIM | WILL_FAIL `TIMEBOUNDS_EXPIRED` |
| 9 | duplicate | REAL S10 + local guard | exactly one winner (evidence doc) |
| 10 | timeout | FAULT-INJECTION abort 1 ms to live Horizon | UNKNOWN, `safeToRetry=false` |
| 11 | UNKNOWN lost response | REAL S6 + SIM | UNKNOWN, `safeToRetry=false` |
| 12 | confirmed | REAL live record+ops | CONFIRMED, operation #0 |
| 13 | failed | REAL live failed record | FAILED on-chain, ledger 6419172 |
| 14 | forged amount on real tx | FAULT-INJECTION | refused, `no_matching_operation` |
| 15 | conflicting memo/hash evidence | FAULT-INJECTION | UNKNOWN/UNKNOWN, never CONFIRMED |

## Performance (k6, closed-loop, loopback, single REST instance)

Hardware: AMD EPYC 9D64, 4 vCPU visible, 7.8 GiB RAM, shared VM with
parallel agents running (load average 2.3–11.7 during measurement —
numbers are contention-bound, single 6 s run per stage, not an SLO).
Mix per iteration: ⅓ `GET /health`, ⅓ `POST /v1/validate` shape-only,
⅓ `POST /v1/reserve` unique key. Post-fix config: shared SQLite guard
(on tmpfs — fsync is cheap there; a real disk will be slower) +
structured logging to file.

| VU | reqs | req/s | avg ms | p50 | p95 | p99 | max ms | error rate |
|---|---|---|---|---|---|---|---|---|
| 10 | 4,205 | 699.8 | 13.89 | 8.35 | 49.05 | 71.80 | 133.1 | 0 |
| 50 | 4,338 | 722.0 | 67.74 | 75.80 | 170.82 | 202.80 | 627.3 | 0 |
| 100 | 3,923 | 632.5 | 154.23 | 119.68 | 297.14 | 815.93 | 1,008 | 0 |
| 500 | 3,960 | 598.2 | 778.85 | 410.08 | 6,189.56 | 6,318.58 | 6,378.5 | 0 |
| 1000 | 4,522 | 655.8 | 1,098.19 | 983.40 | 2,070.94 | 2,194.10 | 4,794.8 | 0 |

Reading: throughput saturates ~600–720 req/s and latency is queueing —
the synchronous SQLite guard blocks the Node event loop per reserve.
The earlier in-memory-guard, no-logging config measured ~1,439–2,072
req/s at 50–1000 VU (p50 14.86 ms @50, 579.25 ms @1000) under heavier
contention, so the shared-store durability costs roughly 2–3× here.
REST cannot use the async PostgreSQL guard today (sync handler
interface) — that is the scaling path, not yet built. Server RSS
183 MB after 500 VU, 193 MB after 1000 VU; 13,932 structured log lines
for the first run set.

## Frontend / API (Playwright, Chromium 161.0.8219.4)

- index: 200, simulator click → 13 table rows (12 scenarios + header),
  chain verify ok; testnet click → 11 rows, verifier VERIFIED, head
  `39acb1c4…9467`. Console errors after fix: 0 (was 1 favicon 404).
  Page errors 0. Body contrast 16.03:1, muted 12.26:1. Mobile 360 px:
  no horizontal overflow (scrollWidth 360).
- verify: sample bundle → EXPIRED (historical sample past its freshness
  window; now explained in-page), one-hash tamper → INVALID, garbage →
  UNVERIFIED. All 3 inputs labelled after fix; `aria-live` present.
- evidence: 200, renders live-fetched rows, console clean.
- API: `/health` 200 with `x-request-id`; unknown route 404; no
  `/metrics` endpoint (404) — metrics remain log-derived, stated as a
  limit. No sign/submit endpoint exists.

## Suite totals as measured

- `npm test`: 280 tests, 264 pass / 0 fail / 16 skipped (PG suites skip
  without `AEGIS_PG_URL`; includes parallel agents' new tests + the 6
  chaos/observability regressions). At clean `291a3b8` start: 251 pass /
  16 skipped.
- With embedded PG: JS PG 16/16, Rust PG 15/15, `npm run typecheck` 0.

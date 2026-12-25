# Multi-host chaos testing — PostgreSQL primary/standby (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 958609f
timestamp: 2026-12-25
reproduction: node scripts/multihost-chaos.mjs
result: 30/30 checks PASS, duplicate=0, lost-sync-acked=0 (two PG processes, one host)
validation: operator-run
historical-reason: dated operator-run chaos report (25 Dec 2026, base 958609f); kept as evidence, superseded by later reports where applicable
-->

Operator-run, 25 Dec 2026, base commit `958609f`. Pilot 0, no
independent reviewer, not production-ready — unchanged. Testnet
only; video held, no BUIDL submit, nothing signed.

## Honest topology label — NOT physical multi-host

This VM has **no docker and no podman** (`command -v docker podman`
empty; apt candidate `postgresql-16 16.16` exists but was not
installed). The harness therefore runs, on **one host**:

- two **real PostgreSQL server processes** (embedded PostgreSQL 19.0
  binaries from `~/pg-tools`, copied to a `/tmp` workdir because the
  run-as user `nobody` cannot traverse `/home/hatch`, mode 2770;
  postgres refuses to run as root, so servers run via
  `setpriv --reuid=nobody`), separate data directories, ports,
  postmasters;
- primary + **streaming-replication standby** (`wal_level=replica`,
  `hot_standby=on`, `synchronous_standby_names='*'` enabled only
  after the standby is streaming — set earlier, every commit waits
  forever for a sync ack that cannot come). The standby base is a
  file copy of the cleanly-stopped primary cluster plus
  `standby.signal` + `primary_conninfo`, because the embedded bin
  set has no `pg_basebackup`/`psql`/`pg_rewind` (only `initdb`,
  `pg_ctl`, `postgres`); all SQL goes through node-postgres;
- separate **app-host child processes**
  (`scripts/multihost-chaos-child.mjs`) reserving through the real
  `PostgresGuardStore`/`AsyncDuplicateGuard`;
- **TCP proxies** (`TcpProxy` in `scripts/multihost-chaos.mjs`)
  between app↔primary, app↔standby and primary↔standby; severing a
  proxy destroys live sockets and resets new connections — a hard
  network partition at the TCP layer.

This proves replication, lag, partition, crash, promotion and
split-brain fencing behaviour of the real store. It does **not**
prove separate failure domains, real network latency/loss,
production failover automation (no Patroni/etcd/consensus/STONITH),
or clock-skew behaviour across hosts. Physical multi-host remains
operator validation, exactly as `src/stores/postgres-store.mjs`
already states. CI (`.github/workflows/multihost-chaos.yml`) runs
the same harness on one runner with apt `postgresql-16` — same
one-host label.

## Scenarios and measured results (30/30 PASS, ~30 s per run)

Run twice consecutively plus once via the test wrapper, all PASS,
no leftover processes/workdirs.

| # | Scenario | Result |
|---|---|---|
| S0 | Topology: standby streaming, `sync_state=sync`, in recovery | PASS |
| S1 | Sync reserve (`synchronous_commit=remote_apply`) acked; row already applied on standby; duplicate from second app host blocked | PASS |
| S2 | Replica lag (`pg_wal_replay_pause`): async reserve acked on primary, **absent on standby** (replica reads unsafe for the guard — primary-only rule); sync reserve during lag **fail-closed, no ack** (client query timeout ~8.2 s at 4 s statement budget — `statement_timeout` does not interrupt the sync-commit wait, the client timeout does); after resume, catch-up verified by LSN, duplicate blocked, ambiguous attempt resolves exactly once on same-key retry | PASS |
| S3 | App↔primary partition (proxy sever): reserve fail-closed, **0 rows created**; after heal same key reserves exactly once, duplicate blocked | PASS |
| S4 | Primary↔standby replication partition: sync reserve fail-closed (no ack); async reserve acked but **at-risk** (loss window = unreplicated WAL, labelled not hidden); after heal streaming + LSN catch-up, both keys exactly one row, duplicates blocked, at-risk row reached standby | PASS |
| S5 | Primary crash (`SIGKILL` postmaster) + manual `pg_ctl promote`: crash-to-promoted ~121 ms locally (manual promotion, no automated failover claimed); **lost acknowledged reservations = 0/9 keys; duplicates allowed after failover = 0/9 keys**; new reserve works on promoted standby | PASS |
| S6 | Split-brain attempt: old primary restarted, both writable, **divergent timelines detected** (old tl=1, new tl=2, after checkpoint); **EXPECTED HAZARD**: unfenced old primary accepts a duplicate of a post-failover key — fencing is a mandatory operational control, the store alone cannot prevent split-brain; after fencing (immediate stop + proxy sever) old primary is fail-closed; its data dir is quarantined, never rejoined without `pg_rewind`/rebuild | PASS (hazard demonstrated, then fenced) |
| S7 | Final audit on surviving primary: 10 rows / 10 distinct idempotency keys, no duplicates | PASS |

## Safety rules this evidence supports (operator requirements)

1. **Guard reads/writes go to the primary only.** S2 shows a replica
   read missing a just-acked async reservation; a duplicate check
   against a lagging replica can double-pay.
2. **Use `synchronous_commit=remote_apply` +
   `synchronous_standby_names`** for reservations that must survive
   failover. S5: every sync-acked reservation survived SIGKILL +
   promotion. Async commits (S4) are acked-but-at-risk: if the
   primary dies before WAL ships, the reservation is lost and a
   duplicate becomes possible after failover. The price of sync is
   write unavailability when the standby is down/lagging (S2/S4
   fail-closed) — that is the correct trade for a duplicate guard.
3. **No ack = ambiguous, retry the same idempotency key.** S2/S4
   sync attempts that timed out had in fact committed; same-key
   retry returned `blocked` and the row count stayed exactly 1.
   Retrying with a new key would defeat the guard.
4. **Fence before/with promotion; never rejoin a diverged primary.**
   S6 proves an unfenced old primary accepts duplicates. Production
   needs real fencing (STONITH / network isolation / connection
   revocation) and `pg_rewind` or rebuild before rejoin — none of
   that automation exists in this repo and none is claimed.
5. Enable `synchronous_standby_names` only once a standby is
   actually streaming, or all commits block (observed during
   harness development).

## Reproduce

```bash
node scripts/multihost-chaos.mjs            # full run, exit 0 = PASS
node scripts/multihost-chaos.mjs --keep --out summary.json
PRAESIDIUM_MULTIHOST=1 node --test test/multihost-chaos.test.mjs
node --test test/multihost-chaos.test.mjs   # helpers only, full run skipped with reason
```

PG binaries are discovered via `$PRAESIDIUM_PG_BIN`, `PATH`,
`/usr/lib/postgresql/*/bin`, or `~/pg-tools` embedded copy; with
none found the harness exits 2 (skip, not a pass), or 1 under
`PRAESIDIUM_MULTIHOST_REQUIRE=1`. Local trust auth on 127.0.0.1
only; no secrets in code, logs, or summary JSON.

## Limits / not proven

- One host, one kernel, one disk: no separate failure domains, no
  real partition of physical networks, no WAN latency, no
  split-brain under true network isolation with both sides serving
  production traffic (S6 is a controlled restart, fenced by hand).
- Manual promotion only; no automated failover, leader election,
  or fencing agent. Failover time (~121 ms) is a local-process
  number, not a production RTO.
- Standby base via clean-stop file copy, not `pg_basebackup`;
  `pg_rewind` rejoin not exercised (binary absent in embedded set).
- Two nodes only; no quorum, no cascading replicas, no
  synchronous-standby priority/failover among multiple standbys.
- Load during chaos is single-reserve probes, not concurrent load
  (concurrency races are covered by
  `test/postgres-final-hardening.test.mjs`).

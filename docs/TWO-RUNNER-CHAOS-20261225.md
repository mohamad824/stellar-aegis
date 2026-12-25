# Physical multi-host chaos — two GitHub runner VMs (25 Dec 2026)

<!-- docs-consistency: v1
status: current
commit: badabf6
timestamp: 2026-12-25
reproduction: gh workflow run physical-multihost-chaos.yml --repo mohamad824/stellar-praesidium --ref main
result: harness implemented 25 Dec 2026, not yet dispatched; no pass claimed until a verdict artifact shows PHYSICAL-MULTIHOST-CHAOS VERDICT PASS
validation: operator-run
-->

Operator-run harness, implemented 25 Dec 2026 on base `badabf6`.
Pilot 0, no independent reviewer, not production-ready — unchanged.
This document describes the harness and how to dispatch it; it is
**not** a result report. No run had been dispatched when it was
written, so no pass, failover time, or duplicate/lost number is
claimed here. The local one-host harness
(`scripts/multihost-chaos.mjs`, `docs/MULTIHOST-CHAOS-20261225.md`)
remains the fast regression; this workflow is the physical
two-machine counterpart.

## Honest topology label

Two parallel jobs run on **two separate GitHub-hosted runner VMs**
(separate kernels, disks, network namespaces), each installing
the same apt `postgresql-16`. GitHub does **not** guarantee
chassis, rack, or availability-zone anti-affinity between the two
VMs, so the correct label is "two separate VMs", never "two
guaranteed failure domains". A third verdict job (`needs` both,
`if: always()`) compares the evidence artifacts and fails unless
hostname, machine-id hash, and boot_id all differ, both sides ran
PostgreSQL 16, `duplicate = 0`, `lostAcked = 0`, and the promoted
timeline exceeds the old primary timeline.

```
runner VM A (primary job)                runner VM B (standby job)
┌───────────────────────────────┐        ┌──────────────────────────────┐
│ PostgreSQL 16 primary         │        │ PostgreSQL 16 standby        │
│  hostssl + SCRAM only on TCP  │        │  pg_basebackup -R via bore   │
│        ▲                      │        │  synchronous replication     │
│  TcpProxy (sever = partition) │        │  scenario driver (app host)  │
│        ▲ bore.pub:<pgPort> ◄──┼────────┤  reserve via real guard store│
│  control endpoint (HMAC)      │        │  control client (HMAC)       │
│        ▲ bore.pub:<ctlPort> ◄─┼────────┤                              │
└───────────────────────────────┘        └──────────────────────────────┘
        verdict job: needs [primary, standby], compares artifacts
```

- Ports are derived deterministically from `github.run_id` +
  `github.run_attempt` (`derivePorts` in
  `scripts/physical-multihost-chaos.mjs`), so both jobs compute
  the same bore.pub ports with no coordination channel, and a
  re-run (attempt + 1) derives fresh ports if a previous port is
  still taken on bore.pub.
- The primary's PostgreSQL is reachable from the standby runner
  only through the local `TcpProxy` (reused from
  `scripts/multihost-chaos.mjs`) behind the bore tunnel. Severing
  the proxy destroys live sockets and resets new connections:
  replication and app traffic partition in both directions at
  once. The control tunnel bypasses the proxy, so the standby can
  still heal, kill, restart, and fence the primary mid-partition.
- `synchronous_standby_names = 'FIRST 1 (standby1)'` is enabled
  by the primary only after the standby is actually streaming;
  enabling it earlier blocks every sync commit (rule carried over
  from the one-host harness). Reservations use
  `synchronous_commit = remote_apply` through the real
  `PostgresGuardStore`/`AsyncDuplicateGuard`.

## Security model

- Repo secret `PRAESIDIUM_CHAOS_PG_PASSWORD` is the PostgreSQL
  password for the `postgres`, `replicator`, and
  `praesidium_app` roles and the HMAC-SHA256 key for the control
  endpoint. It is injected only into the two chaos job steps,
  never printed, and never written to evidence. The script
  refuses to start unless it is 32–256 chars of
  `[A-Za-z0-9._~+/=-]`.
- TCP access to the primary is `hostssl` + `scram-sha-256` only
  (`pg_hba.conf` rejects everything else); the standby connects
  with `sslmode=require` and a `0600` `.pgpass` file, so the
  password is not embedded in `primary_conninfo`. The primary's
  TLS certificate is self-signed per run and **not** CA-pinned by
  the standby (`rejectUnauthorized: false`): traffic is
  encrypted and SCRAM does not disclose the password, but a
  malicious bore.pub operator or port squatter could in principle
  relay/MITM the session. Accepted residual risk, bounded by:
  synthetic reservation data only, a dedicated chaos secret,
  a minutes-long exposure window, and HMAC-signed control
  requests/responses (timestamp window 120 s) so the control
  plane cannot be driven without the secret. Rotate the secret
  after any suspicious run:
  `openssl rand -hex 32 | tr -d '\n' | gh secret set PRAESIDIUM_CHAOS_PG_PASSWORD --repo mohamad824/stellar-praesidium`
- bore is pinned (`v0.6.0`, x86_64 musl) and sha256-verified in
  the workflow before install. bore.pub is a third-party public
  tunnel: its availability is outside this repo's control, and a
  bore outage fails the run honestly (evidence artifacts still
  upload; the verdict fails).
- Workflow is `workflow_dispatch` only, `permissions: contents:
  read`, concurrency group prevents overlapping runs, each job
  `timeout-minutes: 25`, script deadline 20 minutes.

## Scenarios (standby job drives, primary job serves control)

| # | Scenario | Pass condition |
|---|---|---|
| S0 | Topology + base backup | hostname/machine-id-hash/boot_id distinct; PG16 both; `pg_basebackup -R -C -S <slot>` over bore; standby streaming with `sync_state=sync` |
| S1 | Sync writes acked | 3 `remote_apply` reserves acked, each already applied on standby at ack; duplicate blocked |
| S2 | Replica lag | replay paused: async acked but absent on standby (replica reads unsafe); sync reserve fail-closed, no ack; after resume both keys applied exactly once, same-key retry blocked |
| S3 | Partition both directions | proxy severed: app reserve fail-closed, no replication sender on primary, primary-local async acked-but-at-risk and absent on standby, primary-local sync fail-closed; after heal catch-up exactly once, partition app key created no row then reserves once |
| S4 | Primary SIGKILL + promote | 3 pre-crash sync keys acked; kill via control; primary unreachable via bore; manual `pg_ctl promote`; lost acknowledged = 0, duplicates allowed = 0 over all expected keys; new reserve works on promoted standby |
| S5 | Split-brain probe | old primary restarted **fenced** (`default_transaction_read_only=on`, proxy healed so the probe reaches the server): duplicate of post-failover key rejected by the server, key absent on old primary, divergent timeline recorded; then `fence-hba` rejects all TCP (`28000`), then stop + sever is fail-closed |
| S6 | Final audit | surviving primary: rows = distinct keys = expected keys |

Unlike the one-host harness, S5 does not demonstrate the
unfenced-duplicate hazard: the old primary is restarted already
fenced, and the check is that the duplicate is **rejected**.
Fencing here is read-only restart + pg_hba reject + immediate
stop, driven over the control channel — it is not STONITH, not
network-level isolation of a production primary, and not
automated failover. Promotion is manual `pg_ctl promote`; the
recorded kill-to-promoted time includes bore/control latency and
is not a production RTO.

## Evidence

Each chaos job uploads an artifact
(`physical-chaos-primary-attempt-<n>` /
`physical-chaos-standby-attempt-<n>`, `if: always()`, 14-day
retention) with `primary.json`/`standby.json` plus the job log.
Evidence records, per side: hostname, machine-id **sha256**
(raw machine-id never leaves the runner), boot_id, egress IP
(recorded both sides; distinctness not required — runners may
share NAT), PostgreSQL version, derived bore ports, timestamped
events, every check, and timeline/LSN snapshots (initial, sync
replication, lag, partition, pre-kill both sides, promoted,
old-primary-restarted, final). The verdict job downloads both,
runs `--role verdict`, uploads `verdict.json`, and the workflow
is green only on `PHYSICAL-MULTIHOST-CHAOS VERDICT PASS`.

## Dispatch (exact)

Prerequisites: workflow + script committed and pushed to `main`;
repo secret `PRAESIDIUM_CHAOS_PG_PASSWORD` set (see rotation
command above). Then:

```bash
gh workflow run physical-multihost-chaos.yml \
  --repo mohamad824/stellar-praesidium --ref main
gh run list --repo mohamad824/stellar-praesidium \
  --workflow physical-multihost-chaos.yml --limit 1
gh run watch <run-id> --repo mohamad824/stellar-praesidium
gh run download <run-id> --repo mohamad824/stellar-praesidium \
  --pattern 'physical-chaos-*'
```

Expected duration is a few minutes of setup per runner
(apt + npm) plus the scenario; hard caps are the 20-minute
script deadline and 25-minute job timeout. If a bore port is
taken or bore.pub is unreachable, the primary fails its tunnel
check and the standby times out waiting for control — re-run
the workflow (attempt + 1 derives new ports) rather than
retrying a single job, since the two jobs must start together.

## Limits / not proven

- No chassis/AZ anti-affinity guarantee (above); no real WAN
  partition of production networks — the partition is a TCP
  proxy sever on the primary runner, and inter-runner traffic
  transits bore.pub, adding latency and a third-party dependency
  a production deployment would not have.
- Manual promotion and control-channel fencing only: no
  Patroni/etcd/consensus, no leader election, no quorum, no
  STONITH, no automated rejoin (`pg_rewind`/rebuild of the old
  primary is not exercised; it is stopped and quarantined by
  job teardown).
- TLS is encrypted but not CA-pinned (security model above);
  production needs real certificates and `verify-full`.
- Two nodes, single-reserve probes (concurrency races are covered
  by the local PostgreSQL hardening tests), no clock-skew
  injection across the VMs.
- A green verdict proves this harness's checks on that run; it
  does not make the project production-ready, and pilot /
  independent-reviewer counts remain 0.

# Physical multi-host chaos — two GitHub runner VMs (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 76a7731
timestamp: 2026-12-25
reproduction: gh workflow run physical-multihost-chaos.yml --repo mohamad824/stellar-praesidium --ref main
result: PASS dispatch run 51722520659 (25 Dec 2026, commit 76a7731) PHYSICAL-MULTIHOST-CHAOS VERDICT PASS 13/13, duplicate=0, lostAcked=0, timeline 1->2, distinct boot_ids and egress IPs (172.212.228.228 vs 20.169.103.8), PG 16.16 both runners, cloudflared quick tunnels + GitHub issue rendezvous; earlier failures bore run 51718280289 and cache rendezvous run 51721358419 recorded below; chassis/AZ anti-affinity NOT guaranteed by GitHub
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Operator-run harness, implemented 25 Dec 2026 on base `badabf6`.
Pilot 0, no independent reviewer, not production-ready — unchanged.
**Result: PASS** — dispatch run `51722520659` (25 Dec 2026,
commit `76a7731`) completed success on both runner jobs and the
verdict job: `PHYSICAL-MULTIHOST-CHAOS VERDICT PASS: 13/13`,
duplicate=0, lostAcked=0, promoted timeline 1→2, distinct
boot_ids, distinct egress IPs (primary `172.212.228.228`,
standby `20.169.103.8`), PostgreSQL 16.16 on both runners,
cloudflared quick tunnels with GitHub-issue rendezvous. Two
earlier dispatches failed before any scenario ran (run
`51718280289` bore.pub; run `51721358419` cache rendezvous) —
see the failure records below. Label stays honest: two separate
GitHub-hosted runner VMs; chassis/AZ anti-affinity is **not**
guaranteed by GitHub. The local one-host
harness (`scripts/multihost-chaos.mjs`,
`docs/MULTIHOST-CHAOS-20261225.md`) remains the fast regression;
this workflow is the physical two-machine counterpart.

## Failure record: bore.pub dispatch run 51718280289

First real dispatch, 25 Dec 2026, run `51718280289`: the primary
job's bore tunnel to `bore.pub:7835` timed out from the runner —
11 supervised restarts, the tunnel never reached listening, and
the standby job timed out after 600 s waiting for the control
endpoint. No scenario check ran; the verdict failed honestly.
The same run's evidence also disproved two distinct-VM criteria:
both runner VMs reported hostname `runnervmdxvd2` and the same
machine-id hash (image-baked values), while `boot_id` differed
and public egress IPs differed (`172.182.209.51` primary vs
`20.171.16.145` standby). Fixes applied 25 Dec 2026:

- Transport is now cloudflared quick tunnels (account-less
  `*.trycloudflare.com` hostnames, TCP origins).
- Distinct-VM criterion is distinct `boot_id` **plus** distinct
  egress IP. Hostname and machine-id hash are recorded as
  evidence only and may match.

## Failure record: cache-rendezvous dispatch run 51721358419

Second real dispatch, 25 Dec 2026, run `51721358419`: the
cloudflared quick tunnels **worked** on the primary runner — a
`*.trycloudflare.com` hostname was issued and the tunnel
registered — but publishing the rendezvous through the GitHub
Actions cache service failed and the primary exited before any
scenario ran. Root cause, proven by the workflow's env-presence
check in that run: `ACTIONS_RESULTS_URL`, `ACTIONS_CACHE_URL`,
and `ACTIONS_RUNTIME_TOKEN` are **missing from `run:` step
env**; GitHub injects them only for actions (e.g.
`actions/cache`), not for plain run steps, so no cache backend
could ever be selected from the script. Fix applied 25 Dec
2026, not yet re-dispatched: rendezvous moves to the GitHub
API — the workflow passes the job token explicitly as
`PRAESIDIUM_GITHUB_TOKEN` (plus repository/API URL), the
primary job (`permissions: issues: write`, narrower than
`contents: write`) creates an issue titled deterministically
`praesidium-physical-chaos-rendezvous-<run_id>-<run_attempt>`
whose body carries `{seq, pgHostname, controlHostname}`,
PATCHes the body at seq+1 on tunnel-hostname rotation (plus a
hostname-free comment), and closes + redacts the issue at the
end of the run; the standby job (`issues: read` only) polls
the API until the rendezvous appears and its watcher re-points
the `cloudflared access tcp` listeners on seq+1. The token is
never logged and is stripped from API error text. The local
file rendezvous (`PRAESIDIUM_CHAOS_RENDEZVOUS_FILE`, direct
local-smoke transport label) is unchanged.

## Honest topology label

Two parallel jobs run on **two separate GitHub-hosted runner VMs**
(separate kernels, disks, network namespaces), each installing
the same apt `postgresql-16`. GitHub does **not** guarantee
chassis, rack, or availability-zone anti-affinity between the two
VMs, so the correct label is "two separate VMs", never "two
guaranteed failure domains". A third verdict job (`needs` both,
`if: always()`) compares the evidence artifacts and fails unless
`boot_id` and egress IP both differ (hostname/machine-id hash
recorded only — image-baked, identical in run 51718280289), both
sides ran PostgreSQL 16 over cloudflared quick tunnels,
`duplicate = 0`, `lostAcked = 0`, and the promoted timeline
exceeds the old primary timeline.

```
runner VM A (primary job)                runner VM B (standby job)
┌───────────────────────────────┐        ┌──────────────────────────────┐
│ PostgreSQL 16 primary         │        │ PostgreSQL 16 standby        │
│  hostssl + SCRAM only on TCP  │        │  pg_basebackup -R via tunnel │
│        ▲                      │        │  synchronous replication     │
│  TcpProxy (sever = partition) │        │  scenario driver (app host)  │
│        ▲ cloudflared tunnel   │        │  cloudflared access tcp      │
│        ▲ <pg>.trycloudflare   ◄┼────────┤  127.0.0.1:<pgAccessPort>    │
│  control endpoint (HMAC)      │        │  control client (HMAC)       │
│        ▲ <ctl>.trycloudflare  ◄┼────────┤  127.0.0.1:<ctlAccessPort>   │
└───────────────────────────────┘        └──────────────────────────────┘
   rendezvous: GitHub issue praesidium-physical-chaos-
   rendezvous-<run_id>-<run_attempt> (JSON hostnames in body)
        verdict job: needs [primary, standby], compares artifacts
```

- The primary runs two account-less quick tunnels,
  `cloudflared tunnel --url tcp://127.0.0.1:<port>` (PG proxy +
  control), and publishes the random `*.trycloudflare.com`
  hostnames in the body of a GitHub issue titled
  `praesidium-physical-chaos-rendezvous-<run_id>-<run_attempt>`
  (JSON `{seq, pgHostname, controlHostname}` behind a marker
  comment; parsing is strict). The standby polls the GitHub
  API for that issue, then runs
  `cloudflared access tcp --hostname <h> --url 127.0.0.1:<port>`
  for both tunnels; PostgreSQL conninfo, app, and control all
  point at the local access listeners. If a cloudflared process
  restarts and gets a new hostname, the primary PATCHes the
  issue body at sequence + 1 (plus a hostname-free comment as
  an audit trail) and the standby watcher — polling for
  seq + 1 — re-points its access listeners in place
  (replication reconnects to the same local port). At the end
  of the run the primary closes the issue and redacts the body
  in the same PATCH (cleanup; the closed issue itself remains
  in the repo). The job token reaches the script only as the
  explicit `PRAESIDIUM_GITHUB_TOKEN` env var, is never logged,
  and the workflow prints only env presence.
- The primary's PostgreSQL is reachable from the standby runner
  only through the local `TcpProxy` (reused from
  `scripts/multihost-chaos.mjs`) behind the PG quick tunnel.
  Severing the proxy destroys live sockets and resets new
  connections: replication and app traffic partition in both
  directions at once. The control tunnel bypasses the proxy, so
  the standby can still heal, kill, restart, and fence the
  primary mid-partition.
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
  malicious tunnel operator or anyone who learns the random
  trycloudflare hostname could in principle relay/MITM the
  session. Accepted residual risk, bounded by: synthetic
  reservation data only, a dedicated chaos secret, a
  minutes-long exposure window, and HMAC-signed control
  requests/responses (timestamp window 120 s) so the control
  plane cannot be driven without the secret. Evidence artifacts
  contain the tunnel hostnames, but the tunnels die with the
  primary job. Rotate the secret after any suspicious run:
  `openssl rand -hex 32 | tr -d '\n' | gh secret set PRAESIDIUM_CHAOS_PG_PASSWORD --repo mohamad824/stellar-praesidium`
- Rendezvous hostnames sit in a GitHub issue body during the
  run: on a public repo that body is world-readable while the
  issue is open (broader than the repo-scoped cache rendezvous
  it replaces — the price of a rendezvous that works from a
  `run:` step at all). Bounded by the same controls as above
  (hostssl + SCRAM, HMAC control, synthetic data, dedicated
  secret, minutes-long window); the primary closes the issue
  and redacts the body at the end of the run, and rotation
  comments never carry hostnames. Redaction is not erasure:
  the closed issue remains, so treat any hostname that was
  published as disclosed. The rendezvous token is the
  job-scoped `github.token`, passed explicitly as
  `PRAESIDIUM_GITHUB_TOKEN`, never logged, stripped from API
  error text, and scoped per job: `issues: write` on the
  primary only, `issues: read` on the standby, no
  `contents: write` anywhere.
- cloudflared is pinned (`2026.12.2`, linux-amd64) and
  sha256-verified in both jobs before install. Quick tunnels
  are account-less with no uptime guarantee (Cloudflare's own
  banner says so): availability is outside this repo's control,
  and a tunnel/rendezvous outage fails the run honestly
  (evidence artifacts still upload; the verdict fails) — exactly
  how the bore failure in run 51718280289 presented.
- Workflow is `workflow_dispatch` only, workflow-level
  `permissions: contents: read` with per-job
  `issues: write` (primary) / `issues: read` (standby),
  concurrency group prevents overlapping runs, each job
  `timeout-minutes: 25`, script deadline 20 minutes.

## Scenarios (standby job drives, primary job serves control)

| # | Scenario | Pass condition |
|---|---|---|
| S0 | Topology + base backup | rendezvous resolved; boot_id + egress IP distinct (hostname/machine-id recorded only); PG16 both; `pg_basebackup -R -C -S <slot>` over tunnel; standby streaming with `sync_state=sync` |
| S1 | Sync writes acked | 3 `remote_apply` reserves acked, each already applied on standby at ack; duplicate blocked |
| S2 | Replica lag | replay paused: async acked but absent on standby (replica reads unsafe); sync reserve fail-closed, no ack; after resume both keys applied exactly once, same-key retry blocked |
| S3 | Partition both directions | proxy severed: app reserve fail-closed, no replication sender on primary, primary-local async acked-but-at-risk and absent on standby, primary-local sync fail-closed; after heal catch-up exactly once, partition app key created no row then reserves once |
| S4 | Primary SIGKILL + promote | 3 pre-crash sync keys acked; kill via control; primary unreachable via tunnel; manual `pg_ctl promote`; lost acknowledged = 0, duplicates allowed = 0 over all expected keys; new reserve works on promoted standby |
| S5 | Split-brain probe | old primary restarted **fenced** (`default_transaction_read_only=on`, proxy healed so the probe reaches the server): duplicate of post-failover key rejected by the server, key absent on old primary, divergent timeline recorded; then `fence-hba` rejects all TCP (`28000`), then stop + sever is fail-closed |
| S6 | Final audit | surviving primary: rows = distinct keys = expected keys |

Unlike the one-host harness, S5 does not demonstrate the
unfenced-duplicate hazard: the old primary is restarted already
fenced, and the check is that the duplicate is **rejected**.
Fencing here is read-only restart + pg_hba reject + immediate
stop, driven over the control channel — it is not STONITH, not
network-level isolation of a production primary, and not
automated failover. Promotion is manual `pg_ctl promote`; the
recorded kill-to-promoted time includes tunnel/control latency
and is not a production RTO.

## Evidence

Each chaos job uploads an artifact
(`physical-chaos-primary-attempt-<n>` /
`physical-chaos-standby-attempt-<n>`, `if: always()`, 14-day
retention) with `primary.json`/`standby.json` plus the job log.
Evidence records, per side: hostname, machine-id **sha256**
(raw machine-id never leaves the runner; both recorded only,
image-baked values may match), boot_id, egress IP (both must
differ for a pass), PostgreSQL version, transport
(`cloudflared-quick-tunnel`; the verdict rejects anything else,
including the local direct-smoke mode), tunnel hostnames +
rendezvous sequence/backend, timestamped events, every check,
and timeline/LSN snapshots (initial, sync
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
script deadline and 25-minute job timeout. If a quick tunnel or
the GitHub API rendezvous is unreachable, the primary fails its
tunnel/rendezvous check and the standby times out waiting for
the rendezvous — re-run the whole workflow (attempt + 1 gets a
fresh rendezvous issue title and fresh tunnel hostnames) rather than
retrying a single job, since the two jobs must start together.
Local smoke without GitHub: `PRAESIDIUM_CHAOS_TRANSPORT=direct`
plus `PRAESIDIUM_CHAOS_RENDEZVOUS_FILE=<path>` runs both roles as
two processes on one host over loopback; its evidence is labelled
`direct-local-smoke` and can never pass the verdict.

## Limits / not proven

- No chassis/AZ anti-affinity guarantee (above); no real WAN
  partition of production networks — the partition is a TCP
  proxy sever on the primary runner, and inter-runner traffic
  transits Cloudflare's edge via quick tunnels, adding latency
  and a third-party dependency a production deployment would
  not have. Distinct egress IP is required for a pass; if GitHub
  ever NATs both runners behind one egress address the verdict
  fails honestly rather than weakening the criterion.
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

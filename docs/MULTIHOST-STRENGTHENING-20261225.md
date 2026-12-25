# Multi-host partition / failover / split-brain strengthening (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: 1ccd33f
timestamp: 2026-12-25
reproduction: gh workflow run physical-multihost-chaos.yml --repo mohamad824/stellar-praesidium --ref main && node scripts/multihost-chaos.mjs
result: two-VM dispatch run 51739053477 PASS verdict 16/16 standby 63/63 duplicate=0 lostAcked=0/18 lostSyncAcked=0/10 partitionCycles=3 fencing epoch 1->2 (over run 51722520659 13/13); one-host harness 38/38 incl S8 failover-back lost=0/11 duplicate=0/11; chassis/AZ anti-affinity NOT guaranteed, pilot 0, not production
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Operator-run, 25 Dec 2026. Pilot 0, no independent reviewer, not
production-ready — unchanged. This strengthens the two-VM evidence
of dispatch run `51722520659` (verdict 13/13,
[`TWO-RUNNER-CHAOS-20261225.md`](TWO-RUNNER-CHAOS-20261225.md)) and
the one-host harness of
[`MULTIHOST-CHAOS-20261225.md`](MULTIHOST-CHAOS-20261225.md)
(30/30 at the time). Honest topology labels are unchanged: two
separate GitHub-hosted runner VMs with **no chassis/rack/AZ
anti-affinity guarantee**, manual `pg_ctl promote`, no
Patroni/etcd/consensus/STONITH, no quorum, no production failover
automation claimed.

## Two-VM harness — dispatch run 51739053477 PASS

[Run 51739053477](https://github.com/mohamad824/stellar-praesidium/actions/runs/51739053477)
(commit `1ccd33f`): **verdict PASS 16/16** (was 13/13), standby
scenario **63/63 checks**, primary 5/5, duplicate=0,
lostAcked=0/18 keys. Distinct boot_ids and egress IPs
(primary `52.154.19.196`, standby `100.62.139.158`), PostgreSQL 16
both runners, cloudflared quick tunnels + GitHub-issue rendezvous
as before. New scenarios over run 51722520659:

- **S3 repeated bidirectional partition cycles ×3** (was one):
  each cycle severs the primary partition proxy — app→primary and
  primary→standby replication both die — proves app sync
  fail-closed, primary-local async acked-but-at-risk and absent on
  the standby, primary-local sync fail-closed, then heals and
  proves exactly-once catch-up, same-key reserve, and duplicate
  blocked before the next cycle. `partitionCycles=3`.
- **S1E/S4E/S5 fencing epoch** (application-layer split-brain
  fencing): a singleton epoch row replicates with the guard schema;
  writers present their epoch and the row is locked `FOR UPDATE`
  on the reserving connection. Current-epoch sync reserve acked;
  stale/invalid and future-epoch writers refused with no row
  created. Promotion bumps epoch 1→2 on the new primary; a stale
  epoch-1 writer is then refused there
  (`FENCING_EPOCH_STALE`). The restarted old primary still holds
  epoch 1 — divergence recorded honestly: an epoch alone cannot
  fence a server that never learns the bump, so read-only restart +
  pg_hba fence + stop remain mandatory operational controls.
- **S4 acknowledged-writes ledger**: synchronous
  (`remote_apply`) acknowledgements are tracked separately from
  ambiguous/no-ack attempts (which resolve by same-key retry).
  After SIGKILL + promotion: **lostSyncAcked=0/10** sync-acked keys
  (3 baseline + 1 epoch + 3 partition-heal + 3 pre-crash), each
  exactly one row, duplicates allowed = 0.

The verdict job now requires all three: partition cycles ≥3,
lostSyncAcked=0 over a ≥10-key ledger, and fencing-epoch evidence
(initial 1, afterFailover 2, staleRefused, oldPrimaryEpoch 1) — a
run without the strengthened scenarios cannot pass as this
evidence.

Failure record: the first strengthened dispatch, run
`51738492860`, failed honestly (standby 61/63, verdict 12/16,
duplicate=0, lostAcked=0, all 3 partition cycles passed): S1E/S4E
epoch reserves hit `Client has already been connected` because
`withTransaction()` treats any object with `connect()` as a Pool
and a checked-out pg Client has `connect()`. Fixed in `1ccd33f`
(query-only shim keeps the store on the epoch-lock connection);
run 51739053477 is the re-dispatch after the fix.

## One-host harness — S8 failover-back, 38/38

Failover-back needs a reverse replication path the two-VM tunnel
topology does not have (tunnels are one-directional), so it is
proven in the one-host harness only and **no two-VM failback is
claimed**. Local run 25 Dec 2026 (`node scripts/multihost-chaos.mjs`,
embedded PostgreSQL 19.0, two server processes on one host):
**38/38 checks PASS** (was 30/30). New S8: rebuild a standby from
the promoted primary (clean-stop file copy, the same base method
as S0), re-establish streaming replication, sync reserve acked and
already applied on the failback standby, SIGKILL the promoted
primary, promote the rebuilt standby (kill-to-promoted 116 ms,
manual, one-host number): **lost=0/11 acknowledged keys,
duplicate=0/11**, new reserve works, final audit 12 rows / 12 keys.

## Limits / not proven

- Two separate runner VMs, not guaranteed separate failure
  domains: chassis/AZ anti-affinity is not guaranteed by GitHub;
  cloudflared quick tunnels are an untrusted third-party transport
  (hostssl+SCRAM, HMAC control, synthetic data only).
- Manual promotion only; no automated failover, leader election,
  fencing agent, quorum, or cascading replicas. Fencing epoch is
  application-layer evidence, not STONITH.
- Failover-back proven one-host only (S8); two-VM failback,
  `pg_rewind` rejoin, WAN latency/loss, and clock skew across
  hosts remain unproven. A diverged old primary must still be
  quarantined and rebuilt, never rejoined as-is.
- Load during chaos is single-reserve probes, not concurrent load.
  Pilot 0, no independent reviewer; video held, no BUIDL submit.

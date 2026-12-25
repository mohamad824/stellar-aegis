# Physical multi-host chaos — boundary proof + network-namespace isolation (25 Dec 2026)

<!-- docs-consistency: v1
status: historical
commit: badabf6
timestamp: 2026-12-25
reproduction: npm run chaos:netns
result: 39/39 checks PASS, lost sync-acked=0/5, duplicates after failover=0/5, stale-epoch writes rejected; physical multi-host NOT TESTED (one VM/kernel)
validation: operator-run
historical-reason: dated snapshot report (25 Dec 2026); test counts are that stage\'s, superseded by canonical JS 489 pass at anchor a07e01d (TEST-RESULTS.md)
-->

Operator-run, 25 Dec 2026, base commit `badabf6`. Pilot 0, no
independent reviewer, not production-ready — unchanged. Testnet
only; video held, no BUIDL submit, nothing signed. This report
covers only the multi-host chaos part; registry/judge work is
separate.

## Verdict first: physical multi-host is NOT TESTED

There is exactly **one VM and one kernel** available to this work,
so no result here is physical multi-host and none is claimed. The
harness (`scripts/netns-multihost-chaos.mjs`) proves the boundary
with probes (scenario N0) and then runs the strongest isolation
this VM permits: primary, standby and app hosts in **separate
Linux network namespaces** with veth interfaces, distinct
addresses and routing tables, synchronous streaming replication,
bidirectional partitions, SIGKILL crash, promotion, split-brain
detection and epoch fencing. A genuinely separate second host
(separate CI runner, free VM, or other lawful host) was not
executed in this part; if one becomes available, this same
scenario list is the checklist to re-run there, and only then may
"physical multi-host" be claimed.

### Boundary evidence (measured, not assumed)

| Probe | Result on this VM |
|---|---|
| Host / kernel | `htch-runtime`, kernel `7.0.0-58-generic`, `systemd-detect-virt` = `systemd-nspawn`, uid 0 in a user namespace (uid_map `0 131072 65536`) |
| docker / podman | both absent (`command -v` empty) |
| `/dev/kvm` | absent — no nested VM |
| `CAP_NET_ADMIN` in host namespace | **absent** from CapEff (`000001ffffb7cfff`); root here is root-in-userns only |
| `ip netns add` in host namespace | exit 1, `setns: Operation not permitted`; `nsenter` into a child namespace likewise EPERM |
| `nft list tables` / `iptables -L` | exit 3 / exit 1, `Failed to initialize nft: Operation not permitted`; raw `NETLINK_NETFILTER` socket creation is EPERM (seccomp: 5 filters), `iptables-legacy` filter table does not exist, `tc netem` qdisc kind unknown, bridge device type unknown |
| TCP `connect()` to RFC1918 (10.77.0.1) | `EPERM`; UDP `sendto` EPERM even to loopback; TCP connect to a peer namespace's TEST-NET-3/public address `ENETUNREACH`/`EPERM`. Only loopback (and the VM's own egress path) connects |

Consequences, stated plainly:

- **iptables/nft partition rules cannot run in any namespace on
  this VM.** Partitions are enforced as (a) bidirectional
  byte-relay sever + reject and (b) `blackhole` routes installed
  in **both** nodes' routing tables (IP-layer drop both
  directions, verified via `ip route` in each namespace).
- **The kernel IP path between namespaces cannot carry the data**
  (connect policy above), even though veth/address/route setup
  works. Inter-node bytes therefore cross namespace boundaries
  through a byte-relay over inherited pipes (rootless-networking
  style, like slirp/pasta): each PostgreSQL listens **only** on
  `127.0.0.1:15432` inside its own namespace — the same port on
  both nodes, which is itself a loopback-isolation proof — and
  relay listeners on loopback forward to the peer node. The veth
  interfaces, addresses and routes are real and verified; they do
  not carry PostgreSQL bytes on this VM. On a host without this
  egress policy the relay can be replaced by direct veth TCP and
  iptables/nft rules without changing the scenarios.

## Topology actually run

- Supervisor/router in its own user+network namespace
  (`unshare -U -n --keep-caps`, uid/gid map `0 0 65536` written by
  the outer process so agents can drop to `nobody` for PostgreSQL
  while keeping `CAP_NET_ADMIN` inside the namespace; proxy
  environment is scrubbed before entering the namespaces).
- Three node namespaces held by agent processes (`unshare -n`),
  each configuring itself (named namespaces via `ip netns` are
  EPERM here): primary `203.0.113.2/30`, standby `203.0.113.6/30`,
  app `203.0.113.10/30` (TEST-NET-3, RFC 5737), veth to the
  supervisor, default route via the supervisor. Four distinct
  netns inodes, none equal to the host namespace; app namespace
  has no external egress (connect to the VM gateway address:
  `ENETUNREACH`).
- Embedded PostgreSQL 19.0 (`~/pg-tools`, copied to the `/tmp`
  workdir because `nobody` cannot traverse `/home/hatch`),
  primary + streaming standby (`wal_level=replica`,
  `synchronous_standby_names='*'` enabled only after the standby
  streams, reserves at `synchronous_commit=remote_apply`).
  Standby base is a file copy of the cleanly stopped primary plus
  `standby.signal`/`primary_conninfo` (embedded bin set has no
  `pg_basebackup`/`pg_rewind`), same as
  `docs/MULTIHOST-CHAOS-20261225.md`.
- App reserves run in the app namespace through the real
  `PostgresGuardStore`/`AsyncDuplicateGuard`
  (`scripts/netns-chaos-child.mjs`), presenting a **fencing
  epoch** session GUC (`praesidium.epoch`) enforced by a
  `BEFORE INSERT` trigger against a single-row
  `praesidium_fencing` table. A writer presenting no epoch or a
  stale epoch is rejected by the database itself.

## Scenarios and measured results (39/39 PASS, ~47 s per run)

Run twice consecutively (direct + `npm run chaos:netns`), both
39/39 PASS, exit 0, no leftover processes, namespaces or workdirs.

| # | Scenario | Result |
|---|---|---|
| N0 | Physical boundary probes (table above) | PASS — physical multi-host **NOT TESTED**, labelled in every output line |
| N1 | Four distinct netns; veth + distinct addresses + routes; direct IP connect policy-blocked; no app egress; synchronous streaming (`sync_state=sync`), standby in recovery, standby write rejected read-only | PASS |
| N2 | Sync reserve from app namespace acked, already applied on standby; duplicate from second app host blocked | PASS |
| N3 | Partition primary↔standby **both directions** (relay severed 1 live replication channel + blackhole routes in both nodes): sync reserve fail-closed, no ack (query read timeout); async reserve acked but at-risk (labelled); heal → streaming + LSN catch-up, ambiguous attempt resolves exactly once on same-key retry, duplicate blocked, at-risk row reached standby | PASS |
| N4 | Partition app↔primary both directions: reserve fail-closed, **0 rows created**; heal → same key sync-reserves exactly once, duplicate blocked | PASS |
| N5 | Primary crash (`SIGKILL` postmaster) + manual `pg_ctl promote`: crash-to-promoted 211–373 ms across two runs (local number, no automated failover claimed); fencing epoch 1→2 on the new primary; **lost synchronous-acknowledged reservations = 0/5 keys; duplicates allowed after failover = 0/5 keys**; stale-epoch (1) write rejected by fencing trigger; epoch-2 reserve works | PASS |
| N6 | Split-brain: old primary restarted with app/standby paths pre-partitioned; both writable, **divergent timelines detected** (old tl=1 epoch=1, new tl=2 epoch=2); **EXPECTED HAZARD**: unfenced old primary accepts a duplicate of a post-failover key via the mgmt path at epoch 1; fencing then applied in steps — epoch bump to 2 (stale-epoch write rejected by trigger: `fencing: stale epoch 1 < current epoch 2`), read-only quarantine + session termination (even epoch-2 write rejected read-only), app→old, standby→old and old→new relay paths all fail-closed, probe key absent on new primary; old primary stopped immediate, data dir quarantined, never rejoined | PASS (hazard demonstrated, then fenced) |
| N7 | Final audit on surviving primary: 8 rows / 8 distinct idempotency keys, no duplicates; relay counters show bytes both directions (e.g. primary→standby ≈24.8 MB WAL/checkpoint traffic, standby→primary ≈8.3 KB, app→primary ≈15.3 KB) plus recorded partition rejects (app→primary 2, standby→primary 3) and severs (1) | PASS |

## Safety rules this evidence supports

Same rules as the one-namespace harness, now also under namespace
isolation, plus fencing:

1. Guard reads/writes go to the primary only; replica reads can
   miss just-acked reservations.
2. `synchronous_commit=remote_apply` +
   `synchronous_standby_names` for reservations that must survive
   failover (N5: 0/5 lost). The price is write unavailability
   during replication partition (N3 fail-closed) — the correct
   trade for a duplicate guard. Async commits are acked-but-at-risk.
3. No ack = ambiguous; retry the **same** idempotency key (N3/N4
   resolve exactly once).
4. **Fence before/with promotion; never rejoin a diverged
   primary.** N6 shows the unfenced old primary accepting a
   duplicate, and three independent fence layers closing it:
   monotonic epoch token enforced in-database, network partition
   on every app/peer path, and read-only quarantine. Production
   still needs real fencing automation (STONITH / network
   isolation / connection revocation) and `pg_rewind` or rebuild
   before rejoin — none of that automation exists in this repo
   and none is claimed. Note the epoch trigger only binds writers
   that present a token through the guard path; a writer with raw
   database credentials is inside the trust boundary, which is why
   the network and read-only layers are not optional.
5. Admin/fencing writes on a node whose
   `synchronous_standby_names` points at a dead standby must
   commit locally (`synchronous_commit=local`) or they hang
   waiting for a sync ack that cannot come (observed while
   building this harness).

## Reproduce

```bash
npm run chaos:netns                          # full run, exit 0 = PASS
node scripts/netns-multihost-chaos.mjs --keep --out summary.json
node --test test/netns-multihost-chaos.test.mjs   # helpers only
PRAESIDIUM_NETNS=1 node --test test/netns-multihost-chaos.test.mjs
```

Requirements: `unshare`/`ip` (iproute2), PostgreSQL binaries
(discovered via `$PRAESIDIUM_PG_BIN`, `PATH`,
`/usr/lib/postgresql/*/bin`, or `~/pg-tools`), and privilege to
map uids into a user namespace (root-in-userns with
CAP_SETUID/CAP_SETGID here) or CAP_NET_ADMIN. Without those the
harness exits 2 (skip, not a pass), or 1 under
`PRAESIDIUM_NETNS_REQUIRE=1`. It is not wired into CI: a standard
non-root runner cannot write the uid map, so a CI job would skip
or fail for privilege reasons unrelated to the store; wiring it
needs a runner that permits user+network namespaces, which is
part of the separate-second-host question. Local trust auth on
loopback only; no secrets in code, logs, or summary JSON.

## Limits / not proven

- **Physical multi-host: NOT TESTED.** One VM, one kernel, one
  disk, one clock. No separate failure domains, no real network
  partition, no WAN latency/loss, no clock skew, no power-loss
  behaviour. Namespace isolation proves addressing/routing/
  loopback separation and the store's replication, partition,
  crash, promotion and fencing behaviour — nothing about real
  hosts.
- Data path is a byte-relay, not kernel IP over veth, and
  partitions are relay sever/reject + blackhole routes, not
  iptables/nft DROP — both because this VM's egress/seccomp
  policy blocks the alternatives (proven in N0, not assumed).
  Relay sever is RST-like; a real DROP partition would present as
  timeouts instead. Fail-closed outcomes are the same, timing is
  not.
- Manual promotion only; no automated failover, leader election,
  quorum, or fencing agent. Crash-to-promoted (211–373 ms) is a
  local-process number, not a production RTO.
- Standby base via clean-stop file copy, not `pg_basebackup`;
  `pg_rewind` rejoin not exercised (binary absent).
- Two database nodes only; no cascading replicas, no
  synchronous-standby priority among multiple standbys, single-
  reserve probes rather than concurrent load during chaos
  (concurrency races are covered elsewhere in the test suite).
- Fencing epoch is advanced by the operator/harness, not by a
  consensus system; a partitioned old primary that never learns
  the new epoch is stopped by the network/read-only layers, not
  by the token alone.

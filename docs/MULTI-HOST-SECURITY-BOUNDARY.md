# Multi-Host Security Boundary — what is proven, where it stops

<!-- docs-consistency: v1
status: current
commit: 269fdfd
timestamp: 2026-12-25T20:36:00Z
reproduction: node --test test/multi-instance-failure.test.mjs && npm run reliability:distributed
result: multi-host boundary stated per mechanism with proven scope and explicit non-claims; pilot 0, independent reviewer 0, not production multi-host
validation: operator-run
-->

Pilot 0, independent reviewer 0, not production-ready. This page is
the boundary contract: for each mechanism, the exact scope that is
proven and the scope that is not. Anything not listed as proven is
not claimed.

## Proven scopes

| Mechanism | Proven scope | Evidence |
|---|---|---|
| Duplicate Guard reservation | Exactly one winner across clients/processes sharing **one PostgreSQL server** (unique constraint + advisory lock); races at 8/32/100/200 clients in CI | docs/POSTGRESQL-CHAOS-REPORT.md, docs/DISTRIBUTED-RELIABILITY.json |
| Duplicate Guard (file store) | Exactly one winner across processes on **one host / shared filesystem** (lockfile + reload-inside-lock) | test/multi-instance-failure.test.mjs |
| Signing authorization consumption | A. In-memory unsigned authorization is single-process only. B. File-backed signed authorization consumed exactly once cross-process on **one host/shared filesystem**, not multi-host. C. PostgreSQL-backed signed authorization consumed exactly once **across hosts using the same PostgreSQL database**, not proof of production HA; a serialized token alone never authorizes | docs/INDEPENDENT-VALIDATION.md, SECURITY.md |
| Duplicate-signing burn | File burn registry shared cross-process on one host/shared filesystem, **not multi-host**; PostgreSQL burn registry shared **across hosts using the same PostgreSQL database**, not proof of production HA | SECURITY.md |
| Physical two-VM chaos | One operator-run pass on two separate GitHub Actions runner VMs (verdict in docs/DISTRIBUTED-RELIABILITY.json), duplicate=0, lostSyncAcked=0 | docs/PHYSICAL-MULTIHOST-CHAOS-20261225.md |
| Fencing | Stale-primary writes rejected by monotonic fencing tokens; restore can never resurrect a fenced writer | test/multi-instance-failure.test.mjs, src/recovery-intelligence.mjs |
| Dual-Horizon corroboration | Two distinct-origin sources must agree exactly; disagreement is UNKNOWN/UNVERIFIED; no single-source fallback; corroborates the indexer view, not consensus | docs/dual-horizon-live-evidence.json |

## Explicit non-claims (the boundary)

- **Not a production multi-host/multi-server deployment.** No
  production topology, load balancer, or HA run exists.
- **Chassis/AZ anti-affinity is not guaranteed** for the two CI
  runner VMs; "two VMs" is proven, "two failure domains" is not.
- **The burn/authorization file registries are not multi-host.**
  Two hosts without a shared filesystem do not share them; the
  PostgreSQL-backed forms are the cross-host arbiter for
  reservations, signing authorization, and burn when hosts share
  the same PostgreSQL database — not proof of production HA.
- **Async-replication failover can lose a committed reservation.**
  Synchronous replication / failover without loss is not proven;
  an operator who fails over asynchronously must reconcile before
  reissuing (RECOVER), never blind-retry.
- **Network partitions between Praesidium instances are handled
  fail-closed, not available:** an instance that cannot reach the
  arbiter refuses (UNKNOWN/HOLD) rather than guessing. Availability
  under partition is not claimed.
- **Clock skew** beyond the stated evidence-freshness windows
  degrades verdicts to UNVERIFIED; synchronized clocks are an
  operator responsibility, not a proven property.
- Praesidium never holds keys, never signs, never submits — the
  operator's signer is outside this boundary and cannot be
  controlled by the application.

## Deployment rule that follows

Run exactly one arbiter per payout stream: one PostgreSQL primary
for reservations, signing authorization, and burn (synchronous
standby if failover loss is unacceptable), file registries only
on one host/shared filesystem,
and treat every UNKNOWN as investigate-by-hash. A second
independent arbiter for the same stream voids the exactly-once
claim — that configuration is outside the proven boundary.

Signing scope (A/B/C): A. In-memory unsigned authorization is single-process only. B. File-backed signed authorization and the file burn registry are cross-process on one host/shared filesystem, not multi-host. C. PostgreSQL-backed signed authorization and the PostgreSQL burn registry are shared across hosts using the same PostgreSQL database; this is not proof of production HA.

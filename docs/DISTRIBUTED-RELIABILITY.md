# Distributed reliability — machine-readable summary

<!-- docs-consistency: v1
status: current
commit: cefdc9a
timestamp: 2026-12-25T19:44:41.587Z
reproduction: npm run reliability:distributed -- --write
result: distributed proven/not-proven aggregated from committed evidence; two-VM verdict in body; pilot 0, not production multi-host
validation: operator-run
-->

Aggregated 2026-12-25T19:44:41.587Z from committed evidence only
(docs/INDEPENDENT-VALIDATION.json honestStatus.postgresEvidence (operator-run; aggregated, not re-run by this script)). This page runs no chaos itself; figures are copied
from the sync companion and the aggregator fails closed if that
companion stops stating them. Machine-readable companion:
docs/DISTRIBUTED-RELIABILITY.json.

## Proven (operator-run / CI, with limits)
- **physical two-VM PostgreSQL chaos (two separate GitHub Actions runner VMs)** — PROVEN_OPERATOR_RUN (run 51739053477, verdict 16/16, duplicate=0, lostAcked=0/18, lostSyncAcked=0/10). Limits: chassis/AZ anti-affinity NOT guaranteed by GitHub; not a production multi-server deployment; async-replication failover can lose a committed reservation.
- **PostgreSQL multi-client reservation races in CI (8/32/100/200 clients, one server)** — PROVEN_IN_CI (docs/POSTGRESQL-CHAOS-REPORT.md). Limits: one PostgreSQL server; not partition/failover proof.
- **network-namespace isolation chaos on one VM/kernel** — PROVEN_OPERATOR_RUN (docs/PHYSICAL-MULTIHOST-CHAOS-20261225.md). Limits: one VM, one kernel: boundary proof, explicitly not physical multi-host.
- **duplicate-signing burn + signed authorization consumption shared cross-process** — PROVEN_OPERATOR_RUN. Limits: one host/shared filesystem via locked file registry; not multi-host; unsigned authorization is in-process only.

## Not proven
- production multi-host/multi-server deployment
- chassis/AZ anti-affinity of the two CI runner VMs
- multi-host shared burn/authorization registry
- async-replication failover without committed-reservation loss
- customer pilot (0), independent reviewer (0), security audit

Reports: docs/PHYSICAL-MULTIHOST-CHAOS-20261225.md, docs/MULTIHOST-CHAOS-20261225.md, docs/TWO-RUNNER-CHAOS-20261225.md, docs/POSTGRESQL-CHAOS-REPORT.md, docs/DISTRIBUTED2-SENTINEL-OUTCOMES.md. Pilot 0, independent reviewer 0,
not production-ready.

## Technically-exceptional addendum (26 Dec 2026, operator-run)
- Concurrent consumption/reservation: exactly 1/64 winners
  (LOCAL INTEGRATION, single-process; cross-process arbiter remains
  store unique constraint/file lock — `npm run adversarial:exceptional`).
- Store interruption fail-closed; crash-restart with file store:
  duplicate still blocked and authorization nonce burn survives
  restart (LOCAL INTEGRATION).
- Unchanged limits: production multi-host not proven, chassis/AZ
  anti-affinity not guaranteed, async-replication failover can lose
  a committed reservation, pilot 0, reviewer 0.

# Distributed reliability — machine-readable summary

<!-- docs-consistency: v1
status: current
commit: 08f82db
timestamp: 2026-12-26T07:20:46.809Z
reproduction: npm run reliability:distributed -- --write
result: distributed proven/not-proven aggregated from committed evidence; two-VM verdict in body; pilot 0, not production multi-host
validation: operator-run
-->

Aggregated 2026-12-26T07:20:46.809Z from committed evidence only
(docs/INDEPENDENT-VALIDATION.json honestStatus.postgresEvidence (operator-run; aggregated, not re-run by this script)). This page runs no chaos itself; figures are copied
from the sync companion and the aggregator fails closed if that
companion stops stating them. Machine-readable companion:
docs/DISTRIBUTED-RELIABILITY.json.

## Proven (operator-run / CI, with limits)
- **physical two-VM PostgreSQL chaos (two separate GitHub Actions runner VMs)** — PROVEN_OPERATOR_RUN (run 51739053477, verdict 16/16, duplicate=0, lostAcked=0/18, lostSyncAcked=0/10). Limits: chassis/AZ anti-affinity NOT guaranteed by GitHub; not a production multi-server deployment; async-replication failover can lose a committed reservation.
- **PostgreSQL multi-client reservation races in CI (8/32/100/200 clients, one server)** — PROVEN_IN_CI (docs/POSTGRESQL-CHAOS-REPORT.md). Limits: one PostgreSQL server; not partition/failover proof.
- **network-namespace isolation chaos on one VM/kernel** — PROVEN_OPERATOR_RUN (docs/PHYSICAL-MULTIHOST-CHAOS-20261225.md). Limits: one VM, one kernel: boundary proof, explicitly not physical multi-host.
- **duplicate-signing burn + signed authorization consumption shared cross-process (file form) and across hosts sharing one PostgreSQL database (PostgreSQL form)** — PROVEN_OPERATOR_RUN. Limits: A. In-memory unsigned authorization is single-process only. B. File-backed signed authorization and the file burn registry are cross-process on one host/shared filesystem, not multi-host. C. PostgreSQL-backed signed authorization and the PostgreSQL burn registry are shared across hosts using the same PostgreSQL database; not proof of production HA.

## Not proven
- production multi-host/multi-server deployment
- chassis/AZ anti-affinity of the two CI runner VMs
- production HA / real multi-host orchestrator proof for the PostgreSQL-backed burn/authorization registries
- async-replication failover without committed-reservation loss
- customer pilot (0), independent reviewer (0), security audit

Reports: docs/PHYSICAL-MULTIHOST-CHAOS-20261225.md, docs/MULTIHOST-CHAOS-20261225.md, docs/TWO-RUNNER-CHAOS-20261225.md, docs/POSTGRESQL-CHAOS-REPORT.md, docs/DISTRIBUTED2-SENTINEL-OUTCOMES.md. Pilot 0, independent reviewer 0,
not production-ready.

Signing scope (A/B/C): A. In-memory unsigned authorization is
single-process only. B. File-backed signed authorization and the file
burn registry are cross-process on one host/shared filesystem, not
multi-host. C. PostgreSQL-backed signed authorization and the
PostgreSQL burn registry are shared across hosts using the same
PostgreSQL database; this is not proof of production HA.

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

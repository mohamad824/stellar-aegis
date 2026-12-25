# Distributed Failure Tests — exactly-one, replay, failover

<!-- docs-consistency: v1
status: current
commit: 269fdfd
timestamp: 2026-12-25T20:36:00Z
reproduction: node --test test/multi-instance-failure.test.mjs
result: multi-instance exactly-one-winner, replay refusal, fencing failover and restart persistence tested; PostgreSQL variant runs in CI; pilot 0, reviewer 0
validation: operator-run
-->

Pilot 0, independent reviewer 0, not production-ready. Boundary
contract: docs/MULTI-HOST-SECURITY-BOUNDARY.md. This page maps each
distributed failure class to the test that covers it and the scope
that test actually proves — no wider.

## Test matrix

| Failure class | Test | Scope proven |
|---|---|---|
| Two instances reserve same sender+key | `test/multi-instance-failure.test.mjs` — two guard instances, one shared file store | exactly one winner, loser blocked with existing reservation (one host/shared filesystem) |
| Many processes race one key | same file — 8 child processes, one shared file store | exactly 1/8 winners across processes (one host) |
| Replay of a settled/reserved key after restart | same file — fresh instance over the same store file | duplicate still blocked after restart; state survives process death |
| Replay of signing authorization | `test/signing-authorization-durable.test.mjs` — cross-process consume, then replay | second consumption refused `FINGERPRINT_ALREADY_CONSUMED` (one host/shared filesystem) |
| Stale primary writes after failover | `test/multi-instance-failure.test.mjs` — FencingAuthority issue/fence/validate | old token and fenced node rejected; only current holder writes |
| Fencing state resurrection on restore | same file — restore older/equal snapshots | monotonic restore refuses to unfence or resurrect a dead token |
| PostgreSQL multi-client races | `test/postgres-final-hardening.test.mjs` (CI postgres:17) + multi-instance PostgreSQL variant when `AEGIS_PG_URL` is set | exactly one winner across clients on one server; without a server the variant asserts its own not-run label instead of skipping silently |
| Physical two-VM partition/chaos | operator-run GitHub Actions two-runner chaos (docs/PHYSICAL-MULTIHOST-CHAOS-20261225.md) | verdict/duplicate/lostSyncAcked figures in docs/DISTRIBUTED-RELIABILITY.json; anti-affinity not guaranteed |
| Horizon disagreement / outage | dual-Horizon tests + live run (docs/dual-horizon-live-evidence.json) | disagreement = UNKNOWN/UNVERIFIED, no single-source fallback |
| Crash between reserve and settle | recovery lifecycle tests in CI PostgreSQL suite | UNKNOWN investigated by hash; never blind-reissued |

## How to run

```bash
node --test test/multi-instance-failure.test.mjs          # local, no server needed
AEGIS_PG_URL=postgres://... node --test test/multi-instance-failure.test.mjs
npm run reliability:distributed                            # proven/not-proven summary
```

## Not covered (stated)

- Production multi-host deployment, async-replication failover
  without committed-reservation loss, chassis/AZ anti-affinity.
- Byzantine instances: a malicious instance with arbiter write
  access is outside the threat model (SECURITY.md); fencing stops
  stale writers, not credentialed attackers.
- Availability under partition: the design fails closed
  (UNKNOWN/HOLD), it does not stay available.

#!/usr/bin/env bash
# Multi-server SIMULATION: PostgreSQL primary + streaming-replication
# standby in two containers on ONE host (CI runner). This is not
# physical multi-host production proof: no real network partition,
# no separate failure domains, no production failover automation.
# It proves: reservation written on primary replicates to standby;
# after primary is killed and standby promoted, the reservation is
# still there and still blocks a duplicate; synchronous_commit=
# remote_apply makes the write wait for standby apply.
# Async replication loss window: with default synchronous_commit=on
# (local), a commit acknowledged by the primary can still be lost if
# the primary dies before the standby receives/applies that WAL —
# window = replication lag at kill time (unbounded under load/partition).
# A lost reservation can allow a duplicate payout after failover.
# Mitigation for production: synchronous_commit=remote_apply (or
# remote_write) + synchronous_standby_names, accepting write latency
# and write unavailability when the standby is down.
set -euo pipefail
IMG=postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57
docker network create aegis-sim-net 2>/dev/null || true
docker rm -f aegis-primary aegis-standby 2>/dev/null || true
docker run -d --name aegis-primary --network aegis-sim-net \
  -e POSTGRES_PASSWORD=aegis -e POSTGRES_DB=aegis -p 55432:5432 "$IMG" \
  -c wal_level=replica -c max_wal_senders=5 -c hot_standby=on
for i in $(seq 1 30); do docker exec aegis-primary pg_isready -U postgres -d aegis && break; sleep 2; done
docker exec aegis-primary psql -U postgres -d aegis -v ON_ERROR_STOP=1 -c \
  "CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD 'aegis';"
docker exec aegis-primary bash -c "printf 'host replication replicator all trust\nhost all all all trust\n' | cat - \$PGDATA/pg_hba.conf > /tmp/hba && mv /tmp/hba \$PGDATA/pg_hba.conf"
docker exec aegis-primary psql -U postgres -d aegis -v ON_ERROR_STOP=1 -c "ALTER SYSTEM SET synchronous_standby_names = '*';" -c 'SELECT pg_reload_conf();'
docker run -d --name aegis-standby --network aegis-sim-net \
  -e POSTGRES_PASSWORD=aegis -p 55433:5432 "$IMG" sleep infinity
docker exec aegis-standby bash -c 'rm -rf $PGDATA/* && PGPASSWORD=aegis pg_basebackup -h aegis-primary -U replicator -D $PGDATA -Fp -Xs -P -R && chown -R postgres:postgres $PGDATA && chmod 700 $PGDATA'
docker exec -d -u postgres aegis-standby bash -c 'postgres -D $PGDATA > /tmp/standby.log 2>&1'
for i in $(seq 1 30); do docker exec aegis-standby pg_isready -U postgres -d aegis && break; sleep 2; done
# Standby must actually be streaming before a remote_apply write,
# otherwise the commit waits forever. Fail fast with diagnostics.
for i in $(seq 1 30); do
  n=$(docker exec aegis-primary psql -U postgres -d aegis -tAc \
    "SELECT count(*) FROM pg_stat_replication WHERE state='streaming';")
  [ "$n" = "1" ] && break; sleep 2
done
docker exec aegis-primary psql -U postgres -d aegis -c \
  "SELECT application_name, state, sync_state FROM pg_stat_replication;"
[ "$n" = "1" ] || { docker exec aegis-standby bash -c "cat /tmp/standby.log; ls -la \$PGDATA | head; cat \$PGDATA/postgresql.auto.conf"; exit 1; }
# Reserve on primary through the real Aegis store, sync-commit so the
# write is applied on standby before returning.
timeout 90 env AEGIS_PG_URL=postgres://postgres:aegis@localhost:55432/aegis node -e "
import('pg').then(async ({default: pg}) => {
  const { PostgresGuardStore, AsyncDuplicateGuard } = await import('./src/stores/postgres-store.mjs');
  const c = new pg.Pool({ connectionString: process.env.AEGIS_PG_URL,
    options: '-c synchronous_commit=remote_apply -c statement_timeout=60000' });
  const store = new PostgresGuardStore(c); await store.init();
  const guard = new AsyncDuplicateGuard(store);
  const payout = { sender: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    destination: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBR52',
    asset: 'XLM', amount: '25', memo: 'sim-1', idempotencyKey: 'multiserver-sim-1' };
  const r = await guard.reserve(payout, 'sim-operator');
  if (!r.reserved) { console.error('reserve failed', r); process.exit(1); }
  console.log('MULTISERVER SIM: reserved on primary', r.reservationId);
  await c.end();
});"
# Kill primary, promote standby, duplicate must still be refused.
echo 'SIM STAGE: killing primary'; docker kill aegis-primary; echo 'SIM STAGE: promoting standby'
docker exec -u postgres aegis-standby pg_ctl -D /var/lib/postgresql/data promote || \
  docker exec aegis-standby psql -U postgres -d aegis -c 'SELECT pg_promote();'
sleep 3; echo 'SIM STAGE: duplicate check on promoted standby'
timeout 90 env AEGIS_PG_URL=postgres://postgres:aegis@localhost:55433/aegis node -e "
import('pg').then(async ({default: pg}) => {
  const { PostgresGuardStore, AsyncDuplicateGuard } = await import('./src/stores/postgres-store.mjs');
  const c = new pg.Pool({ connectionString: process.env.AEGIS_PG_URL, options: '-c synchronous_commit=local -c statement_timeout=30000' });
  const store = new PostgresGuardStore(c); await store.init();
  const guard = new AsyncDuplicateGuard(store);
  const payout = { sender: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    destination: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBR52',
    asset: 'XLM', amount: '25', memo: 'sim-1', idempotencyKey: 'multiserver-sim-1' };
  const r = await guard.reserve(payout, 'sim-operator-2');
  if (r.reserved) { console.error('DUPLICATE ALLOWED AFTER FAILOVER'); process.exit(1); }
  console.log('MULTISERVER SIM EXECUTED: reservation survived primary kill + standby promotion; duplicate refused');
  await c.end();
});"
docker rm -f aegis-primary aegis-standby >/dev/null

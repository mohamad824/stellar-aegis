#!/usr/bin/env node
// PostgreSQL benchmark — per-request reservation latency against a
// real PostgreSQL server (the exactly-once arbiter for multi-host).
//
//   AEGIS_PG_URL=postgres://... node scripts/benchmark-postgres.mjs [--quick] [--write] [--json]
//
// Classification: LOCAL INTEGRATION (one PostgreSQL server; in CI the
// postgres:17 service). Without AEGIS_PG_URL the result is an explicit
// SKIPPED_NO_POSTGRES with zero samples — never substituted numbers.
// Measures the accept path (fresh key per request) plus a duplicate
// probe: re-reserving the same sender+key must be blocked every time.
import { benchEnvironment, runRepeated, writeResultsSection } from './benchmark-lib.mjs';

export async function runPostgresBenchmark({ quick = false, url = process.env.AEGIS_PG_URL } = {}) {
  const base = { classification: 'LOCAL INTEGRATION', validation: 'operator-run',
    environment: benchEnvironment(),
    method: 'per-request performance.now() timing of PostgresGuardStore.reserve (advisory lock + check + insert in one transaction), repeated runs, raw samples published',
    limits: 'one PostgreSQL server on the recorded environment; not a production cluster, not failover/partition latency, not end-to-end payment latency' };
  if (!url) return { ...base, status: 'SKIPPED_NO_POSTGRES',
    reason: 'AEGIS_PG_URL not set; no PostgreSQL server measured and no numbers substituted. CI runs this against postgres:17.',
    workloads: [] };
  const pg = (await import('pg')).default;
  const { PostgresGuardStore } = await import('../src/stores/postgres-store.mjs');
  const S = await import('@stellar/stellar-sdk');
  const enc = b => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, b & 0xff));
  const SRC = enc(61), DST = enc(62);
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  try {
    const store = new PostgresGuardStore(pool);
    await store.init();
    const tag = `bench-pg-${Date.now()}`;
    let seq = 0;
    const reserve = key => store.reserve({ sender: SRC, destination: DST,
      asset: 'XLM', amount: '1', memo: tag, idempotencyKey: key }, 'bench');
    const accept = await runRepeated({ runs: quick ? 2 : 3, perRun: quick ? 20 : 100,
      warmup: 5, fn: async () => { const r = await reserve(`${tag}-${seq++}`);
        if (!r.reserved) throw new Error('fresh-key reserve refused'); } });
    // Duplicate probe: same sender+key, every attempt must block.
    const dupKey = `${tag}-dup`;
    await reserve(dupKey);
    let dupBlocked = 0, dupAttempted = 0;
    const dup = await runRepeated({ runs: 2, perRun: quick ? 10 : 50, warmup: 0,
      fn: async () => { dupAttempted++; const r = await reserve(dupKey);
        if (!r.reserved && r.blocked) dupBlocked++; } });
    await pool.query('DELETE FROM settleback_reservations WHERE sender = $1 AND memo IS NULL AND record->>\'memo\' = $2', [SRC, tag])
      .catch(() => pool.query("DELETE FROM settleback_reservations WHERE record->>'memo' = $1", [tag]));
    return { ...base, status: 'MEASURED',
      workloads: [
        { name: 'postgres_reserve_accept', unit: 'one exactly-once reservation (fresh key)', ...accept },
        { name: 'postgres_reserve_duplicate_blocked', unit: 'one duplicate reservation attempt (must block)',
          duplicateBlocked: dupBlocked, duplicateAttempted: dupAttempted, ...dup },
      ] };
  } finally { await pool.end().catch(() => {}); }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const data = await runPostgresBenchmark({ quick: process.argv.includes('--quick') });
  if (process.argv.includes('--write')) writeResultsSection('postgres', data);
  if (process.argv.includes('--json')) console.log(JSON.stringify(data, null, 2));
  else console.log(`postgres benchmark: ${data.status}${data.reason ? ' — ' + data.reason : ''} [${data.classification}]`);
}

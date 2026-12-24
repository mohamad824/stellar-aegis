// Multi-process race child: reserve one keyed payout, print outcome.
// Usage: AEGIS_PG_URL=... node pg-reserve-child.mjs <sender> <key>
import pg from 'pg';
import { PostgresGuardStore, AsyncDuplicateGuard } from '../../src/stores/postgres-store.mjs';
const [sender, key] = process.argv.slice(2);
const pool = new pg.Pool({ connectionString: process.env.AEGIS_PG_URL, max: 2 });
const guard = new AsyncDuplicateGuard(new PostgresGuardStore(pool));
const r = await guard.reserve(
  { sender, destination: 'G' + 'B'.repeat(55), asset: 'XLM',
    amount: '10.0000000', memo: 'm1', idempotencyKey: key },
  `child-${process.pid}`, { binding: { network: 'testnet' } });
console.log(JSON.stringify({ reserved: r.reserved, reservationId: r.reservationId ?? null }));
await pool.end();

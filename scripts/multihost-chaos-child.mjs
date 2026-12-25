// App-host child for scripts/multihost-chaos.mjs: one reserve attempt
// through the real PostgresGuardStore, one JSON line out, hard exit.
// Env: MH_URL (postgres URL, no secret: local trust), MH_KEY,
// MH_SYNC (remote_apply|local), MH_TIMEOUT_MS, MH_HOST (label).
import pg from 'pg';
import { PostgresGuardStore, AsyncDuplicateGuard } from '../src/stores/postgres-store.mjs';

const timeoutMs = Number(process.env.MH_TIMEOUT_MS || 15000);
const hard = setTimeout(() => {
  console.log(JSON.stringify({ host: process.env.MH_HOST || 'app',
    reserved: false, blocked: false, error: 'hard-timeout', ambiguous: true }));
  process.exit(0);
}, timeoutMs + 5000);
hard.unref?.();

const pool = new pg.Pool({
  connectionString: process.env.MH_URL, max: 2,
  connectionTimeoutMillis: Math.min(timeoutMs, 5000),
  query_timeout: timeoutMs,
  options: `-c synchronous_commit=${process.env.MH_SYNC || 'remote_apply'} ` +
    `-c statement_timeout=${timeoutMs} -c lock_timeout=${timeoutMs}`,
});
pool.on('error', () => {}); // partition kills idle conns; outcome is in JSON
try {
  const guard = new AsyncDuplicateGuard(new PostgresGuardStore(pool));
  const r = await guard.reserve(
    { sender: 'G' + 'A'.repeat(55), destination: 'G' + 'B'.repeat(55),
      asset: 'XLM', amount: '10.0000000', memo: 'multihost-chaos',
      idempotencyKey: process.env.MH_KEY },
    process.env.MH_HOST || 'app', { binding: { network: 'testnet' } });
  console.log(JSON.stringify({ host: process.env.MH_HOST || 'app',
    reserved: !!r.reserved, blocked: !!r.blocked,
    reservationId: r.reservationId ?? null }));
} catch (e) {
  // No ack received: outcome ambiguous if the commit may have landed.
  // Caller must retry with the SAME idempotency key, never a new key.
  console.log(JSON.stringify({ host: process.env.MH_HOST || 'app',
    reserved: false, blocked: false, ambiguous: true,
    error: String(e?.code || e?.message || e).slice(0, 200) }));
} finally {
  clearTimeout(hard);
  await pool.end().catch(() => {});
  process.exit(0);
}

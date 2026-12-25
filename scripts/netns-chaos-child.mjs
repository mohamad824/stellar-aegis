// App-host child for scripts/netns-multihost-chaos.mjs: one reserve
// attempt through the real PostgresGuardStore, presenting a fencing
// epoch (session GUC praesidium.epoch, enforced by a BEFORE INSERT
// trigger the harness installs), one JSON line out, hard exit.
// Env: MH_URL (postgres URL, no secret: local trust inside isolated
// network namespaces), MH_KEY, MH_SYNC (remote_apply|local),
// MH_TIMEOUT_MS, MH_HOST (label), MH_EPOCH (fencing token).
import pg from 'pg';
import { PostgresGuardStore, AsyncDuplicateGuard } from '../src/stores/postgres-store.mjs';

const timeoutMs = Number(process.env.MH_TIMEOUT_MS || 15000);
const epoch = process.env.MH_EPOCH || '1';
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
    `-c statement_timeout=${timeoutMs} -c lock_timeout=${timeoutMs} ` +
    `-c praesidium.epoch=${epoch}`,
});
pool.on('error', () => {}); // partition kills idle conns; outcome is in JSON
try {
  const guard = new AsyncDuplicateGuard(new PostgresGuardStore(pool));
  const r = await guard.reserve(
    { sender: 'G' + 'A'.repeat(55), destination: 'G' + 'B'.repeat(55),
      asset: 'XLM', amount: '10.0000000', memo: 'netns-multihost-chaos',
      idempotencyKey: process.env.MH_KEY },
    process.env.MH_HOST || 'app', { binding: { network: 'testnet' } });
  console.log(JSON.stringify({ host: process.env.MH_HOST || 'app',
    epoch: Number(epoch),
    reserved: !!r.reserved, blocked: !!r.blocked,
    reservationId: r.reservationId ?? null }));
} catch (e) {
  // No ack received: outcome ambiguous if the commit may have landed,
  // or rejected outright (fencing / read-only / partition reset).
  // Caller must retry with the SAME idempotency key, never a new key.
  console.log(JSON.stringify({ host: process.env.MH_HOST || 'app',
    epoch: Number(epoch),
    reserved: false, blocked: false, ambiguous: true,
    error: String(e?.message || e?.code || e).slice(0, 300) }));
} finally {
  clearTimeout(hard);
  await pool.end().catch(() => {});
  process.exit(0);
}

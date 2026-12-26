// Multi-instance failure tests (26 Dec 2026, Top5-gaps elimination).
// Scope per docs/MULTI-HOST-SECURITY-BOUNDARY.md: file-store tests
// prove one host/shared filesystem; the PostgreSQL variant proves
// one server when AEGIS_PG_URL is set (CI) and is an honest skip
// otherwise (hard failure under AEGIS_PG_REQUIRE=1), never a fake
// pass and never production multi-host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as S from '@stellar/stellar-sdk';
import { DuplicateGuard } from '../src/engines/guard.mjs';
import { FencingAuthority } from '../src/recovery-intelligence.mjs';

const acct = n => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, n));
const SRC = acct(71), DST = acct(72);
const payout = key => ({ sender: SRC, destination: DST, asset: 'XLM',
  amount: '5', memo: 'multi-instance', idempotencyKey: key });
const tmp = () => mkdtempSync(join(tmpdir(), 'praesidium-mi-'));

test('multi-instance: two instances, one shared store, exactly one winner', () => {
  const dir = tmp();
  try {
    const file = join(dir, 'guard.json');
    const a = new DuplicateGuard(file), b = new DuplicateGuard(file);
    const r1 = a.reserve(payout('k1'), 'instance-a');
    const r2 = b.reserve(payout('k1'), 'instance-b');
    assert.equal([r1, r2].filter(r => r.reserved).length, 1);
    const loser = r1.reserved ? r2 : r1;
    assert.equal(loser.blocked, true);
    assert.ok(loser.existing?.reservationId, 'loser sees the winning reservation');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('multi-instance: 8 processes race one key, exactly 1/8 wins', async () => {
  const dir = tmp();
  try {
    const file = join(dir, 'guard.json');
    const guardUrl = new URL('../src/engines/guard.mjs', import.meta.url).href;
    const script = `
      import { DuplicateGuard } from ${JSON.stringify(guardUrl)};
      const [file, src, dst, who] = process.argv.slice(1);
      const g = new DuplicateGuard(file);
      const r = g.reserve({ sender: src, destination: dst, asset: 'XLM',
        amount: '5', memo: 'multi-instance', idempotencyKey: 'race-1' }, who);
      console.log(JSON.stringify({ reserved: r.reserved === true, blocked: r.blocked === true }));`;
    const run = i => new Promise((resolve, reject) => {
      const p = spawn(process.execPath,
        ['--input-type=module', '-e', script, file, SRC, DST, `proc-${i}`],
        { encoding: 'utf8' });
      let out = '', err = '';
      p.stdout.on('data', d => { out += d; });
      p.stderr.on('data', d => { err += d; });
      p.on('error', reject);
      p.on('close', code => code === 0
        ? resolve(JSON.parse(out.trim()))
        : reject(new Error(`child ${code}: ${err}`)));
    });
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => run(i)));
    assert.equal(results.filter(r => r.reserved).length, 1,
      `exactly one winner, got ${JSON.stringify(results)}`);
    assert.equal(results.filter(r => r.blocked).length, 7);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('multi-instance: replay after restart still blocked (state survives)', () => {
  const dir = tmp();
  try {
    const file = join(dir, 'guard.json');
    const first = new DuplicateGuard(file).reserve(payout('k-restart'), 'before-crash');
    assert.equal(first.reserved, true);
    // Fresh instance = restarted process over the same store file.
    const replay = new DuplicateGuard(file).reserve(payout('k-restart'), 'after-restart');
    assert.equal(replay.reserved, false);
    assert.equal(replay.blocked, true);
    assert.equal(replay.existing.reservationId, first.reservationId);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('failover: fencing rejects stale primary, only current holder writes', () => {
  const auth = new FencingAuthority();
  const t1 = auth.issue('node-a');
  assert.equal(auth.validateWrite({ nodeId: 'node-a', token: t1 }).ok, true);
  // Failover: node-b takes over with a strictly higher token.
  const t2 = auth.issue('node-b');
  assert.ok(t2 > t1);
  assert.equal(auth.validateWrite({ nodeId: 'node-a', token: t1 }).ok, false,
    'stale primary write rejected after failover');
  assert.equal(auth.validateWrite({ nodeId: 'node-b', token: t1 }).ok, false,
    'current holder with an old token rejected');
  assert.equal(auth.validateWrite({ nodeId: 'node-b', token: t2 }).ok, true);
  // Fencing node-b out kills even its current token.
  auth.fence('node-b');
  assert.equal(auth.validateWrite({ nodeId: 'node-b', token: t2 }).ok, false);
});

test('failover: fencing restore never resurrects a fenced writer', () => {
  const auth = new FencingAuthority();
  const t1 = auth.issue('node-a');
  const staleSnap = auth.snapshot();
  auth.fence('node-a');
  const t2 = auth.issue('node-b');
  // Restoring the pre-fence snapshot must not unfence node-a.
  const restored = new FencingAuthority(auth.snapshot());
  const refused = restored.restore(staleSnap);
  assert.equal(refused.ok, false, 'stale snapshot restore refused');
  assert.match(refused.reason, /refusing/);
  assert.equal(restored.validateWrite({ nodeId: 'node-a', token: t1 }).ok, false);
  assert.equal(restored.validateWrite({ nodeId: 'node-b', token: t2 }).ok, true);
});

test('multi-instance PostgreSQL variant: real when AEGIS_PG_URL set, honest skip otherwise', async (t) => {
  const url = process.env.AEGIS_PG_URL;
  if (!url) {
    // Honest skip (hardening 9/10): previously this returned as a
    // PASS, inflating the pass count with a variant that never ran.
    // AEGIS_PG_REQUIRE=1 (CI) makes a missing URL a hard failure.
    if (process.env.AEGIS_PG_REQUIRE === '1')
      throw new Error('AEGIS_PG_REQUIRE=1 but AEGIS_PG_URL unset: multi-instance PG variant must run');
    t.skip('AEGIS_PG_URL unset (CI runs it against postgres:17 with AEGIS_PG_REQUIRE=1)');
    return;
  }
  const pg = (await import('pg')).default;
  const { PostgresGuardStore } = await import('../src/stores/postgres-store.mjs');
  const pool = new pg.Pool({ connectionString: url, max: 8 });
  try {
    const store = new PostgresGuardStore(pool);
    await store.init();
    const key = `mi-pg-${Date.now()}`;
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      store.reserve(payout(key), `pg-instance-${i}`)));
    assert.equal(results.filter(r => r.reserved).length, 1,
      'exactly one winner across PostgreSQL clients');
    assert.equal(results.filter(r => r.blocked).length, 7);
    await pool.query("DELETE FROM settleback_reservations WHERE record->>'memo' = 'multi-instance' AND idempotency_key = $1", [key]);
    console.log('MULTI-INSTANCE PG EXECUTED: exactly 1/8 winners');
  } finally { await pool.end(); }
});

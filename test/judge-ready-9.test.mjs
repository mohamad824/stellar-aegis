import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteChainStore } from '../src/hashchain-store.mjs';
import { concurrencyLadder, failureSimulation, benchmark, verifyRestoredRecords }
  from '../scripts/judge-ready-9.mjs';

test('judge-ready-9: concurrency ladder 1/8/32/100/200 exactly one winner', async () => {
  const rows = await concurrencyLadder();
  assert.deepEqual(rows.map(r => r.clients), [1, 8, 32, 100, 200]);
  for (const r of rows) assert.equal(r.winners, 1, JSON.stringify(r));
});

test('judge-ready-9: failure simulation backup/restore + disk-full fail-closed', () => {
  const s = failureSimulation();
  assert.ok(s.length >= 3);
  for (const row of s) {
    assert.equal(row.pass, true, JSON.stringify(row));
    assert.match(row.evidenceHash, /^[0-9a-f]{64}$/);
    assert.equal(row.duplicateSettlements, 0);
    assert.equal(row.lostAcknowledgedWrites, 0);
  }
});

test('judge-ready-9: benchmark reports percentiles and resources', () => {
  const b = benchmark(500);
  assert.ok(b.p50Ms <= b.p95Ms && b.p95Ms <= b.p99Ms);
  assert.ok(b.throughputPerSec > 0);
  assert.match(b.note, /not a production SLO/);
});

test('judge-ready-9: no manually-set PASS in failure scenarios', () => {
  const src = readFileSync(new URL('../scripts/judge-ready-9.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /pass:\s*true/);
  assert.doesNotMatch(src, /duplicateSettlements:\s*0,\s*lostAcknowledgedWrites:\s*0/);
  for (const row of failureSimulation())
    assert.match(row.environment, /in-process|simulation/);
});

test('judge-ready-9: tampered or truncated restore FAILS full-record verification', () => {
  const dir = mkdtempSync(join(tmpdir(), 'praesidium-restore-'));
  const store = new SqliteChainStore(join(dir, 'a.db'));
  const acked = [0, 1, 2].map(i => store.append('settlement',
    { txId: `t-${i}`, amount: '5' }, 3000 + i));
  const ok = verifyRestoredRecords(acked, store);
  assert.equal(ok.pass, true); assert.equal(ok.transactionCount, 3);
  // Tamper one payload directly in the DB: verification must fail.
  store.db.prepare("UPDATE aegis_chain SET payload=? WHERE idx=1")
    .run(JSON.stringify({ txId: 't-1', amount: '999' }));
  const tampered = verifyRestoredRecords(acked, store);
  assert.equal(tampered.pass, false);
  assert.ok(tampered.recordMismatches.includes(1));
  // Truncate: lost acknowledged write must be counted, not assumed zero.
  store.db.prepare('DELETE FROM aegis_chain WHERE idx=2').run();
  const truncated = verifyRestoredRecords(acked, store);
  assert.equal(truncated.pass, false);
  assert.equal(truncated.lostAcknowledgedWrites, 1);
  store.close();
});

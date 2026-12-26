import { test } from 'node:test';
import assert from 'node:assert/strict';
import { concurrencyLadder, failureSimulation, benchmark }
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

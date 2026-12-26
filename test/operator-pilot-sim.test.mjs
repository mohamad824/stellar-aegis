import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

test('operator pilot simulation measures duplicates and reconciliation', () => {
  const out = execFileSync(process.execPath,
    ['scripts/operator-pilot-sim.mjs', '--json'], { encoding: 'utf8' });
  const r = JSON.parse(out);
  assert.equal(r.label, 'SIMULATION');
  assert.equal(r.externalOperator, false);
  assert.equal(r.pilotOperatorCount, 0);
  assert.equal(r.customerFeedback, null);
  assert.equal(r.batch.rowsImported, 512);
  assert.equal(r.duplicatesPrevented, 12);
  assert.equal(r.reserved, 495);
  assert.equal(r.reconciliation.SETTLED_VERIFIED, 490);
  assert.equal(r.reconciliation.FAILED_ON_LEDGER, 2);
  assert.equal(r.reconciliation.MISSING_EVIDENCE, 3);
  assert.ok(r.timingMs.reconcile >= 0);
});

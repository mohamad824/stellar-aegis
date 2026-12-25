import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTop5Validation } from '../scripts/top5-validation.mjs';

test('top5 validation: 11 local scenarios pass, kinds labelled honestly', async () => {
  const r = await runTop5Validation({ fetchTestnet: false });
  assert.equal(r.summary.total, 12);
  const local = r.scenarios.filter(s => s.id !== 1);
  assert.ok(local.every(s => s.status === 'PASS'),
    JSON.stringify(local.filter(s => s.status !== 'PASS')));
  assert.equal(r.scenarios[0].kind, 'real-testnet-evidence');
  assert.equal(r.pilot, 0);
  assert.equal(r.independentReviewer, 0);
});

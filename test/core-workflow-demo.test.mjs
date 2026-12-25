import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCoreWorkflowDemo } from '../scripts/core-workflow-demo.mjs';

test('core workflow demo: five scenarios, simulated labeled', () => {
  const r = runCoreWorkflowDemo();
  assert.equal(r.label, 'SIMULATED');
  assert.equal(r.scenarios[0].policy, 'ALLOW');
  assert.equal(r.scenarios[0].authorizationConsumed, true);
  assert.equal(r.scenarios[1].reserved, false);
  assert.equal(r.scenarios[2].status, 'UNRESOLVED_UNKNOWN');
  assert.equal(r.scenarios[2].blindRetry, false);
  assert.equal(r.scenarios[3].status, 'SETTLED_VERIFIED');
  assert.equal(r.scenarios[3].receipt.settlement, 'VERIFIED');
  assert.equal(r.scenarios[4].receipt.integrity, 'INVALID');
});

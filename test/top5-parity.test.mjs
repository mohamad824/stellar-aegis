import test from 'node:test'; import assert from 'node:assert/strict';
import { appendEntry } from '../src/chain.mjs';
import { lifecycleTransition } from '../src/assurance.mjs';
// Identical vectors to rust/tests/top5_parity.rs
test('parity: chain hash vectors match Rust', () => {
  let c = appendEntry([], { type: 'audit', payload: { n: 1, ok: true, label: 'x' }, atMs: 1766534400000 });
  assert.equal(c[0].hash, '3843da0c5a258983047f39d4c2b3eb0f0a1b2964688d91ddb648d473d95b3f28');
  c = appendEntry(c, { type: 'audit', payload: { n: 2 }, atMs: 1766534401000 });
  assert.equal(c[1].hash, 'b19a90258f0528081705f50eecae4db3cb67986b682e2f30fd9c55dc17156f9c');
});
test('parity: lifecycle spot checks match Rust', () => {
  assert.equal(lifecycleTransition('DRAFT', 'VALIDATED').ok, true);
  assert.equal(lifecycleTransition('DRAFT', 'SETTLED').ok, false);
  assert.equal(lifecycleTransition('UNKNOWN', 'DRAFT').ok, false);
  assert.equal(lifecycleTransition('SETTLED', 'RECOVERY').ok, false);
  assert.equal(lifecycleTransition('UNKNOWN', 'RECOVERY').ok, true);
});

// Fase 8: committed 10-scenario testnet evidence structure (offline
// checks; hashes themselves are verified on Horizon/explorer links).
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyEvidence } from '../src/verifier.mjs';

const doc = JSON.parse(readFileSync(
  new URL('../docs/TESTNET-EVIDENCE-10.json', import.meta.url), 'utf8'));
const old = JSON.parse(readFileSync(
  new URL('../docs/TESTNET-EVIDENCE.json', import.meta.url), 'utf8'));

test('testnet-10: 10 labelled scenarios, real/simulation/fault separated', () => {
  assert.equal(doc.scenarios.length, 10);
  for (const s of doc.scenarios) assert.ok(s.kind, s.name);
  const kinds = doc.scenarios.map(s => s.kind).join(' | ');
  assert.match(kinds, /real testnet/);
  assert.match(kinds, /simulated/);
  assert.match(kinds, /fault-injection/);
  assert.doesNotMatch(kinds, /mock/);
  assert.equal(old.scenarios.length, 5); // old evidence untouched
});
test('testnet-10: every proven settlement reservation-bound with digest', () => {
  const proven = doc.scenarios.filter(s => s.settlementProven);
  assert.ok(proven.length >= 6);
  for (const s of proven) {
    assert.ok(s.binding.reservationId, s.name);
    assert.match(s.binding.evidenceDigest, /^[0-9a-f]{64}$/);
    assert.match(s.binding.hash, /^[0-9a-f]{64}$/);
    assert.ok(s.binding.ledger > 0);
    assert.ok(Number.isInteger(s.binding.operationIndex));
    assert.equal(s.binding.network, 'testnet');
    assert.match(s.binding.explorer, /stellar\.expert\/explorer\/testnet\/tx\//);
    assert.match(s.binding.horizon, /horizon-testnet\.stellar\.org\/transactions\//);
  }
  assert.equal(doc.summary.allSettlementsReservationBound, true);
});
test('testnet-10: chain + verifier VERIFIED, no legacy warning', () => {
  assert.equal(doc.chainVerification.ok, true);
  const r = verifyEvidence(doc, { network: 'testnet',
    expectedHead: doc.chainVerification.head });
  assert.equal(r.status, 'VERIFIED');
  assert.ok(!r.warnings.some(w => /without reservationId/.test(w)));
});
test('testnet-10: failure scenarios recorded honestly', () => {
  const byName = n => doc.scenarios.find(s => s.name.startsWith(n));
  assert.equal(byName('S3').verdict, 'WILL_FAIL');
  assert.equal(byName('S3').successful, false);
  assert.equal(byName('S4').duplicateRejected, true);
  assert.equal(byName('S5').fetchTimeoutOutcome, 'horizon_timeout');
  assert.equal(byName('S6').reissueRefusedWhileUnknown, true);
  assert.equal(byName('S7').stateAfterRestart, 'UNKNOWN');
  assert.equal(byName('S9').settled, false);
  assert.equal(byName('S9').stillReservedAfterForgery, true);
  assert.equal(byName('S10').winners, 1);
});

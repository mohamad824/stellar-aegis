// External payment-system adapter: generic record mapping with
// fail-closed status classification. Local adapter tests only — no
// external tenant exists (see docs/SETTLEBACK-EXTERNAL-INTEGRATION.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapExternalPaymentRecord, mapExternalPaymentRecords,
  classifyExternalStatus } from '../src/external-payment-adapter.mjs';

const DEST = 'G' + 'A'.repeat(55);
const HASH = 'cd'.repeat(32);
const SECRET = 'S' + 'A'.repeat(55);
const base = { external_id: 'pay-1', destination: DEST, amount: '25',
  asset: 'XLM', status: 'pending', tx_hash: null };

test('external adapter: maps record to recovery + reconcile inputs', () => {
  const m = mapExternalPaymentRecord({ ...base, status: 'success',
    tx_hash: HASH });
  assert.equal(m.externalId, 'pay-1');
  assert.equal(m.recoveryInput.idempotencyKey, 'pay-1');
  assert.equal(m.recoveryInput.hash, HASH);
  assert.equal(m.recoveryInput.expectedDestination, DEST);
  assert.equal(m.reconcileInput.destination, DEST);
  assert.equal(m.reconcileInput.txHash, HASH);
  assert.equal(m.classification.state, 'CONFIRMED');
  assert.equal(m.classification.requiresLedgerVerification, true);
  assert.equal(m.custody, 'none');
  assert.equal(m.signed, false);
  assert.equal(m.submitted, false);
});

test('external adapter: success without tx_hash is UNKNOWN, not paid', () => {
  const m = mapExternalPaymentRecord({ ...base, status: 'paid' });
  assert.equal(m.classification.state, 'UNKNOWN');
  assert.equal(m.classification.decision, 'HOLD');
  assert.equal(m.classification.safeToRetry, false);
});

test('external adapter: ambiguous statuses are UNKNOWN fail-closed', () => {
  for (const status of ['pending', 'submitted', 'processing', 'in_flight',
    'queued', 'unknown', '', 'vendor_weird_state', null, undefined]) {
    const c = classifyExternalStatus(status, HASH);
    assert.equal(c.state, 'UNKNOWN', String(status));
    assert.equal(c.decision, 'HOLD');
    assert.equal(c.safeToRetry, false);
  }
});

test('external adapter: explicit failure is FAILED, diagnose first', () => {
  for (const status of ['failed', 'rejected', 'canceled', 'returned']) {
    const c = classifyExternalStatus(status, HASH);
    assert.equal(c.state, 'FAILED', status);
    assert.equal(c.decision, 'DIAGNOSE_BEFORE_REISSUE');
    assert.equal(c.safeToRetry, false);
  }
});

test('external adapter: duplicate external_id in a batch is refused', () => {
  assert.throws(() => mapExternalPaymentRecords([base, { ...base }]),
    /duplicate external_id "pay-1" refused/);
  const ok = mapExternalPaymentRecords(
    [base, { ...base, external_id: 'pay-2' }]);
  assert.equal(ok.length, 2);
});

test('external adapter: invalid destination/amount/asset/hash refused', () => {
  assert.throws(() => mapExternalPaymentRecord(
    { ...base, destination: 'not-an-address' }), /invalid Stellar address/);
  assert.throws(() => mapExternalPaymentRecord(
    { ...base, amount: '-5' }), /invalid amount/);
  assert.throws(() => mapExternalPaymentRecord(
    { ...base, amount: '1.12345678' }), /invalid amount/);
  assert.throws(() => mapExternalPaymentRecord(
    { ...base, asset: 'USDC:notissuer' }), /invalid asset/);
  assert.throws(() => mapExternalPaymentRecord(
    { ...base, tx_hash: 'xyz' }), /invalid transaction hash/);
  assert.throws(() => mapExternalPaymentRecord(
    { ...base, external_id: '' }), /external_id is required/);
});

test('external adapter: secret key anywhere is refused', () => {
  assert.throws(() => mapExternalPaymentRecord(
    { ...base, destination: SECRET }), /secret key refused/);
  assert.throws(() => mapExternalPaymentRecord(
    { ...base, external_id: SECRET }), /secret key refused/);
});

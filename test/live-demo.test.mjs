import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LiveIdempotencyRegistry, validateLivePayment, classifyLiveUnknown }
  from '../src/live-demo.mjs';

const acct = (balances, exists = true) => ({ exists, balances });
const xlm = balance => ({ asset_type: 'native', balance: String(balance) });
const issued = (balance, extra = {}) => ({ asset_type: 'credit_alphanum4',
  asset_code: 'PRST', asset_issuer: 'GISSUER', balance: String(balance),
  limit: '1000', is_authorized: true, ...extra });

test('live registry: duplicate and conflict rejected, release needs proof', () => {
  const r = new LiveIdempotencyRegistry();
  assert.equal(r.reserve('k1', 'fp1').ok, true);
  assert.equal(r.reserve('k1', 'fp1').reason, 'duplicate_idempotency_key');
  assert.equal(r.reserve('k1', 'fp2').reason, 'idempotency_key_conflict');
  assert.equal(r.releaseAfterProof('k1', null).ok, false);
  assert.equal(r.releaseAfterProof('k1', { kind: 'timeout' }).ok, false);
  assert.equal(r.releaseAfterProof('k1', { kind: 'gate_refused_not_submitted' }).ok, true);
  assert.equal(r.reserve('k1', 'fp1').ok, true);
  assert.equal(r.settle('k1', 'abc').state, 'SETTLED');
});

test('live validation: GO, missing trustline WILL_FAIL, missing evidence UNVERIFIED', () => {
  const sender = acct([xlm(100), issued(50)]);
  assert.equal(validateLivePayment({ senderAccount: sender,
    destAccount: acct([xlm(10)]), amount: '5' }).verdict, 'GO');
  const noTrust = validateLivePayment({ senderAccount: sender,
    destAccount: acct([xlm(10)]), assetCode: 'PRST', assetIssuer: 'GISSUER', amount: '10' });
  assert.equal(noTrust.verdict, 'WILL_FAIL');
  assert.ok(noTrust.codes.includes('op_no_trust'));
  assert.equal(validateLivePayment({ senderAccount: null,
    destAccount: acct([xlm(1)]), amount: '1' }).verdict, 'UNVERIFIED');
  assert.ok(validateLivePayment({ senderAccount: acct([xlm(1)]),
    destAccount: acct([xlm(1)]), amount: '999' }).codes.includes('op_underfunded'));
});

test('live UNKNOWN never safe to retry', () => {
  assert.equal(classifyLiveUnknown({ submitted: true, lookup: 'error' }).safeToRetry, false);
  assert.equal(classifyLiveUnknown({ submitted: true, lookup: 'not_found' }).state, 'UNKNOWN');
  assert.equal(classifyLiveUnknown({ submitted: true, lookup: 'found_successful' }).state, 'CONFIRMED');
});

test('live.html: Freighter + disposable paths, testnet-only, pilot 0 labelled', () => {
  const html = readFileSync(new URL('../live.html', import.meta.url), 'utf8');
  for (const needle of ['Freighter', 'disposable', 'Test SDF Network ; September 2015',
    'friendbot', 'UNKNOWN', 'pilot 0', 'stellar.expert/explorer/testnet']) {
    assert.ok(html.includes(needle), `live.html missing: ${needle}`);
  }
  assert.ok(!html.includes('Public Global Stellar Network'),
    'live demo must never offer mainnet signing');
});

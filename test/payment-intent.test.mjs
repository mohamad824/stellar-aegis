import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { generateOperatorKeyPair } from '../src/operator-auth.mjs';
import { issuePaymentIntent, verifyPaymentIntent, IntentReplayRegistry,
  verifySettlementForIntent } from '../src/payment-intent.mjs';
import { verifyBundle } from '../scripts/verify-receipt-standalone.mjs';

const kp = generateOperatorKeyPair();
const fields = { sender: 'G' + 'A'.repeat(55), destination: 'G' + 'B'.repeat(55),
  assetCode: 'USDC', assetIssuer: 'G' + 'C'.repeat(55), amount: '10.0000000',
  network: 'testnet', expiresAt: new Date(Date.now() + 3600e3).toISOString(),
  idempotencyKey: 'idem-1' };
const signed = issuePaymentIntent(fields, kp.privateKeyPem);
const opts = { trustedPublicKeyHex: kp.publicKeyHex };
const pay = { ...fields };

test('intent binding: exact payment passes', () =>
  assert.equal(verifyPaymentIntent(signed, pay, opts).ok, true));
for (const [name, mut, reason] of [
  ['altered amount', { amount: '10.0000001' }, 'AMOUNT_SUBSTITUTION'],
  ['altered destination', { destination: 'G' + 'D'.repeat(55) }, 'DESTINATION_SUBSTITUTION'],
  ['altered issuer', { assetIssuer: 'G' + 'E'.repeat(55) }, 'ASSET_SUBSTITUTION'],
  ['wrong network', { network: 'public' }, 'NETWORK_MISMATCH'],
  ['wrong sender', { sender: 'G' + 'F'.repeat(55) }, 'SENDER_SUBSTITUTION'],
]) test(`intent binding: ${name} rejected`, () =>
  assert.equal(verifyPaymentIntent(signed, { ...pay, ...mut }, opts).reason, reason));
test('intent binding: expired rejected', () => {
  const s = issuePaymentIntent({ ...fields,
    expiresAt: new Date(Date.now() - 1e3).toISOString() }, kp.privateKeyPem);
  assert.equal(verifyPaymentIntent(s, pay, opts).reason, 'INTENT_EXPIRED'); });
test('intent binding: invalid signature rejected', () => {
  const bad = structuredClone(signed);
  bad.intent.amount = '999';
  assert.equal(verifyPaymentIntent(bad, { ...pay, amount: '999' }, opts).ok, false); });
test('intent binding: revoked key rejected', () =>
  assert.equal(verifyPaymentIntent(signed, pay,
    { ...opts, revokedKeyIds: [signed.signature.keyId] }).reason, 'SIGNING_KEY_REVOKED'));
test('intent binding: replay + concurrent consume one winner', async () => {
  const reg = new IntentReplayRegistry();
  const results = await Promise.all(Array.from({ length: 32 },
    async () => reg.consume(signed.intent.intentId)));
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(reg.consume(signed.intent.intentId).reason, 'INTENT_REPLAYED'); });

test('settlement states: unavailable evidence is INCONCLUSIVE, never VERIFIED', async () => {
  const r = await verifySettlementForIntent(signed, 'ab'.repeat(32),
    { fetchFn: async () => { throw new Error('network down'); } });
  assert.equal(r.state, 'INCONCLUSIVE'); });

const sha256 = s => createHash('sha256').update(s).digest('hex');
const canonical = v => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v && typeof v === 'object'
    ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
    : JSON.stringify(v);
function bundle() {
  const data = [{ intentId: signed.intent.intentId, event: 'AUTHORIZED' },
    { intentId: signed.intent.intentId, event: 'SETTLED' }];
  let prev = 'GENESIS';
  const records = data.map((d, seq) => { const r = { seq, data: d, prevHash: prev,
    hash: sha256(`${prev}\n${canonical(d)}`) }; prev = r.hash; return r; });
  return { trustedPublicKeyHex: kp.publicKeyHex, revokedKeyIds: [],
    signedIntent: signed, records,
    settlement: { state: 'VERIFIED', txHash: 'ab'.repeat(32), ledger: 6443840 } };
}
test('standalone verifier: valid bundle PASS', () =>
  assert.equal(verifyBundle(bundle()).result, 'PASS'));
test('standalone verifier: tampered record FAIL', () => {
  const b = bundle(); b.records[1].data.event = 'FORGED';
  assert.equal(verifyBundle(b).result, 'FAIL'); });
test('standalone verifier: reordered records FAIL', () => {
  const b = bundle(); b.records.reverse();
  assert.equal(verifyBundle(b).result, 'FAIL'); });
test('standalone verifier: missing settlement INCONCLUSIVE', () => {
  const b = bundle(); b.settlement = null;
  assert.equal(verifyBundle(b).result, 'INCONCLUSIVE'); });

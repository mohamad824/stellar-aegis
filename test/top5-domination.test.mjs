import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePayoutCsv, classifyOperatorBatch, samplePayoutCsv,
  signWebhookPayload, verifyWebhookSignature, deliverWebhook } from '../src/operator.mjs';
import { mppChallengeToPreflight, mppReceiptToRecovery } from '../src/integrations.mjs';

const DEST = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
test('CSV: quoted commas, CRLF, required columns enforced', () => {
  const rows = parsePayoutCsv(`id,destination,amount,asset,memo,idempotency_key\r\n1,${DEST},1.5,XLM,"salary, jan",k1\r\n`);
  assert.equal(rows[0].memo, 'salary, jan');
  assert.equal(rows[0].idempotencyKey, 'k1');
  assert.throws(() => parsePayoutCsv('destination\nx'), /missing required column amount/);
  assert.throws(() => parsePayoutCsv(`destination,amount\n${DEST},"1`), /unterminated/);
});
test('operator batch: SAFE/WARNING/BLOCKED/UNVERIFIED explainable', () => {
  const rows = parsePayoutCsv([
    'id,destination,amount,asset,issuer,memo,idempotency_key',
    `a,${DEST},1,XLM,,m,ka`,
    `b,${DEST},20000,XLM,,m,kb`,
    `c,${DEST},1,XLM,,m,ka`,
    `d,${DEST},1,USDC,${DEST},m,kd`,
    `e,not-an-address,1,XLM,,m,ke`,
  ].join('\n'));
  const r = classifyOperatorBatch(rows);
  assert.deepEqual(r.rows.map(x => x.riskClass),
    ['SAFE', 'WARNING', 'BLOCKED', 'UNVERIFIED', 'BLOCKED']);
  assert.equal(r.summary.BLOCKED, 2);
  assert.ok(r.rows[2].findings[0].rule === 'DUPLICATE_REQUEST');
  assert.ok(r.rows.every(x => x.findings.every(f => f.rule && f.timestamp && f.confidence)));
  assert.equal(r.rows[3].signable, false);
});
test('sample dataset: 100 rows parse and classify', () => {
  const r = classifyOperatorBatch(parsePayoutCsv(samplePayoutCsv(100)));
  assert.equal(r.total, 100);
  assert.equal(r.summary.SAFE, 100);
  assert.equal(r.duplicateRecipients[0].count, 100);
});
test('webhook: HMAC verify, replay window, bounded retry', async () => {
  const body = '{"type":"settled"}', ts = 1700000000;
  const sig = signWebhookPayload(body, 's3cret', ts);
  assert.equal(verifyWebhookSignature(body, 's3cret', ts, sig, { nowSec: ts + 10 }), true);
  assert.equal(verifyWebhookSignature(body, 's3cret', ts, sig, { nowSec: ts + 9999 }), false);
  assert.equal(verifyWebhookSignature(body + 'x', 's3cret', ts, sig, { nowSec: ts }), false);
  let calls = 0;
  const ok = await deliverWebhook({ url: 'https://example.invalid/hook',
    event: { type: 'settled' }, secret: 's3cret', sleep: async () => {},
    fetchImpl: async () => (++calls < 3 ? { ok: false, status: 503 } : { ok: true, status: 200 }) });
  assert.deepEqual([ok.delivered, ok.attempts], [true, 3]);
  const bad = await deliverWebhook({ url: 'https://example.invalid/hook',
    event: {}, secret: 's3cret', sleep: async () => {},
    fetchImpl: async () => ({ ok: false, status: 400 }) });
  assert.equal(bad.delivered, false);
  await assert.rejects(() => deliverWebhook({ url: 'http://x', event: {}, secret: 's' }), /https/);
});
test('MPP adapter: challenge mapping, unknown receipt never blind-retry', () => {
  const p = mppChallengeToPreflight({ recipient: DEST, amount: '2', challengeId: 'c1' });
  assert.equal(p.destination, DEST); assert.equal(p.idempotencyKey, 'c1');
  assert.equal(mppReceiptToRecovery({ status: 'pending' }).status, 'unknown');
  assert.match(mppReceiptToRecovery({}).action, /never blind-retry/);
});

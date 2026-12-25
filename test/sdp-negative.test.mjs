// SDP negative tests (LOCAL fixtures, simulated SDP/Horizon HTTP):
// every case must fail closed — exit 1, directIntegrationClaim
// false, named problem. No real SDP tenant is contacted here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { createSdpAdapter, classifySdpOutcome } from '../src/ecosystem.mjs';

const run = promisify(execFile);
const HASH = 'b39c8a7417170bceb92d8ca52a28583f35fba8d62af8f8d8af2bc249fece05c5';
const DEST = 'GDCTVA3CBOPSETEULVFSBMXJHA7ERNMIRHETGA2WMGBOT4I4WEF2TTR4';
const base = {
  id: 'pay-1', amount: '1.0000000', status: 'SUCCESS',
  stellar_transaction_id: HASH, asset: { code: 'XLM', issuer: '' },
  receiver_wallet: { stellar_address: DEST },
  sender_address: 'GBZILATDK5HBD2PLPPBCUTCT4GUL7HWYFQQNBFYQ742TANYJB63I7TEF',
  external_payment_id: 'ext-1',
};
const json = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};
async function serve(handler) {
  const srv = createServer(handler);
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, url: `http://127.0.0.1:${srv.address().port}` };
}
const horizonOk = (amount = '1.0000000', to = DEST) => (req, res) =>
  req.url.includes('/operations')
    ? json(res, 200, { _embedded: { records: [{ type: 'payment', to,
        amount, asset_type: 'native' }] } })
    : json(res, 200, { successful: true, ledger: 6434451, hash: HASH });

async function smoke(payments, horizonHandler = horizonOk(), env = {}) {
  const sdp = await serve((req, res) => json(res, 200, { data: payments }));
  const horizon = await serve(horizonHandler);
  try {
    const r = await run(process.execPath, ['scripts/sdp-live-smoke.mjs'],
      { env: { ...process.env, SDP_BASE_URL: sdp.url,
        SDP_HORIZON_URL: horizon.url, ...env } })
      .then(x => ({ code: 0, stdout: x.stdout }),
        e => ({ code: e.code, stdout: e.stdout || '' }));
    return { ...r, out: JSON.parse(r.stdout) };
  } finally { sdp.srv.close(); horizon.srv.close(); }
}
const failsClosed = (r, pattern) => {
  assert.equal(r.code, 1, r.stdout);
  assert.equal(r.out.directIntegrationClaim, false);
  assert.match(r.out.problems.join(' '), pattern);
};

test('SDP negative: invalid recipient fails closed', async () => {
  const p = { ...base, receiver_wallet: { stellar_address: 'not-a-key' } };
  failsClosed(await smoke([p]), /invalid recipient/);
});

test('SDP negative: duplicate instruction (id + external id) fails closed', async () => {
  failsClosed(await smoke([base, { ...base }]), /duplicate payment id/);
  const dupExt = { ...base, id: 'pay-2' };
  failsClosed(await smoke([base, dupExt]), /duplicate external_payment_id/);
});

test('SDP negative: delayed confirmation (Horizon 404) fails closed', async () => {
  failsClosed(await smoke([base], (req, res) => json(res, 404, {})),
    /cannot confirm/);
  // Non-terminal SDP states are never safe to retry blindly.
  for (const status of ['DRAFT', 'READY', 'PENDING', 'PAUSED'])
    assert.equal(classifySdpOutcome({ status }).safeToRetry, false);
});

test('SDP negative: SUCCESS without transaction hash is unverified', async () => {
  const p = { ...base, stellar_transaction_id: '' };
  failsClosed(await smoke([p]), /without valid stellar_transaction_id/);
  assert.equal(classifySdpOutcome(p).outcome, 'UNVERIFIED');
});

test('SDP negative: incorrect ledger amount fails closed', async () => {
  failsClosed(await smoke([base], horizonOk('2.0000000')),
    /ledger operation mismatch/);
  const badAmount = { ...base, amount: '1.00000001' }; // 8 decimals
  failsClosed(await smoke([badAmount]), /invalid amount/);
});

test('SDP negative: conflicting payment status fails closed', async () => {
  failsClosed(await smoke([base, { ...base, status: 'FAILED' }]),
    /conflicting status/);
  assert.equal(classifySdpOutcome({ status: 'WEIRD' }).outcome, 'UNVERIFIED');
});

test('SDP negative: network timeout fails closed, never hangs', async () => {
  const slow = await serve(() => { /* never respond */ });
  try {
    const r = await run(process.execPath, ['scripts/sdp-live-smoke.mjs'],
      { env: { ...process.env, SDP_BASE_URL: slow.url, SDP_TIMEOUT_MS: '300' } })
      .then(x => ({ code: 0, stdout: x.stdout }),
        e => ({ code: e.code, stdout: e.stdout || '' }));
    assert.equal(r.code, 1);
    assert.match(r.stdout, /timed out/);
  } finally { slow.srv.closeAllConnections?.(); slow.srv.close(); }
});

test('SDP adapter: second identical instruction gets no authorization', () => {
  const policy = { version: 'v1', networkAllowlist: ['testnet'] };
  const adapter = createSdpAdapter({ policy });
  const first = adapter.receiveInstruction(base, {});
  const second = adapter.receiveInstruction(base, {});
  assert.equal(first.reservation.reserved, true);
  assert.equal(second.reservation.reserved, false);
  assert.equal(second.authorization.issued, false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';

const run = promisify(execFile);
const HASH = 'b39c8a7417170bceb92d8ca52a28583f35fba8d62af8f8d8af2bc249fece05c5';
const payment = {
  id: 'e05a8adb-3ef7-4719-a9d9-82a2ae8cbcdf', amount: '1.0000000',
  status: 'SUCCESS', stellar_transaction_id: HASH,
  asset: { code: 'XLM', issuer: '' },
  receiver_wallet: { stellar_address: 'GDCTVA3CBOPSETEULVFSBMXJHA7ERNMIRHETGA2WMGBOT4I4WEF2TTR4' },
  sender_address: 'GBZILATDK5HBD2PLPPBCUTCT4GUL7HWYFQQNBFYQ742TANYJB63I7TEF',
  external_payment_id: 'praesidium-sdp-live-1',
};

async function serve(handler) {
  const srv = createServer(handler);
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, url: `http://127.0.0.1:${srv.address().port}` };
}
const json = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};
async function smoke(env) {
  try {
    const { stdout } = await run(process.execPath,
      ['scripts/sdp-live-smoke.mjs'], { env: { ...process.env, ...env } });
    return { code: 0, stdout };
  } catch (e) {
    return { code: e.code, stdout: e.stdout || '' };
  }
}

test('sdp smoke without SDP_BASE_URL is NOT RUN, never a fabricated pass', async () => {
  const env = { ...process.env };
  delete env.SDP_BASE_URL;
  const r = await smoke(env);
  assert.equal(r.code, 2);
  assert.match(r.stdout, /NOT RUN/);
});

test('sdp smoke maps a live SDP payment and verifies its hash on Horizon', async () => {
  const sdp = await serve((req, res) => json(res, 200, { data: [payment] }));
  const horizon = await serve((req, res) => req.url.includes('/operations')
    ? json(res, 200, { _embedded: { records: [{ type: 'payment',
        to: payment.receiver_wallet.stellar_address, amount: '1.0000000',
        asset_type: 'native' }] } })
    : json(res, 200, { successful: true, ledger: 6434451, hash: HASH }));
  try {
    const r = await smoke({ SDP_BASE_URL: sdp.url, SDP_HORIZON_URL: horizon.url });
    assert.equal(r.code, 0, r.stdout);
    const out = JSON.parse(r.stdout);
    assert.equal(out.mapped, 1);
    assert.equal(out.ledgerVerified, 1);
    assert.equal(out.ledgerChecks[0].ledger, 6434451);
    assert.equal(out.directIntegrationClaim, true);
  } finally { sdp.srv.close(); horizon.srv.close(); }
});

test('sdp smoke fails closed when Horizon cannot confirm an SDP SUCCESS', async () => {
  const sdp = await serve((req, res) => json(res, 200, { data: [payment] }));
  const horizon = await serve((req, res) => json(res, 404, { title: 'not found' }));
  try {
    const r = await smoke({ SDP_BASE_URL: sdp.url, SDP_HORIZON_URL: horizon.url });
    assert.equal(r.code, 1);
    const out = JSON.parse(r.stdout);
    assert.equal(out.ledgerVerified, 0);
    assert.equal(out.directIntegrationClaim, false);
  } finally { sdp.srv.close(); horizon.srv.close(); }
});

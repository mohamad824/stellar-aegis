// Negative auth: every way authentication can be absent, malformed,
// coerced, or bypassed must fail closed — at construction for a bad
// apiKey, with 401 for a bad header, before body parsing on the wire.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRestHandler, createAegisServer, validateApiKey, assertRestExposure }
  from '../src/rest.mjs';

const KEY = 'test-key-0123456789'; // gitleaks:allow — test fixture, not a credential
const route = { method: 'POST', path: '/v1/reconcile', body: { expected: [] } };

test('apiKey present-but-invalid throws instead of disabling auth', () => {
  for (const bad of ['', '   ', 12345, 0, false, {}, [], ' padded '])
    assert.throws(() => createRestHandler({ apiKey: bad }), /apiKey/,
      JSON.stringify(bad));
  assert.throws(() => createAegisServer({ apiKey: '' }), /apiKey/);
  assert.equal(validateApiKey(null), null);
  assert.equal(validateApiKey(undefined), null);
  assert.equal(validateApiKey(KEY), KEY);
});

test('auth off only when explicitly omitted; health stays open', async () => {
  const open = createRestHandler();
  assert.equal((await open(route)).status, 200);
  const gated = createRestHandler({ apiKey: KEY });
  assert.equal((await gated({ method: 'GET', path: '/health' })).status, 200);
  assert.equal((await gated(route)).status, 401);
});

test('negative headers: missing/wrong scheme/array/non-string/extra space', async () => {
  const h = createRestHandler({ apiKey: KEY });
  const bad = [
    undefined, '', KEY, `bearer${KEY}`, `Basic ${KEY}`,
    `Bearer  ${KEY}`, `Bearer ${KEY} `, `Bearer ${KEY}x`,
    `Bearer ${KEY.slice(0, -1)}`, [`Bearer ${KEY}`], 12345,
    `Bearer ${KEY}\nBearer ${KEY}`,
  ];
  for (const authorization of bad) {
    const r = await h({ ...route, headers: { authorization } });
    assert.equal(r.status, 401, JSON.stringify(authorization));
    assert.equal(r.body.code, 'UNAUTHORIZED');
    assert.ok(!JSON.stringify(r.body).includes(KEY));
  }
  // Token smuggled in body/query-shaped fields does not authenticate.
  const smuggled = await h({ ...route,
    body: { expected: [], apiKey: KEY, authorization: `Bearer ${KEY}` },
    headers: {} });
  assert.equal(smuggled.status, 401);
  // Unknown routes do not leak existence to unauthenticated callers.
  assert.equal((await h({ method: 'POST', path: '/v1/nope', headers: {} })).status, 401);
  assert.equal((await h({ method: 'GET', path: '/v1/validate', headers: {} })).status, 401);
});

test('correct bearer passes; scheme case-insensitive, token byte-exact', async () => {
  const h = createRestHandler({ apiKey: KEY });
  for (const authorization of [`Bearer ${KEY}`, `bearer ${KEY}`, `BEARER ${KEY}`])
    assert.equal((await h({ ...route, headers: { authorization } })).status, 200);
  assert.equal((await h({ ...route,
    headers: { Authorization: `Bearer ${KEY}` } })).status, 200);
  assert.equal((await h({ ...route,
    headers: { authorization: `Bearer ${KEY.toUpperCase()}` } })).status, 401);
});

test('wire: 401 before body parse, www-authenticate, byte-accurate cap', async () => {
  const server = createAegisServer({ apiKey: KEY, maxBodyBytes: 64 });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // Malformed + oversized body, no auth: 401, not 400/413.
    const unauth = await fetch(`${base}/v1/reconcile`, { method: 'POST',
      body: 'x'.repeat(5000) });
    assert.equal(unauth.status, 401);
    assert.match(unauth.headers.get('www-authenticate') || '', /Bearer/);
    // Authenticated oversized multibyte body: cap counts bytes.
    const big = await fetch(`${base}/v1/reconcile`, { method: 'POST',
      headers: { authorization: `Bearer ${KEY}`,
        'content-type': 'application/json' },
      body: JSON.stringify({ expected: [], pad: 'é'.repeat(40) }) });
    assert.equal(big.status, 413);
    const ok = await fetch(`${base}/v1/reconcile`, { method: 'POST',
      headers: { authorization: `Bearer ${KEY}`,
        'content-type': 'application/json' },
      body: JSON.stringify({ expected: [] }) });
    assert.equal(ok.status, 200);
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
  } finally {
    await new Promise(r => server.close(r));
  }
  assert.throws(() => createAegisServer({ maxBodyBytes: 0 }), /maxBodyBytes/);
  assert.throws(() => createAegisServer({ maxBodyBytes: 1.5 }), /maxBodyBytes/);
});

test('exposure guard: non-loopback bind without apiKey refused', () => {
  // Independent adversarial finding 25 Dec 2026: HOST=0.0.0.0 with no
  // AEGIS_API_KEY started unauthenticated state-changing routes.
  for (const host of ['0.0.0.0', '::', '192.168.1.10', 'example.com', ''])
    assert.throws(() => assertRestExposure(host, null), /non-loopback/, host);
  for (const host of ['127.0.0.1', '127.5.0.9', '::1', '[::1]', 'localhost'])
    assert.equal(assertRestExposure(host, null).loopback, true, host);
  assert.equal(assertRestExposure('0.0.0.0', KEY).authenticated, true);
  assert.throws(() => assertRestExposure('0.0.0.0', ''), /apiKey/);
});

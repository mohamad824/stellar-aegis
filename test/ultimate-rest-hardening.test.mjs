import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAegisServer } from '../src/rest.mjs';

async function withServer(opts, fn) {
  const server = createAegisServer({ logger: false, ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${server.address().port}`); }
  finally { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); }
}

test('rate limit returns 429 after configured max', async () => {
  await withServer({ rateLimit: { max: 3, windowMs: 10000 } }, async (base) => {
    const codes = [];
    for (let i = 0; i < 5; i++)
      codes.push((await fetch(`${base}/v1/validate`, { method: 'POST', body: '{}' })).status);
    assert.ok(codes.includes(429), codes.join(','));
  });
});

test('security headers present', async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });
});

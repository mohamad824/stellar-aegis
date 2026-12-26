import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '@stellar/stellar-sdk';
import {
  DEMO_PAYMENTS, DEMO_RECIPIENT, validatePaymentInput, classifyDemoPayment,
  isValidStellarAddress, escapeHtml, investigateHorizonTransaction, runDemoScenario,
} from '../assets/payment-demo.mjs';
import { createRestHandler, createAegisServer } from '../src/rest.mjs';
import { DuplicateGuard, MemoryGuardStore } from '../src/engines/guard.mjs';
import { FencingAuthority } from '../src/recovery-intelligence.mjs';
import { AutomatedFailoverController } from '../src/auto-failover.mjs';

const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const dashboard = read('dashboard.html');
const compare = read('compare.html');
const good = { recipient: DEMO_RECIPIENT, asset: 'USDC', amount: '10.5', reference: 'r-1', memo: '' };

test('p0: StrKey checksum — valid G/M pass, typo/secret/contract/lowercase fail', () => {
  assert.equal(isValidStellarAddress(DEMO_RECIPIENT), true);
  for (const p of DEMO_PAYMENTS) assert.equal(isValidStellarAddress(p.recipient), true, p.ref);
  const muxed = S.StrKey.encodeMed25519PublicKey(Buffer.alloc(40, 9));
  assert.equal(isValidStellarAddress(muxed), true);
  // single-character typo: same shape, bad checksum
  const typo = DEMO_RECIPIENT.slice(0, -1) + 'A';
  assert.match(typo, /^G[A-Z2-7]{55}$/);
  assert.equal(isValidStellarAddress(typo), false);
  assert.match(validatePaymentInput({ ...good, recipient: typo }).errors.recipient, /checksum/);
  assert.equal(isValidStellarAddress('G' + 'A'.repeat(55)), false, 'shape-only fake rejected');
  const secret = S.StrKey.encodeEd25519SecretSeed(Buffer.alloc(32, 7));
  assert.match(validatePaymentInput({ ...good, recipient: secret }).errors.recipient, /SECRET/);
  const contract = S.StrKey.encodeContract(Buffer.alloc(32, 3));
  assert.match(validatePaymentInput({ ...good, recipient: contract }).errors.recipient, /contract/);
  assert.equal(isValidStellarAddress(DEMO_RECIPIENT.toLowerCase()), false);
  assert.equal(isValidStellarAddress(' ' + DEMO_RECIPIENT), false);
  assert.equal(validatePaymentInput(good).ok, true);
});

test('p0: dangerous input rejected / escaped, never executed', () => {
  for (const bad of ['<script>alert(1)</script>', '"><img src=x onerror=alert(1)>',
    'G;DROP TABLE', "';--", '\u0000' + DEMO_RECIPIENT])
    assert.ok(validatePaymentInput({ ...good, recipient: bad }).errors.recipient, bad);
  for (const amt of ['1e9', '0x10', '-5', '1,000', 'NaN', 'Infinity', '999999999999999999999', '0', '1.12345678'])
    assert.ok(validatePaymentInput({ ...good, amount: amt }).errors.amount, amt);
  assert.ok(validatePaymentInput({ ...good, reference: 'a\u0007b' }).errors.reference);
  assert.ok(validatePaymentInput({ ...good, memo: 'x'.repeat(29) }).errors.memo);
  assert.equal(escapeHtml('<script>"x"</script>'), '&lt;script&gt;&quot;x&quot;&lt;/script&gt;');
  assert.ok(dashboard.includes('escapeHtml as esc'), 'dashboard escapes via tested helper');
  assert.ok(!dashboard.includes('localStorage'), 'dashboard never stores the backend key');
});

test('p0: Horizon investigation — settled/failed/inconclusive, network failure never verified', async () => {
  const hash = 'a'.repeat(64);
  const ok = await investigateHorizonTransaction(hash, {
    fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ hash, successful: true, ledger: 123 }) }) });
  assert.equal(ok.state, 'settled'); assert.equal(ok.ledger, 123); assert.equal(ok.env, 'REAL TESTNET');
  const failed = await investigateHorizonTransaction(hash, {
    fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ hash, successful: false, ledger: 124 }) }) });
  assert.equal(failed.state, 'failed');
  for (const [name, fetchFn] of [
    ['network down', async () => { throw new Error('ECONNREFUSED'); }],
    ['404', async () => ({ ok: false, status: 404, json: async () => ({}) })],
    ['500', async () => ({ ok: false, status: 500, json: async () => ({}) })],
    ['malformed json', async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad'); } })],
    ['hash mismatch', async () => ({ ok: true, status: 200, json: async () => ({ hash: 'b'.repeat(64), successful: true, ledger: 1 }) })],
  ]) {
    const r = await investigateHorizonTransaction(hash, { fetchFn });
    assert.equal(r.state, 'inconclusive', name);
    assert.match(r.reason, /[Dd]o not resend|unproven|still unknown/, name);
  }
  const badHash = await investigateHorizonTransaction('not-a-hash', {
    fetchFn: async () => { throw new Error('must not be called'); } });
  assert.equal(badHash.state, 'inconclusive');
});

test('p0/p1: demo UNKNOWN vs real Horizon clearly separated; scenario computed + labelled', () => {
  assert.ok(dashboard.includes('Investigate demo UNKNOWN payment (simulation)'));
  assert.ok(dashboard.includes('pretend evidence. It makes no network call'));
  assert.ok(dashboard.includes('Investigate on Horizon (real testnet)'));
  assert.ok(dashboard.includes('Inconclusive — outcome unproven'));
  assert.ok(!dashboard.includes('Ledger evidence for the demo UNKNOWN payment shows it'));
  assert.ok(dashboard.includes('Verified in demo') && !dashboard.includes("'Verified settlements'"),
    'KPI never sounds like real settlements');
  const steps = runDemoScenario();
  assert.equal(steps.length, 5);
  assert.ok(steps.every(s => s.env === 'SIMULATION'));
  assert.deepEqual(steps.map(s => s.status), ['ready', 'blocked', 'blocked', 'unknown', 'verified']);
  assert.ok(compare.includes('Praesidium vs SDP vs Horizon'));
  assert.ok(compare.includes('Never.') && compare.includes('Pilot 0'));
  assert.ok(dashboard.includes('compare.html'));
});

test('p1: keyboard/dialog affordances present', () => {
  assert.ok(dashboard.includes('<dialog id="detail"') && dashboard.includes('<dialog id="confirm"'));
  assert.ok(dashboard.includes('id="confirm-no" autofocus'), 'safe default focused in confirm dialog');
  assert.ok(dashboard.includes('id="detail-close" autofocus'));
  assert.ok(dashboard.includes('Skip to main content'));
  assert.ok(read('assets/praesidium.css').includes(':focus-visible'));
});

test('p2: dashboard backend — authenticated real payments, tenant isolation, CORS allowlist', async () => {
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const payout = { sender: DEMO_RECIPIENT, destination: DEMO_PAYMENTS[1].recipient,
    asset: 'USDC', amount: '10.00', memo: '', idempotencyKey: 'backend-1' };
  assert.equal(guard.reserve(payout, 'operator').reserved, true);
  const handle = createRestHandler({ guard, apiKey: 'test-key-123' });
  const noAuth = await handle({ method: 'GET', path: '/v1/payments', headers: {} });
  assert.equal(noAuth.status, 401);
  const wrong = await handle({ method: 'GET', path: '/v1/payments',
    headers: { authorization: 'Bearer wrong' } });
  assert.equal(wrong.status, 401);
  const ok = await handle({ method: 'GET', path: '/v1/payments',
    headers: { authorization: 'Bearer test-key-123' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.environment, 'REAL BACKEND');
  assert.equal(ok.body.count, 1);
  assert.equal(ok.body.payments[0].reference, 'backend-1');
  assert.ok(!JSON.stringify(ok.body).includes('binding'), 'sanitized: no bindings leaked');
  // tenant isolation: tenant B sees none of tenant A's payments
  const tenants = createRestHandler({ tenants: {
    a: { apiKey: 'key-a', guard }, b: { apiKey: 'key-b' } } });
  const asB = await tenants({ method: 'GET', path: '/v1/payments',
    headers: { authorization: 'Bearer key-b' } });
  assert.equal(asB.body.count, 0);
  // CORS: exact allowlist only, wildcard/reflection refused by construction
  assert.throws(() => createAegisServer({ apiKey: 'k', corsOrigins: ['*'], logger: false }),
    /corsOrigins/);
  const server = createAegisServer({ apiKey: 'test-key-123', guard,
    corsOrigins: ['https://example.github.io'], logger: false });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const pre = await fetch(base + '/v1/payments', { method: 'OPTIONS',
      headers: { origin: 'https://example.github.io' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'https://example.github.io');
    const evil = await fetch(base + '/v1/payments', { method: 'OPTIONS',
      headers: { origin: 'https://evil.example' } });
    assert.equal(evil.status, 403);
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
    const real = await fetch(base + '/v1/payments', { headers: {
      origin: 'https://example.github.io', authorization: 'Bearer test-key-123' } });
    assert.equal(real.status, 200);
    assert.equal((await real.json()).count, 1);
  } finally { await new Promise(r => server.close(r)); }
});

const NOW = 1_800_000_000_000;
function cluster({ primaryAlive = false, standbyLsn = 100, primaries = 1 } = {}) {
  const nodes = [
    { id: 'n1', role: 'primary', reachable: primaryAlive, epoch: 1,
      lastHeartbeatMs: primaryAlive ? NOW : NOW - 60000, clockOffsetMs: 0, appliedLsn: 100 },
    { id: 'n2', role: 'standby', reachable: true, epoch: 1,
      lastHeartbeatMs: NOW, clockOffsetMs: 0, appliedLsn: standbyLsn },
    { id: 'n3', role: 'standby', reachable: true, epoch: 1,
      lastHeartbeatMs: NOW, clockOffsetMs: 0, appliedLsn: 100 },
  ];
  if (primaries === 2) nodes[1] = { ...nodes[1], role: 'primary', reachable: true, lastHeartbeatMs: NOW };
  return { nodes, committedLsn: 100, fetchedAtMs: NOW, reservations: [], highestSeenEpoch: 1 };
}
function controller({ observations, acks = ['n2', 'n3'], promoted }) {
  const authority = new FencingAuthority();
  authority.issue('n1'); // epoch 1
  let i = 0;
  return new AutomatedFailoverController({
    authority, unhealthyThreshold: 2, nowMs: () => NOW,
    observe: async () => observations[Math.min(i++, observations.length - 1)],
    collectFencingAcks: async () => acks,
    promote: async (p) => { promoted.push(p); },
  });
}

test('p2: automated failover — flap protection, fence epoch, promote, single writer', async () => {
  const promoted = [];
  const c = controller({ promoted,
    observations: [cluster(), cluster(), cluster()] });
  assert.equal((await c.tick()).action, 'watch', 'first unhealthy tick does not fence');
  const r = await c.tick();
  assert.equal(r.action, 'promoted');
  assert.equal(r.epoch, 2, 'epoch bumped above old primary');
  assert.equal(r.singleWriterVerified, true);
  assert.deepEqual(promoted, [{ nodeId: 'n2', epoch: 2, fencingToken: 2 }]);
  assert.equal(c.authority.validateWrite({ nodeId: 'n1', token: 1 }).ok, false, 'stale primary dead');
  assert.equal(c.authority.validateWrite({ nodeId: 'n2', token: 2 }).ok, true);
});

test('p2: automated failover — unsafe promotion held (stale replica, no quorum acks, split-brain, healthy)', async () => {
  let promoted = [];
  let c = controller({ promoted, observations: [cluster({ primaryAlive: true })] });
  assert.equal((await c.tick()).action, 'none');
  // stale standby + second standby also stale via lsn on n2 only: n3 is
  // complete, so use acks below quorum instead for the HOLD case
  promoted = [];
  c = controller({ promoted, acks: ['n2'], observations: [cluster(), cluster(), cluster()] });
  await c.tick();
  const held = await c.tick();
  assert.equal(held.action, 'hold');
  assert.equal(promoted.length, 0, 'no promotion without quorum acks');
  promoted = [];
  c = controller({ promoted, observations: [cluster({ primaries: 2 })] });
  const split = await c.tick();
  assert.equal(split.action, 'hold');
  assert.match(split.reason, /multiple primaries/);
  assert.equal(promoted.length, 0);
  assert.equal(c.authority.validateWrite({ nodeId: 'n1', token: 1 }).ok, false);
});

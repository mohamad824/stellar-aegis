// Final security/reliability remediation (26 Dec 2026): dashboard
// XSS via untrusted backend count/fields, API-key transport rules
// (HTTPS remote, HTTP loopback only), G/M address UX, and failover
// safety (stale epoch, quorum, callback failure, split-brain,
// repeated promotion). Every assertion is on actual results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '@stellar/stellar-sdk';
import {
  DEMO_RECIPIENT, validateBackendUrl, renderBackendPaymentsHtml,
  validatePaymentInput, isValidStellarAddress,
} from '../assets/payment-demo.mjs';
import { AutomatedFailoverController } from '../src/auto-failover.mjs';
import { FencingAuthority } from '../src/recovery-intelligence.mjs';

const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const dashboard = read('dashboard.html');
const index = read('index.html');
const PAYLOAD = '<img src=x onerror="alert(1)"><script>alert(2)</script>';

test('xss: backend count must be a safe integer — string/float/negative/huge rejected', () => {
  for (const count of [PAYLOAD, '3', 1.5, -1, NaN, Infinity, 2 ** 53, null, undefined, {}, []])
    assert.equal(renderBackendPaymentsHtml({ ok: true, count, payments: [] }), null, String(count));
  assert.match(renderBackendPaymentsHtml({ ok: true, count: 0, payments: [] }), /0 real reservation/);
  assert.match(renderBackendPaymentsHtml({ ok: true, count: 7, payments: [] }), /7 real reservation/);
});

test('xss: every backend payment field is escaped, malformed shapes rejected', () => {
  const html = renderBackendPaymentsHtml({ ok: true, count: 1, payments: [{
    reference: PAYLOAD, destination: PAYLOAD, amount: PAYLOAD, asset: PAYLOAD,
    status: PAYLOAD, reservedAt: PAYLOAD, hash: PAYLOAD }] });
  assert.ok(!html.includes('<img'), 'no raw img tag');
  assert.ok(!html.includes('<script>'), 'no raw script tag');
  assert.ok(!html.includes('onerror="'), 'no raw event handler');
  assert.ok(html.includes('&lt;img'), 'payload present only escaped');
  for (const bad of [null, 'x', { ok: false, count: 0, payments: [] },
    { ok: true, count: 0, payments: 'x' }, { ok: true, count: 0, payments: [null] },
    { ok: true, count: 0, payments: ['x'] }, { ok: true, count: 0, payments: [[]] }])
    assert.equal(renderBackendPaymentsHtml(bad), null);
  // non-string hash must not crash or render raw
  const h2 = renderBackendPaymentsHtml({ ok: true, count: 1, payments: [{ hash: { toString: () => PAYLOAD } }] });
  assert.ok(!h2.includes('<img'));
});

test('xss: dashboard/index render paths carry no unescaped interpolation of external values', () => {
  assert.ok(!dashboard.includes('${data.count}'), 'raw data.count gone');
  assert.ok(dashboard.includes('renderBackendPaymentsHtml(data)'));
  assert.ok(!index.includes('<code>${check.head}</code>'), 'index head escaped');
  assert.ok(!index.includes('${s.ledger'), 'index ledger escaped');
  assert.ok(index.includes("test(String(s.explorer"), 'explorer href https-only');
});

test('api-key transport: HTTPS remote ok, HTTP loopback only, credentials/malformed refused', () => {
  for (const ok of ['https://ops.example.com', 'https://ops.example.com:8443/base/',
    'http://127.0.0.1:8787', 'http://localhost:8787', 'http://127.5.0.9:8787', 'http://[::1]:8787'])
    assert.equal(validateBackendUrl(ok).ok, true, ok);
  for (const bad of ['http://ops.example.com', 'http://192.168.1.10:8787',
    'http://10.0.0.5', 'http://localhost.evil.com', 'http://127.0.0.1.evil.com',
    'ftp://ops.example.com', 'javascript:alert(1)', 'data:text/html,x',
    'https://user:pass@ops.example.com', 'http://user@localhost:8787',
    '', 'not a url', '//ops.example.com', 'https://', null, undefined, 42])
    assert.equal(validateBackendUrl(bad).ok, false, String(bad));
  // refusal happens before fetch in the page, key never persisted/logged
  const connect = dashboard.slice(dashboard.indexOf('backend-connect'));
  assert.ok(connect.indexOf('validateBackendUrl') < connect.indexOf('fetch('),
    'URL validated before any fetch');
  assert.ok(!dashboard.includes('localStorage') && !dashboard.includes('sessionStorage'));
  assert.ok(dashboard.includes("$('backend-key').value = '';"), 'disconnect clears key');
  assert.ok(!/console\.(log|info|warn|error)/.test(dashboard), 'key never logged');
});

test('ux: G (56) and muxed M (69) both accepted and hint says so', () => {
  const muxed = S.StrKey.encodeMed25519PublicKey(Buffer.alloc(40, 9));
  assert.equal(muxed.length, 69);
  assert.equal(isValidStellarAddress(DEMO_RECIPIENT), true);
  assert.equal(isValidStellarAddress(muxed), true);
  assert.equal(validatePaymentInput({ recipient: muxed, asset: 'USDC', amount: '1', reference: 'r' }).ok, true);
  assert.match(dashboard, /G… \(56 characters\) or muxed M… \(69 characters\)/);
  assert.match(dashboard, /placeholder="G… or M…"/);
  const secret = S.StrKey.encodeEd25519SecretSeed(Buffer.alloc(32, 7));
  assert.match(validatePaymentInput({ recipient: secret, asset: 'USDC', amount: '1', reference: 'r' })
    .errors.recipient, /G… \(56 characters\) or muxed M… \(69 characters\)/);
});

// --- Failover safety ------------------------------------------------
const NOW = 1_800_000_000_000;
function cluster({ primaryAlive = false, primaries = 1, highestSeenEpoch = 1 } = {}) {
  const nodes = [
    { id: 'n1', role: 'primary', reachable: primaryAlive, epoch: 1,
      lastHeartbeatMs: primaryAlive ? NOW : NOW - 60000, clockOffsetMs: 0, appliedLsn: 100 },
    { id: 'n2', role: 'standby', reachable: true, epoch: 1,
      lastHeartbeatMs: NOW, clockOffsetMs: 0, appliedLsn: 100 },
    { id: 'n3', role: 'standby', reachable: true, epoch: 1,
      lastHeartbeatMs: NOW, clockOffsetMs: 0, appliedLsn: 100 },
  ];
  if (primaries === 2) nodes[1] = { ...nodes[1], role: 'primary', reachable: true, lastHeartbeatMs: NOW };
  return { nodes, committedLsn: 100, fetchedAtMs: NOW, reservations: [], highestSeenEpoch };
}
function make({ observations, acks = ['n2', 'n3'], promoted = [], fail = {} }) {
  const authority = new FencingAuthority();
  authority.issue('n1');
  let i = 0;
  const c = new AutomatedFailoverController({
    authority, unhealthyThreshold: 2, nowMs: () => NOW,
    observe: async () => { if (fail.observe) throw new Error('observe down');
      return observations[Math.min(i++, observations.length - 1)]; },
    collectFencingAcks: async () => { if (fail.acks) throw new Error('acks down'); return acks; },
    promote: async (p) => { if (fail.promote) throw new Error('promote down'); promoted.push(p); },
  });
  return { c, promoted, authority };
}

test('failover: stale epoch (cluster saw higher) holds, never promotes', async () => {
  const { c, promoted } = make({ observations: [cluster({ highestSeenEpoch: 99 })] });
  await c.tick();
  const r = await c.tick();
  assert.equal(r.action, 'hold');
  assert.equal(promoted.length, 0);
});

test('failover: quorum shortfall holds; callback failures hold, never unsafe promote', async () => {
  let { c, promoted } = make({ observations: [cluster()], acks: ['n2'] });
  await c.tick();
  assert.equal((await c.tick()).action, 'hold', 'acks below quorum');
  assert.equal(promoted.length, 0);
  ({ c, promoted } = make({ observations: [cluster()], fail: { acks: true } }));
  await c.tick();
  assert.equal((await c.tick()).action, 'hold', 'ack collection failure');
  assert.equal(promoted.length, 0);
  ({ c, promoted } = make({ observations: [cluster()], fail: { promote: true } }));
  await c.tick();
  const r = await c.tick();
  assert.equal(r.action, 'hold', 'promote callback failure');
  assert.equal(promoted.length, 0);
  ({ c, promoted } = make({ observations: [cluster()], fail: { observe: true } }));
  assert.equal((await c.tick()).action, 'hold', 'observation failure never promotes blind');
  assert.equal(promoted.length, 0);
});

test('failover: split-brain fences all claimants, promotes nobody; repeated ticks promote once', async () => {
  const { c, promoted, authority } = make({ observations: [cluster({ primaries: 2 })] });
  const r = await c.tick();
  assert.equal(r.action, 'hold');
  assert.equal(promoted.length, 0);
  assert.equal(authority.validateWrite({ nodeId: 'n1', token: 1 }).ok, false);
  assert.equal(authority.validateWrite({ nodeId: 'n2', token: 1 }).ok, false);

  const m = make({ observations: [cluster(), cluster(),
    cluster({ primaryAlive: true }), cluster({ primaryAlive: true })] });
  await m.c.tick();
  assert.equal((await m.c.tick()).action, 'promoted');
  // Repeated ticks after promotion: healthy primary, no second promotion.
  assert.equal((await m.c.tick()).action, 'none');
  assert.equal((await m.c.tick()).action, 'none');
  assert.equal(m.promoted.length, 1, 'exactly one promotion');
});

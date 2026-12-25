// P1 regression suite (25 Dec 2026): dual Horizon corroboration,
// shared signing-burn registry, REST tenant isolation + per-tenant
// rate limit, idempotency enforcement. Operator-run, mock sources.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DuplicateGuard, MemoryGuardStore, reservePlan }
  from '../src/engines/guard.mjs';
import { buildUnsigned, verifyBeforeSigning } from '../src/engines/planner.mjs';
import { fetchDualLedgerEvidence, settleWithDualLedgerProof }
  from '../src/dual-horizon.mjs';
import { FileSigningBurnRegistry, MemorySigningBurnRegistry }
  from '../src/shared-registry.mjs';
import { consumeSigningAuthorization } from '../src/signing-gate.mjs';
import { FileApprovalReplayRegistry } from '../src/persistent-recovery.mjs';
import { createRestHandler, createAegisServer, validateTenants,
  assertRestExposure } from '../src/rest.mjs';

const acct = n => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, n));
const SRC = acct(41), DST = acct(42);
const NOW = 1_800_000_000_000;
const HASH = 'a'.repeat(64);
let n = 0;

// ---------- P1-1 dual Horizon ----------
const horizonTx = (over = {}) => ({ hash: HASH, successful: true, ledger: 777,
  source_account: SRC, memo: 'm1', memo_type: 'text', operation_count: 1,
  created_at: new Date(NOW - 60_000).toISOString(), ...over });
const horizonOp = (over = {}) => ({ type: 'payment', source_account: SRC,
  to: DST, asset_type: 'native', amount: '10.0000000', ...over });
const fakeFetch = (tx, ops = [horizonOp()]) => async url => ({
  ok: true, status: 200,
  json: async () => url.includes('/operations')
    ? { _embedded: { records: ops }, _links: {} } : tx });
const sources = (fetchA, fetchB) => [
  { name: 'horizon-a', baseUrl: 'https://horizon-a.example', fetchFn: fetchA },
  { name: 'horizon-b', baseUrl: 'https://horizon-b.example', fetchFn: fetchB }];
const reservedGuard = () => {
  const g = new DuplicateGuard(new MemoryGuardStore());
  const r = g.reserve({ sender: SRC, destination: DST, asset: 'XLM',
    amount: '10.0000000', memo: 'm1', idempotencyKey: `dual-${++n}` },
    'op', { ttlMs: null, binding: { network: 'testnet' } });
  assert.equal(r.reserved, true, r.detail);
  return { g, id: r.reservationId };
};

test('P1-1 dual Horizon: two agreeing independent sources settle', async () => {
  const { g, id } = reservedGuard();
  const r = await settleWithDualLedgerProof(g, id, HASH,
    { network: 'testnet', nowMs: NOW,
      sources: sources(fakeFetch(horizonTx()), fakeFetch(horizonTx())) });
  assert.equal(r.settled, true, JSON.stringify(r));
  assert.equal(r.label, 'DUAL_SOURCE_AGREE');
  assert.equal(r.sources.length, 2);
  assert.equal(g.getReservation(id).status, 'settled');
});

test('P1-1 dual Horizon: amount disagreement is UNKNOWN/UNVERIFIED, never picks favourable source', async () => {
  const { g, id } = reservedGuard();
  const r = await settleWithDualLedgerProof(g, id, HASH,
    { network: 'testnet', nowMs: NOW,
      sources: sources(fakeFetch(horizonTx()),
        fakeFetch(horizonTx(), [horizonOp({ amount: '10.0000001' })])) });
  assert.equal(r.settled, false);
  assert.equal(r.outcome, 'source_disagreement');
  assert.equal(r.state, 'UNKNOWN');
  assert.equal(r.verified, false);
  assert.equal(g.getReservation(id).status, 'reserved'); // untouched
  const direct = await fetchDualLedgerEvidence(HASH,
    { network: 'testnet', nowMs: NOW,
      sources: sources(fakeFetch(horizonTx({ ledger: 777 })),
        fakeFetch(horizonTx({ ledger: 778 }))) });
  assert.equal(direct.outcome, 'source_disagreement');
  assert.deepEqual(direct.differingFields, ['ledger']);
});

test('P1-1 dual Horizon: found vs not_found disagreement; both-404 agreement is not proof', async () => {
  const notFound = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const split = await fetchDualLedgerEvidence(HASH,
    { network: 'testnet', nowMs: NOW,
      sources: sources(fakeFetch(horizonTx()), notFound) });
  assert.equal(split.ok, false);
  assert.equal(split.outcome, 'source_disagreement');
  assert.equal(split.state, 'UNKNOWN');
  const both = await fetchDualLedgerEvidence(HASH,
    { network: 'testnet', nowMs: NOW, sources: sources(notFound, notFound) });
  assert.equal(both.ok, false);
  assert.equal(both.outcome, 'not_found');
  assert.equal(both.label, 'DUAL_SOURCE_AGREE');
});

test('P1-1 dual Horizon: one source timeout = labelled UNKNOWN, no single-source fallback', async () => {
  const { g, id } = reservedGuard();
  const hang = async () => { const e = new Error('t');
    e.name = 'TimeoutError'; e.code = 'horizon_timeout'; throw e; };
  const r = await settleWithDualLedgerProof(g, id, HASH,
    { network: 'testnet', nowMs: NOW,
      sources: sources(fakeFetch(horizonTx()), hang) });
  assert.equal(r.settled, false);
  assert.equal(r.outcome, 'source_unavailable');
  assert.match(r.detail, /HORIZON_UNAVAILABLE_STALE/);
  assert.equal(g.getReservation(id).status, 'reserved');
});

test('P1-1 dual Horizon: single source / same origin / plaintext base refused before fetching', async () => {
  let calls = 0;
  const counting = async () => { calls++; throw new Error('must not fetch'); };
  const single = await fetchDualLedgerEvidence(HASH, { network: 'testnet',
    sources: [{ name: 'only', baseUrl: 'https://horizon-a.example', fetchFn: counting }] });
  assert.equal(single.outcome, 'invalid_sources');
  const sameOrigin = await fetchDualLedgerEvidence(HASH, { network: 'testnet',
    sources: [
      { name: 'a', baseUrl: 'https://horizon-a.example', fetchFn: counting },
      { name: 'b', baseUrl: 'https://horizon-a.example/other', fetchFn: counting }] });
  assert.equal(sameOrigin.outcome, 'invalid_sources');
  assert.equal(calls, 0);
  const plain = await fetchDualLedgerEvidence(HASH, { network: 'testnet',
    sources: sources(fakeFetch(horizonTx()), fakeFetch(horizonTx()))
      .map((s, i) => i ? { ...s, baseUrl: 'http://horizon-b.example' } : s) });
  assert.equal(plain.ok, false);
  assert.equal(plain.outcome, 'source_unavailable'); // invalid base, fail-closed
});

// ---------- P1-2 shared signing-burn registry ----------
const tmpFile = name => join(mkdtempSync(join(tmpdir(), 'praesidium-p1-')), name);

test('P1-2 burn registry: two instances over one file see each other; conflict refused', () => {
  const file = tmpFile('burn.json');
  const a = new FileSigningBurnRegistry({ file });
  const b = new FileSigningBurnRegistry({ file });
  assert.equal(a.burn('Public|abc'), true);
  assert.equal(b.has('Public|abc'), true);   // B sees A's burn live
  assert.equal(b.burn('Public|abc'), false); // conflict = refuse
  assert.equal(b.burn('Public|def'), true);
  assert.equal(a.has('Public|def'), true);   // and vice versa, no overwrite
  assert.deepEqual(a.export().sort(), ['Public|abc', 'Public|def']);
  const mem = new MemorySigningBurnRegistry();
  assert.equal(mem.burn('k'), true);
  assert.equal(mem.burn('k'), false);
});

test('P1-2 burn registry: burn in a child process blocks this process', () => {
  const file = tmpFile('burn.json');
  const mod = new URL('../src/shared-registry.mjs', import.meta.url).href;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { FileSigningBurnRegistry } from ${JSON.stringify(mod)};
     const r = new FileSigningBurnRegistry({ file: process.argv[1] });
     console.log(r.burn(process.argv[2]));`, file, 'Public|child-burned'],
    { encoding: 'utf8' });
  assert.match(out, /true/);
  const here = new FileSigningBurnRegistry({ file });
  assert.equal(here.burn('Public|child-burned'), false);
});

function gatePassingPlan() {
  const seq = String(5000 + (++n) * 10);
  const plan = { memo: 'salary', networkPassphrase: S.Networks.PUBLIC,
    steps: [{ step: 1, action: 'sender_reissues_payments', signer: SRC,
      sequenceUsed: seq,
      xdr: buildUnsigned({ source: SRC, sequence: seq, memo: 'salary',
        networkPassphrase: S.Networks.PUBLIC,
        operations: [S.Operation.payment({ destination: DST,
          asset: S.Asset.native(), amount: '5' })] }),
      payments: [{ destination: DST, asset: 'XLM', amount: '5',
        memo: 'salary', sender: SRC, idempotencyKey: `burn-${n}` }] }] };
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const res = reservePlan(plan, guard, 'op');
  assert.equal(res.reserved, true, res.detail);
  const states = {
    [SRC]: { exists: true, xlm: 100, balances: {}, trustlines: {}, subentryCount: 1 },
    [DST]: { exists: true, xlm: 10, balances: {}, trustlines: {}, subentryCount: 1 } };
  const gate = verifyBeforeSigning(plan, { guard,
    reservationIds: res.reservationIds,
    currentSequences: { [SRC]: seq }, states });
  assert.equal(gate.ok, true, JSON.stringify(gate.errors ?? gate));
  return { plan, gate };
}

test('P1-2 consume: envelope pre-burned in shared registry (other instance) is refused', () => {
  const { plan, gate } = gatePassingPlan();
  const file = tmpFile('burn.json');
  const other = new FileSigningBurnRegistry({ file });
  const mine = new FileSigningBurnRegistry({ file });
  // Another signer instance burns this exact envelope first.
  const xdrHash = gate.authorization.steps[0].xdrHash;
  assert.equal(other.burn(`${S.Networks.PUBLIC}|${xdrHash}`), true);
  const refused = consumeSigningAuthorization(gate,
    { xdr: plan.steps[0].xdr, burnRegistry: mine });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /shared signing-burn registry/);
});

test('P1-2 consume: shared burn recorded on success; registry failure fails closed', () => {
  const okCase = gatePassingPlan();
  const file = tmpFile('burn.json');
  const registry = new FileSigningBurnRegistry({ file });
  const consumed = consumeSigningAuthorization(okCase.gate,
    { xdr: okCase.plan.steps[0].xdr, burnRegistry: registry });
  assert.equal(consumed.ok, true, consumed.reason);
  assert.equal(consumed.burnScope, 'shared-registry');
  assert.equal(registry.export().length, 1);
  const failCase = gatePassingPlan();
  const broken = { burn() { throw new Error('lock timeout'); } };
  const refused = consumeSigningAuthorization(failCase.gate,
    { xdr: failCase.plan.steps[0].xdr, burnRegistry: broken });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /fail-closed/);
  const malformed = consumeSigningAuthorization(gatePassingPlan().gate,
    { xdr: 'AAAA', burnRegistry: {} });
  assert.equal(malformed.ok, false);
});

test('P1-2 approval registry extended: live instances share burns, no overwrite', () => {
  const file = tmpFile('approvals.json');
  const a = new FileApprovalReplayRegistry({ file });
  const b = new FileApprovalReplayRegistry({ file });
  assert.equal(a.record({ approverId: 'alice', nonce: 'n1' }), true);
  assert.equal(b.has({ approverId: 'alice', nonce: 'n1' }), true);
  assert.equal(b.record({ approverId: 'alice', nonce: 'n1' }), false);
  assert.equal(b.record({ approverId: 'bob', nonce: 'n2' }), true);
  assert.equal(a.record({ approverId: 'carol', nonce: 'n3' }), true);
  assert.deepEqual(a.export(), ['alice:n1', 'bob:n2', 'carol:n3']);
});

// ---------- P1-3/P1-4 REST tenants, rate limit, idempotency ----------
const restPlan = (key, amount = '5') => {
  const seq = '7000';
  return { memo: 'salary', networkPassphrase: S.Networks.PUBLIC,
    steps: [{ step: 1, action: 'sender_reissues_payments', signer: SRC,
      sequenceUsed: seq,
      xdr: buildUnsigned({ source: SRC, sequence: seq, memo: 'salary',
        networkPassphrase: S.Networks.PUBLIC,
        operations: [S.Operation.payment({ destination: DST,
          asset: S.Asset.native(), amount })] }),
      payments: [{ destination: DST, asset: 'XLM', amount, memo: 'salary',
        sender: SRC, idempotencyKey: key }] }] };
};
const restStates = {
  [SRC]: { exists: true, xlm: 100, balances: {}, trustlines: {}, subentryCount: 1 },
  [DST]: { exists: true, xlm: 10, balances: {}, trustlines: {}, subentryCount: 1 } };
const bearer = key => ({ authorization: `Bearer ${key}` });

test('P1-3 tenant isolation: same plan reserves per tenant; cross-tenant reservation unusable at gate', async () => {
  const handle = createRestHandler({ tenants: {
    alpha: { apiKey: 'alpha-key-1' }, beta: { apiKey: 'beta-key-1' } } });
  const plan = restPlan(`tenant-${++n}`);
  const a = await handle({ method: 'POST', path: '/v1/reserve',
    headers: { ...bearer('alpha-key-1'), 'idempotency-key': 'a-1' },
    body: { plan } });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  // Beta reserves the identical plan: alpha's state is invisible.
  const b = await handle({ method: 'POST', path: '/v1/reserve',
    headers: { ...bearer('beta-key-1'), 'idempotency-key': 'b-1' },
    body: { plan } });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  // Alpha's gate with alpha's reservation: READY.
  const gateA = await handle({ method: 'POST', path: '/v1/gate',
    headers: bearer('alpha-key-1'),
    body: { plan, reservationIds: a.body.reservationIds,
      currentSequences: { [SRC]: '7000' }, states: restStates } });
  assert.equal(gateA.body.label, 'READY FOR HUMAN SIGNING',
    JSON.stringify(gateA.body.gate?.errors));
  // Beta presenting alpha's reservation id: not READY (unknown there).
  const gateB = await handle({ method: 'POST', path: '/v1/gate',
    headers: bearer('beta-key-1'),
    body: { plan, reservationIds: a.body.reservationIds,
      currentSequences: { [SRC]: '7000' }, states: restStates } });
  assert.equal(gateB.body.ok, false);
  assert.equal(gateB.body.label, 'DRAFT — DO NOT SIGN');
  // Wrong key, and claimed-tenant mismatch, both fail closed.
  assert.equal((await handle({ method: 'POST', path: '/v1/gate',
    headers: bearer('gamma-key'), body: { plan } })).status, 401);
  const mismatch = await handle({ method: 'POST', path: '/v1/gate',
    headers: { ...bearer('alpha-key-1'), 'x-tenant-id': 'beta' },
    body: { plan } });
  assert.equal(mismatch.status, 403);
  assert.equal(mismatch.body.code, 'TENANT_MISMATCH');
});

test('P1-3 tenant config fails closed: shared key, shared guard, apiKey+tenants, empty', () => {
  assert.throws(() => validateTenants({
    a: { apiKey: 'same' }, b: { apiKey: 'same' } }), /share one API key/);
  assert.throws(() => validateTenants({}), /non-empty/);
  assert.throws(() => validateTenants({ a: {} }), /apiKey is required/);
  assert.throws(() => createRestHandler({ apiKey: 'k',
    tenants: { a: { apiKey: 'a-key' } } }), /mutually exclusive/);
  assert.throws(() => createRestHandler({
    guard: new DuplicateGuard(new MemoryGuardStore()),
    tenants: { a: { apiKey: 'a-key' } } }), /isolation/);
  assert.equal(assertRestExposure('0.0.0.0', null,
    { a: { apiKey: 'a-key' } }).authenticated, true);
  assert.throws(() => assertRestExposure('0.0.0.0', null), /non-loopback/);
});

test('P1-3 per-tenant rate limit: burst tenant gets labelled 429, other tenant unaffected', async () => {
  let now = 1_000_000;
  const handle = createRestHandler({ nowMs: () => now, tenants: {
    alpha: { apiKey: 'alpha-key-1', rateLimit: { max: 2, windowMs: 10000 } },
    beta: { apiKey: 'beta-key-1', rateLimit: { max: 2, windowMs: 10000 } } } });
  const call = key => handle({ method: 'POST', path: '/v1/reconcile',
    headers: bearer(key), body: { expected: [], onchain: [] } });
  assert.equal((await call('alpha-key-1')).status, 200);
  assert.equal((await call('alpha-key-1')).status, 200);
  const limited = await call('alpha-key-1');
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, 'RATE_LIMITED');
  assert.equal(limited.body.scope, 'tenant');
  assert.equal(limited.body.label, 'TENANT_RATE_LIMITED');
  assert.ok(limited.body.retryAfterMs > 0);
  assert.equal((await call('beta-key-1')).status, 200); // bucket untouched
  now += 10001; // window slides: alpha recovers
  assert.equal((await call('alpha-key-1')).status, 200);
});

test('P1-4 idempotency: missing key refused; replay same result; different payload conflicts', async () => {
  const handle = createRestHandler({});
  const plan = restPlan(`idem-${++n}`);
  const missing = await handle({ method: 'POST', path: '/v1/reserve',
    body: { plan } });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, 'IDEMPOTENCY_KEY_REQUIRED');
  const first = await handle({ method: 'POST', path: '/v1/reserve',
    headers: { 'idempotency-key': 'req-1' }, body: { plan } });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const replay = await handle({ method: 'POST', path: '/v1/reserve',
    headers: { 'idempotency-key': 'req-1' }, body: { plan } });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.idempotentReplay, true);
  assert.deepEqual(replay.body.reservationIds, first.body.reservationIds);
  // No double effect: a fresh key for the same plan hits the guard.
  const fresh = await handle({ method: 'POST', path: '/v1/reserve',
    headers: { 'idempotency-key': 'req-2' }, body: { plan } });
  assert.equal(fresh.status, 409);
  // Same key, different payload: conflict, nothing reserved.
  const conflict = await handle({ method: 'POST', path: '/v1/reserve',
    headers: { 'idempotency-key': 'req-1' },
    body: { plan: restPlan(`idem-other-${++n}`, '6') } });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'IDEMPOTENCY_CONFLICT');
  // Read/decision routes do not require a key.
  const read = await handle({ method: 'POST', path: '/v1/reconcile',
    body: { expected: [], onchain: [] } });
  assert.equal(read.status, 200);
});

test('P1-4 idempotency scope is per tenant; server enforces tenant auth + key header', async () => {
  const server = createAegisServer({ logger: false, tenants: {
    alpha: { apiKey: 'alpha-key-1' }, beta: { apiKey: 'beta-key-1' } } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    const plan = restPlan(`srv-${++n}`);
    const post = (key, idem) => fetch(`http://127.0.0.1:${port}/v1/reserve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json',
        authorization: `Bearer ${key}`,
        ...(idem ? { 'idempotency-key': idem } : {}) },
      body: JSON.stringify({ plan }) });
    assert.equal((await post('wrong-key', 'k1')).status, 401);
    const noKey = await post('alpha-key-1', null);
    assert.equal(noKey.status, 400);
    assert.equal((await noKey.json()).code, 'IDEMPOTENCY_KEY_REQUIRED');
    const a = await post('alpha-key-1', 'shared-key-name');
    assert.equal(a.status, 200);
    // Same idempotency-key string under beta is a different scope.
    const b = await post('beta-key-1', 'shared-key-name');
    assert.equal(b.status, 200);
    const replay = await post('alpha-key-1', 'shared-key-name');
    assert.equal((await replay.json()).idempotentReplay, true);
  } finally {
    await new Promise(r => server.close(r));
  }
});

// Bounded deterministic fuzz (ultimate testing, 25 Dec 2026).
//
// Fixed seeds, fixed execution counts, no network, no wall-clock
// dependence in the corpus: the same inputs run every time, so a
// failure reproduces exactly. Each suite records executions and
// duration; the final marker line is the CI-greppable receipt:
//   FUZZ BOUNDED EXECUTED: seed=... executions=N durationMs=M
// Invariants under fuzz: parsers fail closed with controlled
// errors/results (never an uncontrolled throw, never a 500, never
// a verified/settled/ready outcome from malformed input).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { buildUnsigned } from '../src/engines/planner.mjs';
import { feeBumpQuote, buildFeeBumpXdr } from '../src/flow.mjs';
import { decodeResultCodes, diagnoseTx } from '../src/engines/root-cause.mjs';
import { sealReceipt, verifyReceipt } from '../src/evidence-receipt.mjs';
import { createRestHandler } from '../src/rest.mjs';
import { verifyChain, importAndVerifyChain, appendEntry } from '../src/chain.mjs';
import { validatePaymentInput } from '../src/validate.mjs';
import { verifySettlement } from '../src/engines/settlement.mjs';
import { verifyEvidence } from '../src/verifier.mjs';
import { verifyIndependentBundle } from '../src/independent-verifier.mjs';

const SEEDS = { xdr: 0xAE615, receipt: 0xBEC17, api: 0xA91, misc: 0xC0FFEE };
let executions = 0;
const startedAt = Date.now();

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rand, arr) => arr[Math.floor(rand() * arr.length)];

// Type-confusion pool: every JSON-ish shape a parser must survive.
const GARBAGE = [null, undefined, true, false, 0, -1, 1.5, NaN, Infinity,
  '', 'x', '0', '5.0000000', 'GO', [], [null], [{}], {}, { a: 1 },
  'A'.repeat(5000), 9223372036854775807n];
const garbage = rand => pick(rand, GARBAGE);

// ---------------------------------------------------------------- XDR
const SRC = S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const DST = S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));
const validXdr = buildUnsigned({ source: SRC, sequence: '100', memo: 'salary',
  operations: [S.Operation.payment({ destination: DST,
    asset: S.Asset.native(), amount: '5' })] });

function xdrMutations(count, seed) {
  const rand = rng(seed);
  const bytes = Buffer.from(validXdr, 'base64');
  const out = [];
  for (let i = 0; i < count; i++) {
    const kind = i % 6;
    if (kind === 0) {
      out.push(bytes.subarray(0, Math.floor(rand() * bytes.length)).toString('base64'));
    } else if (kind === 1) {
      const b = Buffer.from(bytes);
      for (let j = 0; j < 1 + Math.floor(rand() * 16); j++)
        b[Math.floor(rand() * b.length)] ^= 1 << Math.floor(rand() * 8);
      out.push(b.toString('base64'));
    } else if (kind === 2) {
      const b = Buffer.alloc(Math.floor(rand() * 400));
      for (let j = 0; j < b.length; j++) b[j] = Math.floor(rand() * 256);
      out.push(b.toString('base64'));
    } else if (kind === 3) {
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=!?@#$%^&* \n\t';
      let s = '';
      for (let j = 0; j < Math.floor(rand() * 300); j++)
        s += chars[Math.floor(rand() * chars.length)];
      out.push(s);
    } else if (kind === 4) {
      out.push(Buffer.concat([bytes,
        bytes.subarray(0, Math.floor(rand() * bytes.length))]).toString('base64'));
    } else {
      out.push(pick(rand, ['', ' ', 'AAAA', '====', null, undefined, 42, {}, [],
        'A'.repeat(100000), validXdr.slice(0, -4), validXdr + 'AAAA']));
    }
  }
  return out;
}

test('fuzz bounded XDR: 1200 mutations x 3 parsers, controlled errors only', () => {
  const corpus = xdrMutations(1200, SEEDS.xdr);
  let threw = 0;
  for (const bad of corpus) {
    for (const fn of [() => feeBumpQuote(bad),
        () => buildFeeBumpXdr(bad, SRC, 1000),
        () => decodeResultCodes(bad)]) {
      executions++;
      try { fn(); } catch (e) {
        threw++;
        assert.ok(e instanceof Error, 'controlled Error, not a crash');
      }
    }
  }
  assert.ok(threw > 2000, `most mutations must be rejected (threw=${threw})`);
});

test('fuzz bounded XDR diagnosis: 300 mutations never diagnose settled', () => {
  for (const bad of xdrMutations(300, SEEDS.xdr ^ 0x5EED)) {
    executions++;
    try {
      const d = diagnoseTx({ hash: 'fuzz', successful: false, ledger: 1,
        fee_charged: 100, envelope_xdr: bad, result_xdr: bad });
      assert.notEqual(d.verdict, 'settled');
    } catch (e) { assert.ok(e instanceof Error); }
  }
});

// ------------------------------------------------------------ receipt
const RECEIPT = { paymentId: 'pay-fuzz', sender: SRC, destination: DST,
  asset: 'XLM', amount: '5.0000000', memo: 'salary', idempotencyKey: 'k-fuzz',
  preflightVerdict: 'GO', finalGateResult: 'DRAFT — DO NOT SIGN',
  status: 'PROPOSED', transactionHash: null, operationIndex: null,
  ledger: null, ledgerVerificationResult: 'not_proven', recoveryActions: [],
  reconciliationResult: 'pending', issuedAtMs: 1766534400000,
  evidenceFetchedAtMs: 1766534400000, evidenceFreshnessMs: 60000 };

test('fuzz bounded receipt: 3000 type-confused mutations never verify, never throw', () => {
  const sealed = sealReceipt(RECEIPT);
  assert.equal(verifyReceipt(sealed).ok, true, 'control must verify');
  const rand = rng(SEEDS.receipt);
  const fields = Object.keys(RECEIPT);
  // Canonical-equivalent mutations (null memo / null actions serialize
  // identically to '' / []) are the only non-identical values that may
  // still verify; everything else must fail closed.
  const equivalent = (field, value) =>
    (field === 'memo' && value === null)
    || (field === 'recoveryActions' && value == null)
    || (value === undefined && RECEIPT[field] === null)
    || (typeof value !== 'bigint'
      && JSON.stringify(value) === JSON.stringify(RECEIPT[field]));
  for (let i = 0; i < 3000; i++) {
    const field = pick(rand, fields);
    const value = garbage(rand);
    const candidate = { ...sealed, [field]: value };
    executions++;
    const verdict = verifyReceipt(candidate); // must not throw
    assert.equal(typeof verdict.ok, 'boolean');
    if (!equivalent(field, value))
      assert.equal(verdict.ok, false, `${field}=${String(value)} must not verify`);
  }
  // Whole-receipt garbage and expected-digest confusion.
  for (let i = 0; i < 200; i++) {
    executions++;
    assert.equal(verifyReceipt(garbage(rand)).ok, false);
    executions++;
    // Falsy expectedDigest means "no expectation" by API design;
    // any truthy garbage must never match.
    assert.equal(verifyReceipt(sealed,
      pick(rand, ['x', 42, {}, [], true, '0'.repeat(64)])).ok,
      false, 'a garbage expected digest never matches');
  }
});

// ---------------------------------------------------------------- API
test('fuzz bounded API: 2400 malformed requests never 500, never throw', async () => {
  const rand = rng(SEEDS.api);
  const open = createRestHandler({});
  const gated = createRestHandler({ apiKey: 'fuzz-key' });
  const routes = ['/v1/validate', '/v1/reserve', '/v1/gate', '/v1/recover',
    '/v1/reconcile', '/v1/receipt/verify', '/v1/settlement/verify'];
  const bodyFor = route => {
    const g = () => garbage(rand);
    switch (route) {
      case '/v1/validate':
        // shapeOnly pins the handler offline (no Horizon preflight).
        return { destination: g(), amount: g(), asset: g(), source: g(),
          shapeOnly: true };
      case '/v1/reserve':
      case '/v1/gate':
        return { plan: pick(rand, [g(), { steps: g() },
            { steps: [g(), { step: 1, payments: g() },
              { step: 1, action: 'sender_reissues_payments', signer: SRC,
                xdr: pick(rand, xdrMutations(4, SEEDS.api + executions)),
                payments: [{ sender: SRC, destination: DST, asset: 'XLM',
                  amount: '5', memo: '', idempotencyKey: `fz-${executions}` }] }] }]),
          reservationIds: g(), currentSequences: g(), states: g(),
          onchainSettled: g(), confirmations: g() };
      case '/v1/recover':
        return pick(rand, [{ diagnosis: g() },
          { diagnosis: { operations: g() } },
          { diagnosis: { operations: [g(), { class: 'op_no_destination',
              destination: DST, asset: 'XLM', amount: '5' }], source: SRC } },
          { record: g() },
          { record: { envelope_xdr: g(), result_xdr: g(), successful: false } }]);
      case '/v1/reconcile':
        return { expected: pick(rand, [g(), [g()], [{ destination: DST,
            asset: 'XLM', amount: '5' }]]),
          onchain: pick(rand, [g(), [g()], []]), claimables: g() };
      case '/v1/receipt/verify':
        return { receipt: pick(rand, [g(), { ...sealReceipt(RECEIPT),
            [pick(rand, Object.keys(RECEIPT))]: g() }]),
          expectedDigest: g() };
      default:
        return { payout: g(), tx: pick(rand, [g(),
            { successful: true, ledger: 1, hash: 'h', memo: '' }]),
          operations: pick(rand, [g(), [g(), null, { type: 'payment' }]]),
          operationIndex: g() };
    }
  };
  for (let i = 0; i < 2400; i++) {
    const route = pick(rand, routes);
    const handler = rand() < 0.5 ? open : gated;
    const headers = pick(rand, [{}, { authorization: 'Bearer fuzz-key' },
      { authorization: garbage(rand) }, { authorization: ['Bearer fuzz-key'] }]);
    const body = rand() < 0.1 ? garbage(rand) : bodyFor(route);
    executions++;
    const r = await handler({ method: 'POST', path: route, body, headers });
    assert.notEqual(r.status, 500,
      `${route} must not 500`);
    assert.ok([200, 400, 401, 404, 405, 409, 422].includes(r.status),
      `${route} status ${r.status}`);
    assert.equal(typeof r.body.ok, 'boolean');
  }
});

// ------------------------------------------------- misc parsers
test('fuzz bounded misc parsers: 1500 garbage inputs fail closed, never throw', () => {
  const rand = rng(SEEDS.misc);
  let chain = appendEntry([], { type: 'audit', payload: { n: 1 },
    atMs: 1766534400000, expiresAtMs: null });
  chain = appendEntry(chain, { type: 'settlement', payload: { n: 2 },
    atMs: 1766534401000, expiresAtMs: null });
  for (let i = 0; i < 1500; i++) {
    const g = garbage(rand);
    executions += 7;
    // [] is the one mathematically-valid garbage chain (genesis);
    // every other garbage shape must fail.
    assert.equal(verifyChain(g).ok, Array.isArray(g) && g.length === 0);
    assert.equal(verifyChain([g, ...chain]).ok, false);
    assert.equal(importAndVerifyChain(
      typeof g === 'string' ? g : JSON.stringify(g, (k, v) => typeof v === 'bigint' ? String(v) : v)).ok, false);
    assert.equal(validatePaymentInput(g).ok, false);
    assert.equal(verifySettlement(g, { successful: true, ledger: 1 },
      [g, null]).proven, false);
    assert.notEqual(verifyEvidence(g).status, 'VERIFIED');
    assert.notEqual(verifyIndependentBundle(g).status, 'VERIFIED');
  }
});

// ------------------------------------------------------- regression
// Confirmed defects found by this fuzz pass (25 Dec 2026): parsers
// threw uncontrolled TypeErrors / REST answered 500 on malformed
// input, and type-confused receipts verified via String() coercion.
test('regression: malformed parser inputs fail closed (fuzz findings)', async () => {
  const sealed = sealReceipt(RECEIPT);
  for (const bad of [{ ...sealed, recoveryActions: 42 },
      { ...sealed, recoveryActions: {} },
      { ...sealed, recoveryActions: 'ab' },
      { ...sealed, memo: { x: 1 } },
      { ...sealed, paymentId: 42 },
      { ...sealed, issuedAtMs: String(RECEIPT.issuedAtMs) }])
    assert.equal(verifyReceipt(bad).ok, false, JSON.stringify(bad).slice(0, 80));
  assert.throws(() => sealReceipt({ ...RECEIPT, recoveryActions: 'ab' }),
    TypeError);
  assert.equal(verifyChain([null]).ok, false);
  assert.equal(verifyEvidence([]).status, 'INCOMPLETE',
    'empty chain evidence is missing evidence, never VERIFIED');
  assert.equal(importAndVerifyChain('[]').ok, false);
  assert.equal(importAndVerifyChain('null').ok, false);
  assert.equal(validatePaymentInput(null).ok, false);
  assert.equal(verifySettlement(null, { successful: true, ledger: 1 },
    [null]).proven, false);
  assert.throws(() => diagnoseTx(null), TypeError);
  const h = createRestHandler({});
  for (const path of ['/v1/validate', '/v1/reserve', '/v1/gate',
      '/v1/recover', '/v1/reconcile', '/v1/receipt/verify',
      '/v1/settlement/verify']) {
    const r = await h({ method: 'POST', path, body: null });
    assert.equal(r.status, 400, `${path} null body`);
  }
  for (const [path, body] of [
      ['/v1/recover', { diagnosis: {} }],
      ['/v1/reconcile', { expected: [null], onchain: 'x' }],
      ['/v1/reserve', { plan: { steps: [null] } }]]) {
    const r = await h({ method: 'POST', path, body });
    assert.equal(r.status, 400, `${path} malformed body`);
  }
});

test('fuzz bounded marker: executions and duration recorded', () => {
  const durationMs = Date.now() - startedAt;
  assert.ok(executions >= 13000, `executions ${executions}`);
  assert.ok(durationMs < 120000, `durationMs ${durationMs}`);
  console.log(`FUZZ BOUNDED EXECUTED: seed=xdr:${SEEDS.xdr},receipt:${SEEDS.receipt},api:${SEEDS.api},misc:${SEEDS.misc} executions=${executions} durationMs=${durationMs}`);
});

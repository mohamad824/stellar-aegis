// Task C chaos/observability regressions (25 Dec 2026). Each test
// pins a defect confirmed by fault injection against 291a3b8:
// vacuous empty-plan reservation, PostgresChainStore spreading one
// transaction across Pool connections, pg Pool idle-error crash,
// assurance validator throwing / GO on malformed evidence, REST
// with no structured logs or request id, unlabelled portal inputs.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { validateAssurance } from '../src/assurance.mjs';
import { DuplicateGuard, MemoryGuardStore, reservePlan } from '../src/engines/guard.mjs';
import { PostgresChainStore } from '../src/hashchain-store.mjs';
import { createAegisServer } from '../src/rest.mjs';
import { createStructuredLogger, formatLogLine, attachPoolErrorHandler }
  from '../src/observability.mjs';

const nowMs = Date.now();
const base = { sender: 'GCAMRJOPR4TA3UBL4DAMPX26N7ZHZFFH2HPKW7I4GRIXQQRH7WJDSKZN',
  destination: 'GAOQVVBIMVUQXP2ZQHKXPMROCWCARIVW2WHOD2STWKGUO2LD4MZ7IEQ2',
  asset: 'XLM', amount: '10', memo: 'pay-1',
  networkPassphrase: 'Test SDF Network ; September 2015',
  expectedNetwork: 'testnet', feeStroops: 100,
  timebounds: { minTime: 0, maxTime: Math.floor(nowMs / 1000) + 300 },
  sequence: '101', idempotencyKey: 'chaos' };
const acct = (o = {}) => ({ exists: true, sequence: '100',
  balanceXlm: '1000', subentryCount: 1, balances: {}, ...o });
const ev = (o = {}) => ({ fetchedAtMs: nowMs, senderAccount: acct(),
  destAccount: acct(), ...o });
const ISS = 'GDLZEDPSW34WK3XDQBZWF76C4K3ILKUN4BLWLOYCF3JU242Z4W4NANKX';
const issued = `USDC:${ISS}`;
const trust = (balance, limit) => acct({ balances:
  { [issued]: { balance, limit, authorized: true } } });

test('chaos: empty plan never reserves vacuously', () => {
  const g = new DuplicateGuard(new MemoryGuardStore());
  for (const plan of [{ steps: [] }, { steps: [{ step: 1, payments: [] }] },
      { steps: [{ step: 1 }] }]) {
    const r = reservePlan(plan, g, 'chaos');
    assert.equal(r.reserved, false, JSON.stringify(plan));
    assert.deepEqual(r.reservationIds, []);
  }
});

test('chaos: assurance fails closed, never throws, on malformed evidence', () => {
  const cases = [
    [{ ...base, memo: 'é'.repeat(20) }, ev(), 'MEMO_TOO_LONG'], // 40 UTF-8 bytes
    [{ ...base, sequence: 'abc' }, ev(), 'SEQUENCE_INVALID'],
    [{ ...base, sequence: '101.5' }, ev(), 'SEQUENCE_INVALID'],
    [base, ev({ senderAccount: acct({ sequence: 'x' }) }), 'SEQUENCE_UNVERIFIED'],
    [{ ...base, asset: issued },
      ev({ senderAccount: trust('100', '1000'), destAccount: trust('xyz', '1000') }),
      'TRUSTLINE_UNVERIFIED'],
    [{ ...base, asset: issued },
      ev({ senderAccount: trust('xyz', '1000'), destAccount: trust('0', '1000') }),
      'ASSET_BALANCE_UNVERIFIED'],
    [{ ...base, feeStroops: 100.5 }, ev(), 'FEE_INVALID'],
    [{ ...base, amount: '922337203686' },
      ev({ senderAccount: acct({ balanceXlm: '9999999999999' }) }), 'AMOUNT_INVALID'],
    [{ ...base, amount: '999' },
      ev({ senderAccount: acct({ subentryCount: -100 }) }), 'SUBENTRY_UNVERIFIED'],
    [{ ...base, timebounds: { minTime: Math.floor(nowMs / 1000) + 9999,
        maxTime: Math.floor(nowMs / 1000) + 19999 } }, ev(),
      'TIMEBOUNDS_NOT_YET_VALID'],
  ];
  for (const [input, evidence, code] of cases) {
    const v = validateAssurance(input, evidence, { nowMs });
    assert.notEqual(v.verdict, 'GO', code);
    assert.ok(v.reasonCodes.includes(code),
      `${code} in ${v.reasonCodes.join(',')}`);
  }
  // Control: 14 × 'é' = exactly 28 bytes stays GO.
  assert.equal(validateAssurance({ ...base, memo: 'é'.repeat(14) },
    ev(), { nowMs }).verdict, 'GO');
});

test('chaos: PostgresChainStore checks out ONE pool connection per append', async () => {
  const rows = []; const usedConns = [];
  const makeConn = id => ({ id, release() {},
    async query(sql, params) {
      usedConns.push(id);
      if (sql.startsWith('SELECT hash'))
        return { rows: rows.length ? [rows[rows.length - 1]] : [] };
      if (sql.startsWith('INSERT')) {
        if (rows.some(r => r.prev_hash === params[1]))
          throw new Error('unique prev_hash');
        rows.push({ idx: params[0], prev_hash: params[1], hash: params[2],
          type: params[3], payload: params[4], at_ms: params[5],
          expires_at_ms: params[6] });
      }
      if (sql.startsWith('SELECT *')) return { rows };
      return { rows: [] };
    } });
  let nextId = 0;
  const pool = new EventEmitter();
  // Single-statement reads may use Pool.query; the append
  // transaction must not.
  pool.query = async sql => {
    if (sql.startsWith('SELECT *')) return { rows };
    throw new Error('Pool.query must not run the transaction');
  };
  pool.connect = async () => makeConn(++nextId);
  const store = new PostgresChainStore(pool);
  await store.append('a', { n: 1 }, nowMs);
  assert.equal(new Set(usedConns).size, 1,
    'BEGIN/lock/INSERT/COMMIT all on the checked-out connection');
  assert.equal((await store.verify({ nowMs: nowMs + 1 })).ok, true);
});

test('chaos: pool idle error is logged, never an unhandled crash', () => {
  const pool = new EventEmitter();
  const lines = [];
  const log = createStructuredLogger(line => lines.push(line));
  assert.equal(attachPoolErrorHandler(pool, log), true);
  assert.equal(attachPoolErrorHandler(pool, log), false, 'once only');
  pool.emit('error', new Error('Connection terminated unexpectedly'));
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.event, 'pg_pool_idle_error');
  assert.equal(parsed.level, 'error');
  // Operator-installed handler is respected, not duplicated.
  const pool2 = new EventEmitter(); pool2.on('error', () => {});
  assert.equal(attachPoolErrorHandler(pool2, log), false);
  // Redaction: secret-shaped fields never reach the log line.
  const line = formatLogLine({ event: 'x', authorization: 'Bearer abc',
    nested: { apiKey: 'k', ok: 1 } });
  assert.ok(!line.includes('abc') && !line.includes('"k"'));
  assert.ok(line.includes('[redacted]'));
});

test('observability: REST emits structured log + x-request-id, no secrets', async () => {
  const events = [];
  const server = createAegisServer({ apiKey: 'test-key-123',
    logger: fields => events.push(fields) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const ok = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(ok.status, 200);
    assert.ok(ok.headers.get('x-request-id'));
    const denied = await fetch(`http://127.0.0.1:${port}/v1/reserve`,
      { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ plan: { steps: [] } }) });
    assert.equal(denied.status, 401);
    assert.equal(events.length, 2);
    assert.deepEqual(events.map(e => [e.event, e.method, e.path, e.status]),
      [['http_request', 'GET', '/health', 200],
       ['http_request', 'POST', '/v1/reserve', 401]]);
    for (const e of events) {
      assert.ok(e.requestId && Number.isFinite(e.durationMs));
      assert.ok(!JSON.stringify(e).includes('test-key-123'));
    }
  } finally { server.close(); }
});

test('frontend a11y basics: labels, aria-live, main, favicon', () => {
  const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
  for (const p of ['index.html', 'verify.html', 'evidence.html']) {
    const html = read(p);
    assert.match(html, /<main[ >]/, p);
    assert.match(html, /aria-live="polite"/, p);
    assert.match(html, /rel="icon"/, p);
    assert.match(html, /:focus-visible/, p);
  }
  const verify = read('verify.html');
  for (const id of ['inp', 'expected-head', 'file'])
    assert.match(verify, new RegExp(`<label for="${id}">`), id);
});

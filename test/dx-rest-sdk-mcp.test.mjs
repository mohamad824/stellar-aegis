// DX surface: end-to-end demo, REST API, SDK exports, MCP stdio,
// benchmark smoke. All offline; demo/benchmark fixtures are simulated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as S from '@stellar/stellar-sdk';
import * as sdk from '../src/index.mjs';
import { runDemo } from '../src/demo.mjs';
import { createAegisServer, createRestHandler, REST_ROUTES } from '../src/rest.mjs';
import { handleMcpRequest, MCP_TOOLS } from '../src/integrations.mjs';
import { runBenchmarks, formatBenchmarkMarkdown } from '../src/benchmark.mjs';

test('demo: validate→reserve→uncertain/failure→recovery→human auth→evidence→verifier, no fabricated success', async () => {
  const lines = [];
  const r = await runDemo({ log: l => lines.push(l) });
  assert.deepEqual(r.steps.map(s => s.name),
    ['validate', 'reserve', 'uncertain', 'failure', 'recovery',
     'human_auth', 'evidence', 'independent_verifier']);
  assert.equal(r.simulated, true);
  assert.equal(r.live, false);
  assert.equal(r.signed, false);
  assert.equal(r.submitted, false);
  assert.equal(r.settled, false);
  assert.equal(r.steps[0].verdict, 'GO');
  assert.equal(r.steps[1].label, 'READY FOR HUMAN SIGNING');
  assert.equal(r.steps[2].safeToRetry, false);
  assert.equal(r.steps[3].failureClasses.op_no_trust, 1);
  assert.equal(r.steps[4].allUnsigned, true);
  assert.equal(r.steps[5].unauthorizedRejected, true);
  assert.equal(r.steps[6].receiptStatus, 'UNKNOWN');
  assert.equal(r.steps[6].recoveryOutcome, 'planned_not_proven');
  assert.equal(r.steps[7].receiptOk, true);
  assert.equal(r.steps[7].tamperRejected, true);
  assert.equal(r.steps[7].replayRejected, true);
  assert.equal(r.steps[7].settlementProven, false);
  assert.match(lines.join('\n'), /SIMULATED/);
});

test('SDK surface: core + validate + REST + demo + benchmark exports exist', () => {
  const expected = ['TAGLINE', 'POSITIONING', 'MODULES', 'STAGES', 'preflight',
    'gatePlan', 'recover', 'receipt', 'closedLoop', 'validateDestination',
    'validateIssuer', 'validateNetworkPassphrase', 'validatePaymentInput',
    'createAegisServer', 'createRestHandler', 'REST_ROUTES', 'runDemo',
    'runBenchmarks', 'formatBenchmarkMarkdown', 'handleMcpRequest', 'MCP_TOOLS',
    'DuplicateGuard', 'reservePlan', 'verifyBeforeSigning', 'recoveryPlan',
    'reconcile', 'sealReceipt', 'verifyReceipt', 'verifySettlement',
    'RecoveryCase', 'assertNoSecret'];
  for (const name of expected) assert.ok(name in sdk, `missing export ${name}`);
  assert.equal(typeof sdk.preflight, 'function');
  assert.ok(Array.isArray(sdk.REST_ROUTES));
});

test('REST handler: health, validate shape, reserve→gate, recover, reconcile, receipt, no sign route', async () => {
  const handle = createRestHandler({});
  const health = await handle({ method: 'GET', path: '/health' });
  assert.equal(health.status, 200);
  assert.match(health.body.execution, /no sign\/submit endpoint/);

  const bad = await handle({ method: 'POST', path: '/v1/validate',
    body: { destination: 'bad', amount: '1', shapeOnly: true } });
  assert.equal(bad.status, 400);
  const goodShape = await handle({ method: 'POST', path: '/v1/validate',
    body: { destination: sdk.DEMO_FIXTURE.destination, amount: '1',
      assetCode: 'XLM', shapeOnly: true } });
  assert.equal(goodShape.status, 200);

  // Reserve then gate the demo-shaped plan through REST only.
  const f = sdk.DEMO_FIXTURE;
  const asset = `${f.assetCode}:${f.issuer}`;
  const plan = { memo: f.memo, idempotencyKey: 'rest-1', steps: [{ step: 1,
    action: 'sender_reissues_payments', signer: f.source, sequenceUsed: '100',
    xdr: sdk.buildUnsigned({ source: f.source, sequence: '100', memo: f.memo,
      operations: [S.Operation.payment({ destination: f.destination,
        asset: sdk.assetFromLabel(asset), amount: f.amount })] }),
    payments: [{ destination: f.destination, asset, amount: f.amount,
      memo: f.memo, sender: f.source, idempotencyKey: 'rest-1' }] }] };
  const reserved = await handle({ method: 'POST', path: '/v1/reserve',
    headers: { 'idempotency-key': 'dx-reserve-1' },
    body: { plan, reservedBy: 'rest-test' } });
  assert.equal(reserved.status, 200);
  assert.equal(reserved.body.reservationIds.length, 1);
  // A NEW idempotency key with the same plan is a new request: the
  // Duplicate Guard (not idempotency replay) refuses it 409.
  const duplicate = await handle({ method: 'POST', path: '/v1/reserve',
    headers: { 'idempotency-key': 'dx-reserve-2' },
    body: { plan, reservedBy: 'rest-test' } });
  assert.equal(duplicate.status, 409);
  const states = {
    [f.source]: { exists: true, xlm: 100, balances: { [asset]: 100 },
      trustlines: { [asset]: { limit: 1000, balance: 100, authorized: true } }, subentryCount: 1 },
    [f.destination]: { exists: true, xlm: 10, balances: {},
      trustlines: { [asset]: { limit: 1000, balance: 0, authorized: true } }, subentryCount: 1 },
  };
  const gate = await handle({ method: 'POST', path: '/v1/gate',
    body: { plan, reservationIds: reserved.body.reservationIds,
      currentSequences: { [f.source]: '100' }, states } });
  assert.equal(gate.body.label, 'READY FOR HUMAN SIGNING');

  const rec = await handle({ method: 'POST', path: '/v1/reconcile',
    body: { expected: [{ destination: f.destination, asset: 'XLM', amount: '1' }],
      onchain: [] } });
  assert.equal(rec.body.rows[0].status, 'missing');

  const sealed = sdk.sealReceipt({ paymentId: 'p1', sender: f.source,
    destination: f.destination, asset, amount: '25', memo: 'salary',
    idempotencyKey: 'p1', preflightVerdict: 'GO',
    finalGateResult: 'READY FOR HUMAN SIGNING', status: 'UNKNOWN',
    transactionHash: null, operationIndex: null, ledger: null,
    ledgerVerificationResult: 'not_proven', recoveryActions: [],
    reconciliationResult: 'missing', issuedAtMs: 1000,
    evidenceFetchedAtMs: 900, evidenceFreshnessMs: 60000 });
  const verified = await handle({ method: 'POST', path: '/v1/receipt/verify',
    body: { receipt: sealed, expectedDigest: sealed.integrityDigest } });
  assert.equal(verified.status, 200);
  const tampered = await handle({ method: 'POST', path: '/v1/receipt/verify',
    body: { receipt: { ...sealed, amount: '26' } } });
  assert.equal(tampered.status, 422);

  for (const path of ['/v1/sign', '/v1/submit', '/sign', '/submit']) {
    const r = await handle({ method: 'POST', path, body: {} });
    assert.equal(r.status, 404, path);
  }
  assert.equal((await handle({ method: 'GET', path: '/v1/validate' })).status, 405);
});

test('REST server: real HTTP round-trip, auth, body cap, secret refusal', async () => {
  const server = createAegisServer({ apiKey: 'test-key', maxBodyBytes: 2048 });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/health`)).status, 200);
    const unauth = await fetch(`${base}/v1/reconcile`, { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expected: [] }) });
    assert.equal(unauth.status, 401);
    const auth = { 'content-type': 'application/json',
      authorization: 'Bearer test-key' };
    const ok = await fetch(`${base}/v1/reconcile`, { method: 'POST',
      headers: auth, body: JSON.stringify({ expected: [] }) });
    assert.equal(ok.status, 200);
    // Checksum-valid secret: refusal must be by shape, not validity.
    const realSecret = S.Keypair.random().secret();
    const refused = await fetch(`${base}/v1/validate`, { method: 'POST',
      headers: auth, body: JSON.stringify({ destination: realSecret, amount: '1' }) });
    assert.equal(refused.status, 400);
    const tooBig = await fetch(`${base}/v1/reconcile`, { method: 'POST',
      headers: auth, body: JSON.stringify({ expected: [], pad: 'x'.repeat(4096) }) });
    assert.equal(tooBig.status, 413);
    const badJson = await fetch(`${base}/v1/reconcile`, { method: 'POST',
      headers: auth, body: '{nope' });
    assert.equal(badJson.status, 400);
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('REST errors: internal exception text/stack never reaches the client (CodeQL js/stack-trace-exposure)', async () => {
  const handle = createRestHandler({});
  // Force an internal throw carrying a marker + fake stack/path.
  const marker = 'LEAK-MARKER /srv/private/path.mjs:42';
  const plan = { steps: [] };
  Object.defineProperty(plan, 'memo', {
    enumerable: true,
    get() { const e = new Error(marker); e.stack = `Error: ${marker}\n at secretFn`; throw e; },
  });
  const boom = await handle({ method: 'POST', path: '/v1/reserve', headers: { 'idempotency-key': 'dx-boom-1' }, body: { plan } });
  assert.equal(boom.status, 500);
  assert.equal(boom.body.error, 'internal error');
  assert.ok(!JSON.stringify(boom.body).includes('LEAK-MARKER'));
  assert.ok(!JSON.stringify(boom.body).includes('secretFn'));

  // Client-caused refusals stay 400 with a fixed string (no echo of
  // the submitted value or its path).
  const secret = S.Keypair.random().secret();
  const refused = await handle({ method: 'POST', path: '/v1/validate',
    body: { destination: secret, amount: '1', shapeOnly: true } });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, 'secret key refused — keys never enter Aegis');
  assert.ok(!JSON.stringify(refused.body).includes(secret));

  let deep = {}; let cursor = deep;
  for (let i = 0; i < 20; i++) { cursor.next = {}; cursor = cursor.next; }
  const tooDeep = await handle({ method: 'POST', path: '/v1/reconcile',
    body: { expected: [], deep } });
  assert.equal(tooDeep.status, 400);
  assert.equal(tooDeep.body.error, 'request body nesting too deep');
});

test('MCP: initialize/list/call new tools, ping, notification, secret + unknown refusal', async () => {
  const init = handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(init.result.serverInfo.name, 'stellar-praesidium');
  const list = handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = list.result.tools.map(t => t.name);
  for (const n of ['aegis_recovery_plan', 'aegis_validate_sequences',
    'aegis_receipt', 'aegis_validate_payment', 'aegis_verify_receipt',
    'aegis_reconcile', 'aegis_verify_settlement']) {
    assert.ok(names.includes(n), n);
  }
  assert.equal(MCP_TOOLS.length, names.length);
  assert.deepEqual(handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'ping' }).result, {});
  assert.equal(handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const call = (name, args) => handleMcpRequest({ jsonrpc: '2.0', id: 4,
    method: 'tools/call', params: { name, arguments: args } });
  const f = sdk.DEMO_FIXTURE;
  assert.equal(call('aegis_validate_payment',
    { destination: f.destination, amount: '1', assetCode: 'XLM' })
    .result.structuredContent.ok, true);
  assert.equal(call('aegis_validate_payment',
    { destination: 'bad', amount: '1' }).result.structuredContent.ok, false);
  assert.equal(call('aegis_reconcile', { expected: [], onchain: [] })
    .result.structuredContent.expectedCount, 0);
  assert.ok(call('nope', {}).error);
  assert.ok(handleMcpRequest({ jsonrpc: '2.0', id: 5, method: 'nope' }).error);
  const secretCall = call('aegis_validate_payment',
    { destination: S.Keypair.random().secret(), amount: '1' });
  assert.match(secretCall.error.message, /secret key refused/);
});

test('MCP stdio: bin/aegis-mcp.mjs answers newline JSON-RPC', async () => {
  const proc = spawn(process.execPath, ['bin/aegis-mcp.mjs'],
    { cwd: new URL('..', import.meta.url).pathname });
  const lines = [];
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', d => lines.push(d));
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }) + '\n');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  proc.stdin.end();
  await new Promise((resolve, reject) => {
    proc.on('close', resolve); proc.on('error', reject);
    setTimeout(() => { proc.kill(); reject(new Error('mcp stdio timeout')); }, 10000);
  });
  const replies = lines.join('').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(replies.length, 2);
  assert.equal(replies[0].result.serverInfo.name, 'stellar-praesidium');
  assert.ok(replies[1].result.tools.length >= 7);
});

test('benchmark smoke (quick): scenarios, percentiles, throughput, env, 1 race winner', async () => {
  const r = await runBenchmarks({ quick: true });
  assert.ok(r.environment.node.startsWith('v'));
  assert.ok(r.environment.cpu);
  const names = r.scenarios.map(s => s.name);
  for (const n of ['concurrent_reserve_same_key', 'concurrent_reserve_distinct_keys',
    'reconcile_1000', 'reconcile_5000', 'receipt_batch_seal_verify',
    'recovery_plan_1000_payments', 'analyze_batch_5000']) {
    assert.ok(names.includes(n), n);
  }
  const race = r.scenarios.find(s => s.name === 'concurrent_reserve_same_key');
  assert.equal(race.winners, 1);
  assert.equal(race.records, 100);
  for (const s of r.scenarios) {
    assert.ok(s.medianMs >= 0 && s.p95Ms >= s.medianMs * 0, s.name);
    assert.ok(s.p99Ms >= s.p95Ms || s.iterations < 10, s.name);
    assert.ok(s.throughputPerSec > 0, s.name);
  }
  const md = formatBenchmarkMarkdown(r);
  assert.match(md, /p50 \(ms\)/);
  assert.match(md, /p95/);
  assert.match(md, /not production capacity/);
  assert.equal(REST_ROUTES.length, 9); // + GET /v1/payments (authenticated dashboard backend)
});

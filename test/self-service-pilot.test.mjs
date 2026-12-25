// Self-service pilot recovery check: mock Horizon fetch only, no
// network. Fail-closed classification is the contract under test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { parsePilotCsv, runSelfServicePilot,
  formatSelfServicePilotMarkdown } from '../src/self-service-pilot.mjs';

const HASH = 'ab'.repeat(32);
const DEST = 'G' + 'A'.repeat(55);
const OTHER = 'G' + 'B'.repeat(55);
const SECRET = 'S' + 'A'.repeat(55);

const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => body,
});
const txOk = { successful: true, ledger: 12345,
  created_at: '2026-12-25T00:00:00Z' };
const paymentOp = (over = {}) => ({ type: 'payment', to: DEST,
  amount: '25.0000000', asset_type: 'native', ...over });
const horizon = ({ tx, ops = [paymentOp()] } = {}) => async (url) => {
  if (url.includes('/operations'))
    return jsonRes({ _embedded: { records: ops } });
  return tx;
};
const run = (fetchFn, input = { hash: HASH }) =>
  runSelfServicePilot({ inputs: [input], network: 'testnet', fetchFn });

test('self-service pilot: confirmed tx + matching expected terms', async () => {
  const r = await run(horizon({ tx: jsonRes(txOk) }),
    { hash: HASH, expected_destination: DEST,
      expected_amount: '25', expected_asset: 'XLM' });
  assert.equal(r.entries[0].status, 'CONFIRMED');
  assert.equal(r.entries[0].decision, 'DO_NOT_REISSUE');
  assert.equal(r.entries[0].ledger, 12345);
  assert.equal(r.summary.CONFIRMED, 1);
  assert.equal(r.pilot, 0);
  assert.equal(r.signed, false);
  assert.equal(r.submitted, false);
  assert.match(formatSelfServicePilotMarkdown(r), /not a pilot/);
});

test('self-service pilot: failed tx is FAILED, diagnose before reissue', async () => {
  const r = await run(horizon({
    tx: jsonRes({ successful: false, ledger: 99 }) }));
  assert.equal(r.entries[0].status, 'FAILED');
  assert.equal(r.entries[0].decision, 'DIAGNOSE_BEFORE_REISSUE');
  assert.equal(r.entries[0].safeToRetry, false);
});

test('self-service pilot: Horizon 404 is UNKNOWN/NOT_FOUND, never retry', async () => {
  const r = await run(async () => jsonRes({}, 404));
  assert.equal(r.entries[0].status, 'UNKNOWN');
  assert.equal(r.entries[0].outcome, 'NOT_FOUND');
  assert.equal(r.entries[0].decision, 'HOLD');
  assert.match(r.entries[0].detail, /Do not blind-retry/);
});

test('self-service pilot: destination/amount/asset mismatch is HOLD', async () => {
  for (const input of [
    { hash: HASH, expected_destination: OTHER },
    { hash: HASH, expected_amount: '26' },
    { hash: HASH, expected_asset: 'USDC:' + OTHER },
  ]) {
    const r = await run(horizon({ tx: jsonRes(txOk) }), input);
    assert.equal(r.entries[0].status, 'HOLD', JSON.stringify(input));
    assert.equal(r.entries[0].outcome, 'EXPECTED_MISMATCH');
    assert.equal(r.entries[0].safeToRetry, false);
  }
});

test('self-service pilot: timeout is UNKNOWN + HOLD, no substituted data', async () => {
  const hanging = () => new Promise(() => {});
  const r = await runSelfServicePilot({ inputs: [{ hash: HASH }],
    network: 'public', fetchFn: hanging, timeoutMs: 60 });
  assert.equal(r.entries[0].status, 'UNKNOWN');
  assert.equal(r.entries[0].decision, 'HOLD');
  assert.equal(r.entries[0].label, 'HORIZON_UNAVAILABLE_STALE');
});

test('self-service pilot: invalid hash refused before any fetch', async () => {
  let fetched = false;
  await assert.rejects(runSelfServicePilot({
    inputs: [{ hash: 'not-a-hash' }], network: 'testnet',
    fetchFn: async () => { fetched = true; return jsonRes(txOk); },
  }), /invalid transaction hash/);
  assert.equal(fetched, false);
});

test('self-service pilot: secret key refused as hash, destination, CSV cell', async () => {
  await assert.rejects(runSelfServicePilot({
    inputs: [{ hash: SECRET }], network: 'testnet',
    fetchFn: async () => jsonRes(txOk),
  }), /secret key refused/);
  await assert.rejects(run(horizon({ tx: jsonRes(txOk) }),
    { hash: HASH, expected_destination: SECRET }), /secret key refused/);
  assert.throws(() => parsePilotCsv(`hash,expected_destination\n${HASH},${SECRET}\n`),
    /secret key refused/);
});

test('self-service pilot: network must be explicit, no silent default', async () => {
  await assert.rejects(runSelfServicePilot({
    inputs: [{ hash: HASH }], fetchFn: async () => jsonRes(txOk),
  }), /network is required and must be explicit/);
  await assert.rejects(runSelfServicePilot({
    inputs: [{ hash: HASH }], network: 'mainnet',
    fetchFn: async () => jsonRes(txOk),
  }), /network must be testnet\|public/);
});

test('self-service pilot: CSV parse (quoted, optional columns, duplicates)', () => {
  const inputs = parsePilotCsv(
    'hash,expected_destination,expected_amount,expected_asset\r\n'
    + `"${HASH}",${DEST},"25.5",XLM\r\n`);
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].hash, HASH);
  assert.equal(inputs[0].expectedDestination, DEST);
  assert.equal(inputs[0].expectedAmount, '25.5');
  assert.equal(inputs[0].expectedAsset, 'XLM');
  assert.throws(() => parsePilotCsv(`hash\n${HASH}\n${HASH}\n`),
    /duplicate hash/);
  assert.throws(() => parsePilotCsv('expected_destination\n' + DEST + '\n'),
    /header must include a "hash" column/);
  assert.throws(() => parsePilotCsv(`hash,secret\n${HASH},x\n`),
    /unknown column/);
});

test('self-service pilot CLI: missing --network exits 2 with refusal', () => {
  const runCli = spawnSync(process.execPath,
    ['scripts/self-service-pilot.mjs', '--hash', HASH],
    { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  assert.equal(runCli.status, 2);
  assert.match(runCli.stderr, /network is required and must be explicit/);
});

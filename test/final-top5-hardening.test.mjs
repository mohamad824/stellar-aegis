import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePayoutCsv, classifyOperatorBatch, samplePayoutCsv } from '../src/operator.mjs';

const DEST = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
test('operator classify: sender/memo/issuer hardened, missing key not signable', () => {
  const rows = parsePayoutCsv([
    'id,destination,amount,asset,issuer,memo,idempotency_key,sender',
    `a,${DEST},1,XLM,,${'x'.repeat(40)},ka,${DEST}`,
    `b,${DEST},1,XLM,,m,,${DEST}`,
    `c,${DEST},1,USDC,not-issuer,m,kc,BAD`,
  ].join('\n'));
  const r = classifyOperatorBatch(rows);
  assert.equal(r.rows[0].riskClass, 'BLOCKED');
  assert.equal(r.rows[1].signable, false);
  assert.equal(r.rows[2].riskClass, 'BLOCKED');
});
test('operator CLI offline: DRAFT fail-closed, report written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'praesidium-op-'));
  const csv = join(dir, 'payouts.csv');
  writeFileSync(csv, samplePayoutCsv(3));
  let code = 0;
  try {
    execFileSync('node', ['scripts/operator-batch.mjs', csv, '--sender', DEST,
      '--offline', '--sequence', '100', '--out', join(dir, 'out')], { encoding: 'utf8' });
  } catch (e) { code = e.status; }
  assert.equal(code, 1);
  const report = JSON.parse(readFileSync(join(dir, 'out', 'operator-report.json'), 'utf8'));
  assert.equal(report.verdict, 'DRAFT_DO_NOT_SIGN');
  assert.equal(report.signable, 3);
  assert.equal(report.unsignedXdr.length, 1);
});
test('pilot rejects invalid input with exit 2', () => {
  let code = 0;
  try {
    execFileSync('node', ['scripts/pilot.mjs', '--destination', 'nope', '--amount', '-5'],
      { encoding: 'utf8' });
  } catch (e) { code = e.status; }
  assert.equal(code, 2);
});

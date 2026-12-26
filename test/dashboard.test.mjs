// Fase 9: dashboard/simulator/portal run production modules in the
// browser — no hardcoded outcome tables, no Node-only imports in the
// modules the pages load.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('dashboard imports production engine, outcomes computed live', () => {
  const html = read('index.html');
  assert.match(html, /from '\.\/src\/assurance\.mjs'/);
  assert.match(html, /from '\.\/src\/verifier\.mjs'/);
  assert.match(html, /validateAssurance\(/);
  assert.match(html, /TESTNET-EVIDENCE-10\.json/);
  assert.doesNotMatch(html, /const SCEN\s*=/);
  assert.doesNotMatch(html, /\['happy-path','GO'/);
  // 60-second judge flow: four live stages, computed not hardcoded.
  for (const id of ['btn-flow', 'stage-validate', 'stage-execute',
    'stage-recover', 'stage-verify'])
    assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /lifecycleTransition\('UNKNOWN', 'DRAFT'\)/);
  assert.match(html, /duplicate: \{ seen: true \}/);
  // Canonical count derived from scripts/validate.mjs, never hand-pinned.
  const canon = read('scripts/validate.mjs')
    .match(/expect (\d+) pass \/ 0 fail \/ (\d+) skipped/);
  assert.ok(canon, 'canonical JS count in validate.mjs');
  assert.match(html, new RegExp(
    `${canon[1]} pass \\/ 0 fail \\/ ${canon[2]} skipped`));
  assert.match(html, /Pilot <b>0<\/b>/);
  assert.match(html, /Never Lose Track of a/);
  assert.match(html, /500-payment payout, in plain business language/);
  assert.match(html, /SIMULATED scenario/);
});
test('portal uses production verifier + sample downloads', () => {
  const html = read('verify.html');
  assert.match(html, /from '\.\/src\/verifier\.mjs'/);
  assert.match(html, /verifyEvidence\(/);
  assert.match(html, /sample-receipt\.json/);
  assert.match(html, /VERIFIED \/ INVALID \/ INCOMPLETE \/ EXPIRED \/ UNVERIFIED/);
  assert.match(html, /not proof of payment/);
});
test('evidence page fetches committed evidence, verifier-checked', () => {
  const html = read('evidence.html');
  assert.match(html, /verifyEvidence\(/);
  assert.match(html, /TESTNET-EVIDENCE-10\.json/);
});
test('browser-loaded modules have no Node-only imports', () => {
  for (const p of ['src/assurance.mjs', 'src/chain.mjs', 'src/verifier.mjs',
    'src/evidence-receipt.mjs', 'src/validate.mjs', 'src/sha256.mjs']) {
    const src = read(p);
    assert.doesNotMatch(src, /from 'node:/, p);
    assert.doesNotMatch(src, /@stellar\/stellar-sdk/, p);
    assert.doesNotMatch(src, /\bBuffer\b/, p);
  }
});
test('simulator scenario inputs compute expected verdict classes', async () => {
  // Same inputs as index.html, run through production validateAssurance.
  const { validateAssurance } = await import('../src/assurance.mjs');
  const doc = JSON.parse(read('docs/TESTNET-EVIDENCE-10.json'));
  const a = doc.accounts, nowMs = Date.now();
  const base = { sender: a.sender, destination: a.destination, asset: 'XLM',
    amount: '10', memo: 'pay-1',
    networkPassphrase: 'Test SDF Network ; September 2015',
    expectedNetwork: 'testnet', feeStroops: 100,
    timebounds: { minTime: 0, maxTime: Math.floor(nowMs / 1000) + 300 },
    sequence: '101', idempotencyKey: 'sim-1' };
  const acct = (over = {}) => ({ exists: true, sequence: '100',
    balanceXlm: '1000', subentryCount: 1, balances: {}, ...over });
  const ev = (over = {}) => ({ fetchedAtMs: nowMs,
    senderAccount: acct(), destAccount: acct(), ...over });
  assert.equal(validateAssurance(base, ev(), { nowMs }).verdict, 'GO');
  assert.equal(validateAssurance({ ...base, amount: '99999' }, ev(),
    { nowMs }).verdict, 'WILL_FAIL');
  assert.equal(validateAssurance(base,
    { fetchedAtMs: nowMs - 3600000, senderAccount: acct(), destAccount: acct() },
    { nowMs }).verdict, 'UNVERIFIED');
});

// Fase 2+3 (25 Dec 2026): operator pilot onboarding/feedback/
// integration-time measurement (pilot stays 0 — dry runs and feedback
// are not pilots) and MPP/x402 adapter E2E composition. The x402/MPP
// legs use in-process fixtures only: they prove the assurance pipeline
// composes around the mapping-only adapters, NOT wire compatibility
// with any facilitator or MPP peer (see docs/MPP-X402-AUDIT-20261225.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DuplicateGuard, MemoryGuardStore, reservePlan, reconcile,
  validatePaymentInput, verifySettlement, x402RequirementToPreflight,
  x402SettleToRecovery, mppChallengeToPreflight, mppReceiptToRecovery }
  from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const DST = 'GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI';
const SECRET = 'S' + 'A'.repeat(55);
const HASH = 'a'.repeat(64);

function runPilot(args) {
  const dir = mkdtempSync(join(tmpdir(), 'praesidium-pilot-'));
  let code = 0, stdout = '', stderr = '';
  try {
    stdout = execFileSync('node', [join(ROOT, 'scripts/pilot.mjs'), ...args],
      { cwd: dir, encoding: 'utf8' });
  } catch (e) { code = e.status; stdout = e.stdout || ''; stderr = e.stderr || ''; }
  return { dir, code, stdout, stderr };
}

test('pilot: bare command runs on labelled EXAMPLE defaults, writes md+json, pilot 0', () => {
  const { dir, code, stdout } = runPilot([]);
  assert.equal(code, 0, stdout);
  assert.match(stdout, /EXAMPLE defaults used/);
  assert.match(stdout, /Pilot count before this run: 0/);
  assert.match(stdout, /dry run, not a pilot/);
  const json = JSON.parse(readFileSync(join(dir, 'pilot-result.json'), 'utf8'));
  assert.equal(json.kind, 'dry-run');
  assert.equal(json.customerPilotCountBeforeRun, 0);
  assert.equal(json.verdict, 'PASS');
  assert.equal(json.controls.duplicateReservation, 'refused');
  assert.equal(json.signedOrSubmittedByScript, false);
  assert.ok(json.defaultsUsed.includes('destination'));
  assert.equal(json.integrationMinutes.reportedTotal, null); // never invented
  assert.ok(existsSync(join(dir, 'pilot-result.md')));
});

test('pilot: operator + stage minutes measured/reported, total sums reported only', () => {
  const { dir, code } = runPilot(['--operator', 'Acme Payouts', '--network', 'testnet',
    '--sender', SRC, '--destination', DST, '--amount', '25', '--asset', 'XLM',
    '--memo', 'pay-1', '--key', 'acme-pay-1',
    '--minutes-install', '4', '--minutes-dry-run', '2', '--minutes-wiring', '35']);
  assert.equal(code, 0);
  const json = JSON.parse(readFileSync(join(dir, 'pilot-result.json'), 'utf8'));
  assert.equal(json.operator, 'Acme Payouts');
  assert.deepEqual(json.defaultsUsed, []);
  assert.equal(json.integrationMinutes.install, 4);
  assert.equal(json.integrationMinutes['first-payout'], null);
  assert.equal(json.integrationMinutes.reportedTotal, 41);
  const md = readFileSync(join(dir, 'pilot-result.md'), 'utf8');
  assert.match(md, /Onboarding checklist/);
  assert.match(md, /Severity: <blocker \| major \| minor \| none>/);
  assert.match(md, /persistent duplicate-guard store/);
});

test('pilot: invalid network/minutes/issuer combos exit 2; overwrite refused', () => {
  assert.equal(runPilot(['--network', 'mainnet-ish']).code, 2);
  assert.equal(runPilot(['--minutes-wiring', '-3']).code, 2);
  assert.equal(runPilot(['--asset', 'XLM', '--issuer', SRC]).code, 2);
  assert.equal(runPilot(['--asset', 'USDC']).code, 2); // issuer required
  assert.equal(runPilot(['--asset', 'USDC', '--issuer', 'nope']).code, 2);
  assert.equal(runPilot(['--started-at', 'not-a-date']).code, 2);
  const first = runPilot([]);
  assert.equal(first.code, 0);
  let code = 0;
  try {
    execFileSync('node', [join(ROOT, 'scripts/pilot.mjs')],
      { cwd: first.dir, encoding: 'utf8' });
  } catch (e) { code = e.status; }
  assert.equal(code, 2); // refuses to overwrite md/json without --force
});

test('pilot: issued asset carries CODE:ISSUER into the reserved payout', () => {
  const { dir, code } = runPilot(['--sender', SRC, '--destination', DST,
    '--asset', 'USDC', '--issuer', SRC, '--amount', '10', '--key', 'k-usdc']);
  assert.equal(code, 0);
  const json = JSON.parse(readFileSync(join(dir, 'pilot-result.json'), 'utf8'));
  assert.equal(json.payout.asset, `USDC:${SRC}`);
});

// Shared assurance pipeline the operator wires around either adapter:
// map -> validate (fail-closed) -> reserve (duplicate refused) ->
// settle/receipt classification -> ledger-proof verify + reconcile.
function pipeline(preflight, sender = SRC) {
  const v = validatePaymentInput(preflight);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  const payout = { sender, destination: preflight.destination,
    asset: v.asset, amount: preflight.amount, memo: preflight.memo,
    idempotencyKey: preflight.idempotencyKey };
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const plan = { sender, steps: [{ step: 1, signer: sender, payments: [payout] }] };
  assert.equal(reservePlan(plan, guard, 'e2e-operator').reserved, true);
  assert.equal(reservePlan(plan, guard, 'e2e-operator').reserved, false,
    'duplicate reservation must be refused');
  const tx = { hash: HASH, successful: true, ledger: 123,
    source_account: sender, memo: payout.memo, memo_type: 'text' };
  const ops = [{ type: 'payment', source_account: sender, to: payout.destination,
    asset_type: 'native', amount: `${payout.amount}.0000000` }];
  assert.equal(verifySettlement(payout, tx, ops).proven, true);
  const rec = reconcile([payout], [{ ...payout, hash: HASH, successful: true }]);
  assert.equal(rec.summary.settled, 1);
  return payout;
}

test('x402 E2E (fixture): requirement -> validate -> reserve -> settle -> verify', () => {
  const pre = x402RequirementToPreflight({ payTo: DST, maxAmountRequired: '5',
    assetCode: 'XLM', memo: 'x402-1', nonce: 'nonce-1' });
  assert.equal(pre.idempotencyKey, 'nonce-1');
  pipeline(pre);
  const ok = x402SettleToRecovery({ success: true, transaction: HASH });
  assert.equal(ok.status, 'success'); assert.equal(ok.hash, HASH);
  assert.match(ok.action, /verify settlement against ledger/);
});

test('x402: ambiguous settle is UNKNOWN (not failed); explicit failure is failed', () => {
  assert.equal(x402SettleToRecovery({}).status, 'unknown');
  assert.equal(x402SettleToRecovery({ status: 'pending' }).status, 'unknown');
  assert.match(x402SettleToRecovery({}).action, /never blind-retry/);
  assert.equal(x402SettleToRecovery({ success: false }).status, 'failed');
  assert.equal(x402SettleToRecovery({ status: 'error' }).status, 'failed');
});

test('MPP E2E (fixture): challenge -> validate -> reserve -> receipt -> verify', () => {
  const pre = mppChallengeToPreflight({ recipient: DST, amount: '2',
    currency: 'XLM', reference: 'mpp-1', challengeId: 'chal-1' });
  assert.equal(pre.adapterSource, 'mpp-challenge-adapter');
  assert.equal('source' in pre, false); // would collide with sender validation
  assert.equal(pre.idempotencyKey, 'chal-1');
  pipeline(pre);
  assert.equal(mppReceiptToRecovery({ status: 'success', hash: HASH }).status, 'success');
  assert.equal(mppReceiptToRecovery({ status: 'failed', hash: HASH }).status, 'failed');
  assert.equal(mppReceiptToRecovery({ status: 'pending' }).status, 'unknown');
  assert.match(mppReceiptToRecovery({}).action, /never blind-retry/);
});

test('MPP/x402 mapping-only boundary: secrets refused, wire fields not preserved, no signing', () => {
  assert.throws(() => x402RequirementToPreflight({ payTo: SECRET }), /secret key refused/);
  assert.throws(() => mppChallengeToPreflight({ recipient: SECRET }), /secret key refused/);
  // Scheme/network/expiry-style wire fields are dropped, not carried:
  // the output is a preflight input only (mapping-only, audited as such).
  const pre = x402RequirementToPreflight({ payTo: DST, amount: '1',
    scheme: 'exact', network: 'stellar-testnet', maxTimeoutSeconds: 60 });
  assert.equal('scheme' in pre, false);
  assert.equal('network' in pre, false);
  assert.equal('signed' in pre, false);
  assert.equal('submitted' in pre, false);
  // Absent nonce/challenge id => no hard duplicate protection downstream.
  assert.equal(pre.idempotencyKey, null);
  assert.equal(mppChallengeToPreflight({ recipient: DST, amount: '1' }).idempotencyKey, null);
  // Invalid shapes pass the mapper but fail closed at validation.
  const bad = mppChallengeToPreflight({ recipient: 'nope', amount: 'abc' });
  assert.equal(validatePaymentInput(bad).ok, false);
});

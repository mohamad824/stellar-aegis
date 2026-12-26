// Fail-safe deployment config (26 Dec 2026): permissive default is
// never silent; strict-default and explicit-config modes prevent a
// multi-operator deployment silently running the weak configuration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { inspectTransaction, evaluateFirewall } from '../src/top5.mjs';
import { normalizePaymentInstruction, evaluatePolicy }
  from '../src/ecosystem.mjs';
import { resolveDeploymentMode } from '../src/deployment-mode.mjs';

function inspection() {
  const kp = S.Keypair.random(), dst = S.Keypair.random();
  const tx = new S.TransactionBuilder(new S.Account(kp.publicKey(), '100'),
    { fee: '100', networkPassphrase: S.Networks.TESTNET })
    .addOperation(S.Operation.payment(
      { destination: dst.publicKey(), asset: S.Asset.native(), amount: '1.5' }))
    .setTimeout(300).build();
  return inspectTransaction(tx.toXDR(),
    { networkPassphrase: S.Networks.TESTNET });
}
const cleanEnv = {};

test('permissive default ALLOWs only with structured high warnings', () => {
  const seen = [];
  const r = evaluateFirewall({}, inspection(),
    { env: cleanEnv, onWarning: w => seen.push(w) });
  assert.equal(r.decision, 'ALLOW');
  assert.equal(r.deploymentMode, 'single-operator');
  const codes = r.warnings.map(w => w.code);
  assert.ok(codes.includes('SINGLE_OPERATOR_PERMISSIVE_MODE'));
  assert.ok(codes.includes('PLAIN_UNSIGNED_POLICY'));
  assert.ok(r.warnings.every(w => w.severity === 'high' && w.detail));
  assert.deepEqual(seen.map(w => w.code), codes);
});

test('strict alias + strict-default env require signed policy', () => {
  let r = evaluateFirewall({}, inspection(),
    { deploymentMode: 'strict', env: cleanEnv });
  assert.equal(r.decision, 'DENY');
  assert.ok(r.reasons.includes('SIGNED_POLICY_REQUIRED'));
  r = evaluateFirewall({}, inspection(),
    { env: { PRAESIDIUM_STRICT_DEFAULT: '1' } });
  assert.equal(r.decision, 'DENY');
  assert.ok(r.reasons.includes('SIGNED_POLICY_REQUIRED'));
  r = evaluateFirewall({}, inspection(),
    { env: { PRAESIDIUM_DEPLOYMENT_MODE: 'multi-operator' } });
  assert.equal(r.decision, 'DENY');
});

test('explicit-config required: unconfigured deployment fails closed', () => {
  const r = evaluateFirewall({}, inspection(),
    { env: cleanEnv, requireExplicitDeploymentMode: true });
  assert.equal(r.decision, 'DENY');
  assert.ok(r.reasons.includes('DEPLOYMENT_MODE_NOT_CONFIGURED'));
  const r2 = evaluateFirewall({}, inspection(),
    { env: { PRAESIDIUM_REQUIRE_EXPLICIT_DEPLOYMENT_MODE: '1' } });
  assert.equal(r2.decision, 'DENY');
  // Explicit single-operator is a deliberate, warned choice.
  const r3 = evaluateFirewall({}, inspection(),
    { deploymentMode: 'single-operator', env: cleanEnv,
      requireExplicitDeploymentMode: true });
  assert.equal(r3.decision, 'ALLOW');
  assert.ok(r3.warnings.length > 0);
});

test('evaluatePolicy carries the same warnings + fail-safe', () => {
  const ins = normalizePaymentInstruction({ sender: 'G' + 'A'.repeat(55),
    destination: 'G' + 'B'.repeat(55), asset: 'XLM', amount: '1',
    network: 'testnet', idempotencyKey: 'k1' });
  const d = evaluatePolicy({}, ins, { env: cleanEnv });
  assert.ok(d.warnings.some(
    w => w.code === 'SINGLE_OPERATOR_PERMISSIVE_MODE'));
  const strict = evaluatePolicy({}, ins,
    { env: { PRAESIDIUM_STRICT_DEFAULT: '1' } });
  assert.equal(strict.decision, 'DENY');
  assert.equal(resolveDeploymentMode({ env: cleanEnv }).source,
    'permissive-default');
});

test('production startup fails closed without mandatory strict mode', async () => {
  const { assertProductionDeployment } =
    await import('../src/deployment-mode.mjs');
  const { createAegisServer } = await import('../src/rest.mjs');
  // Production declared, mode omitted -> refuse (never permissive).
  assert.throws(() => assertProductionDeployment(
    { env: { PRAESIDIUM_PRODUCTION: '1' } }),
    /refusing production startup/);
  assert.throws(() => assertProductionDeployment(
    { env: { NODE_ENV: 'production' } }),
    /refusing production startup/);
  // Explicit single-operator is still refused in production.
  assert.throws(() => assertProductionDeployment(
    { deploymentMode: 'single-operator',
      env: { PRAESIDIUM_PRODUCTION: '1' } }),
    /refusing production startup/);
  // Unknown mode refused; strict-default alone is not explicit config.
  assert.throws(() => assertProductionDeployment(
    { env: { PRAESIDIUM_PRODUCTION: '1',
      PRAESIDIUM_DEPLOYMENT_MODE: 'banana' } }),
    /refusing production startup/);
  assert.throws(() => assertProductionDeployment(
    { env: { PRAESIDIUM_PRODUCTION: '1',
      PRAESIDIUM_STRICT_DEFAULT: '1' } }),
    /refusing production startup/);
  // Explicit multi-operator/strict passes.
  for (const mode of ['multi-operator', 'strict']) {
    const r = assertProductionDeployment(
      { env: { PRAESIDIUM_PRODUCTION: '1',
        PRAESIDIUM_DEPLOYMENT_MODE: mode } });
    assert.equal(r.production, true); assert.equal(r.mode, mode);
  }
  // REST server construction enforces it; local stays a no-op.
  assert.throws(() => createAegisServer(
    { env: { PRAESIDIUM_PRODUCTION: '1' } }),
    /refusing production startup/);
  const server = createAegisServer({ env: {} });
  server.close();
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { inspectTransaction, preSigningDecision, evaluateFirewall, detectThreats,
  RecoveryAutopilot, issueCertificate, verifyCertificate, multiNodeSimulation,
  redTeamScenarios } from '../src/top5.mjs';

function makeTx({ amount = '1.5', memo = 'hi' } = {}) {
  const kp = S.Keypair.random(), dst = S.Keypair.random();
  const tx = new S.TransactionBuilder(new S.Account(kp.publicKey(), '100'),
    { fee: '100', networkPassphrase: S.Networks.TESTNET })
    .addOperation(S.Operation.payment({ destination: dst.publicKey(), asset: S.Asset.native(), amount }))
    .addMemo(S.Memo.text(memo)).setTimeout(300).build();
  return { xdr: tx.toXDR(), src: kp.publicKey(), dst: dst.publicKey() };
}

test('inspect + fingerprint + ALLOW only with complete state', () => {
  const { xdr, src, dst } = makeTx();
  const ins = inspectTransaction(xdr, { networkPassphrase: S.Networks.TESTNET,
    intent: { source: src, destination: dst, asset: 'XLM', amount: '1.5', memo: 'hi' } });
  assert.equal(ins.ok, true); assert.match(ins.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(preSigningDecision({ inspection: ins }).decision, 'UNKNOWN');
  assert.equal(preSigningDecision({ inspection: ins, alreadyExecuted: false, evidenceValid: true }).decision, 'ALLOW');
  assert.equal(preSigningDecision({ inspection: ins, alreadyExecuted: true, evidenceValid: true }).decision, 'DENY');
});

test('substitution / wrong network / malformed fail closed', () => {
  const { xdr } = makeTx();
  const sub = inspectTransaction(xdr, { networkPassphrase: S.Networks.TESTNET,
    intent: { destination: S.Keypair.random().publicKey() } });
  assert.ok(sub.findings.includes('DESTINATION_SUBSTITUTION'));
  assert.equal(preSigningDecision({ inspection: sub, alreadyExecuted: false, evidenceValid: true }).decision, 'DENY');
  const wn = inspectTransaction(xdr, { networkPassphrase: S.Networks.PUBLIC, intent: { networkPassphrase: S.Networks.TESTNET } });
  assert.ok(wn.findings.includes('WRONG_NETWORK'));
  assert.notEqual(wn.fingerprint, inspectTransaction(xdr, { networkPassphrase: S.Networks.TESTNET }).fingerprint);
  assert.equal(inspectTransaction('!!!', { networkPassphrase: S.Networks.TESTNET }).decision, 'DENY');
  assert.equal(inspectTransaction(null, {}).decision, 'UNKNOWN');
});

test('firewall allowlist, velocity, approvals', () => {
  const { xdr, dst } = makeTx();
  const ins = inspectTransaction(xdr, { networkPassphrase: S.Networks.TESTNET });
  assert.equal(evaluateFirewall({ destinationAllowlist: [dst] }, ins).decision, 'ALLOW');
  assert.equal(evaluateFirewall({ destinationAllowlist: [] }, ins).decision, 'DENY');
  assert.equal(evaluateFirewall({ requiredApprovals: 2 }, ins, { approvals: ['a'] }).decision, 'REAPPROVAL_REQUIRED');
  assert.equal(evaluateFirewall({ velocityLimit: { count: 1, windowMs: 60000 } }, ins,
    { recentPayments: [Date.now()] }).decision, 'DENY');
});

test('threat detection deterministic', () => {
  const e = { sender: 'A', destination: 'B', asset: 'XLM', amount: '1', idempotencyKey: 'k' };
  const r = detectThreats([e, e, { ...e, destination: 'C', expectedDestination: 'B' }]);
  assert.ok(r.riskScore >= 40); assert.equal(r.confidence, 'deterministic-rule');
});

test('autopilot never blind-retries UNKNOWN', async () => {
  const ap = new RecoveryAutopilot({ lookup: async () => null });
  ap.track('c1', { hash: 'abc' });
  const r = await ap.reconcile('c1');
  assert.equal(r.state, 'UNKNOWN'); assert.equal(r.action, 'WAIT_NO_RETRY');
  const ap2 = new RecoveryAutopilot({ lookup: async () => ({ successful: true }) });
  ap2.track('c2', { hash: 'abc' });
  assert.equal((await ap2.reconcile('c2')).state, 'CONFIRMED');
});

test('certificate tamper detected, destination hashed', () => {
  const c = issueCertificate({ txHash: 'h', network: 'testnet', ledger: 1, reservationId: 'r',
    asset: 'XLM', amount: '1', destination: 'GABC', status: 'CONFIRMED', evidenceHash: 'e' });
  assert.equal(verifyCertificate(c).result, 'VERIFIED');
  assert.equal(verifyCertificate({ ...c, amount: '999' }).result, 'INVALID');
  assert.ok(!JSON.stringify(c).includes('GABC'));
});

test('multi-node 1000 concurrent: one winner per key; partition fail-closed', async () => {
  const r = await multiNodeSimulation({ requests: 1000, nodes: 4 });
  assert.equal(r.winners, 10); assert.equal(r.exactlyOnePerKey, true);
  const p = await multiNodeSimulation({ requests: 100, partition: true });
  assert.equal(p.winners, 0); assert.equal(p.failClosed, 100);
});

test('red team matrix = 100 scenarios', () => {
  assert.equal(redTeamScenarios().length, 100);
});

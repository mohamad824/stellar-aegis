// Final security & production hardening (Zul 24 Dec 2026): staged
// recovery repair verification, receipt integrity/replay, adversarial
// settlement. Operator-run evidence, not independent validation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RecoveryCase, collectPreconditionEvidence } from '../src/engines/recovery-verification.mjs';
import { verifySettlement } from '../src/engines/settlement.mjs';
import { sealReceipt, verifyReceipt, ReceiptReplayRegistry } from '../src/evidence-receipt.mjs';

const SRC = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const DST = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ';
const ASSET = 'USDC:GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCQ';
const payout = { sender: SRC, destination: DST, asset: ASSET, amount: '25',
  memo: 'salary', idempotencyKey: 'pay-1' };
const account = (id, fetchedAtMs, balances) => ({ account: id, exists: true,
  sequence: 100, ledger: 50000, fetchedAtMs, balances });
const balance = (asset, amount, limit) => ({ asset, balance: amount, limit,
  authorized: true, authRequired: true });
const evidence = nowMs => ({
  sender: account(SRC, nowMs, [balance(ASSET, '100', '1000')]),
  recipient: account(DST, nowMs, [balance(ASSET, '0', '1000')]),
  nowMs, maxAgeMs: 60000, operatorAuthorized: true, authorizationId: 'auth-1',
});
const tx = (successful = true, hash = 'settle-hash') => ({
  hash, successful, ledger: 50001, source_account: SRC, memo: 'salary' });
const ops = () => [{ type: 'payment', to: DST, asset_type: 'credit_alphanum4',
  asset_code: 'USDC', asset_issuer: ASSET.split(':')[1], amount: '25.0000000' }];

function repairedCase() {
  const c = new RecoveryCase(payout, 'op_no_trust', 0);
  assert.equal(c.classifyRepair(1).state, 'REPAIR_REQUIRED');
  assert.equal(c.proposeRepair({ operatorAuthorized: true, nowMs: 2 }).state, 'REPAIR_PROPOSED');
  return c;
}
const executed = c => c.recordRepairExecuted({ operatorId: 'op',
  repairTxHash: 'repair', explicitAuthorization: true, submittedAtMs: 3 });

test('recovery: plan and submission are not proof; verified repair eligible', () => {
  const c = repairedCase();
  assert.equal(c.verifyPreconditions(evidence(10)).ok, false);
  assert.equal(executed(c).state, 'REPAIR_EXECUTED_BY_OPERATOR');
  assert.equal(c.proposeReissue(evidence(10)).ok, false);
  assert.equal(c.verifyPreconditions(evidence(10)).state, 'REISSUE_ELIGIBLE');
  assert.ok(c.audit.some(e => e.to === 'REPAIR_VERIFIED' && e.accepted));
  assert.equal(c.proposeReissue(evidence(20)).state, 'REISSUE_PROPOSED');
  assert.equal(c.verifySettlement(tx(false), ops(), 21).ok, false);
  assert.equal(c.verifySettlement(tx(), ops(), 22).state, 'SETTLEMENT_VERIFIED');
});

test('recovery: unverified trustline/balance/unknown/stale fail closed', () => {
  const cases = [
    ev => { ev.recipient = account(DST, 10, [balance('XLM', '10', null)]); },
    ev => { ev.recipient = account(DST, 10, [balance(ASSET, '990', '1000')]); },
    ev => { ev.recipient.balances[0].authorized = false; },
    ev => { ev.recipient.balances[0].authRequired = null; },
    ev => { ev.sender = account(SRC, 10, [balance(ASSET, '10', '1000')]); },
    ev => { ev.recipient.exists = null; },
    ev => { ev.recipient = account(DST, 10, [balance(ASSET, '0', '1000')]); ev.nowMs = 1000000; },
    ev => { ev.operatorAuthorized = false; },
  ];
  for (const mutate of cases) {
    const c = repairedCase();
    executed(c);
    const ev = evidence(10);
    mutate(ev);
    assert.equal(c.verifyPreconditions(ev).ok, false);
    assert.equal(c.state, 'REPAIR_EXECUTED_BY_OPERATOR');
  }
  for (const cls of ['unknown', 'op_bad_auth', 'ambiguous', 'op_not_authorized']) {
    const c = new RecoveryCase(payout, cls, 0);
    assert.equal(c.classifyRepair(1).state, 'ESCALATED', cls);
  }
});

test('recovery evidence collector: Horizon timeout is unknown, 404 is missing', async () => {
  const timeout = async () => { throw new Error('timeout'); };
  const ev = await collectPreconditionEvidence(payout,
    { fetchFn: timeout, nowMs: 10, operatorAuthorized: true, authorizationId: 'a' });
  assert.equal(ev.sender.exists, null);
  assert.equal(ev.recipient.exists, null);
  const missing = async () => ({ ok: false, status: 404 });
  const ev2 = await collectPreconditionEvidence(payout,
    { fetchFn: missing, nowMs: 10, operatorAuthorized: true, authorizationId: 'a' });
  assert.equal(ev2.sender.exists, false);
});

test('settlement adversarial: forged/wrong/ambiguous rejected, bound index proven', () => {
  assert.equal(verifySettlement(payout, tx(), ops()).proven, true);
  for (const mutate of [
    o => { o[0].to = SRC; },
    o => { o[0].amount = '26'; },
    o => { o[0].source_account = DST; },
    o => { o.length = 0; },
  ]) {
    const o = ops();
    mutate(o);
    assert.equal(verifySettlement(payout, tx(), o).proven, false);
  }
  const wrongMemo = { ...tx(), memo: 'other' };
  assert.equal(verifySettlement(payout, wrongMemo, ops()).proven, false);
  const ambiguous = [...ops(), ...ops()];
  assert.equal(verifySettlement(payout, tx(), ambiguous).outcome, 'ambiguous');
  assert.equal(verifySettlement(payout, tx(), ambiguous, 1).operationIndex, 1);
});

const receiptFixture = status => sealReceipt({
  paymentId: 'pay-1', sender: SRC, destination: DST, asset: ASSET,
  amount: '25', memo: 'salary', idempotencyKey: 'pay-1',
  preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
  status, transactionHash: 'settle-hash', operationIndex: 0, ledger: 50001,
  ledgerVerificationResult: 'proven',
  recoveryActions: ['recipient_adds_trustline'],
  reconciliationResult: 'matched',
  issuedAtMs: 1000, evidenceFetchedAtMs: 900, evidenceFreshnessMs: 60000,
});

test('receipt integrity, tamper, proposed-not-proven, replay registry', () => {
  const verified = receiptFixture('VERIFIED');
  assert.equal(verifyReceipt(verified, verified.integrityDigest).ok, true);
  // Cross-language vector: identical fixture in Rust
  // (rust/tests/final_hardening.rs) seals to this exact digest.
  assert.equal(verified.integrityDigest, CROSS_LANGUAGE_DIGEST);
  assert.equal(verifyReceipt({ ...verified, amount: '26' }).ok, false);
  assert.equal(verifyReceipt(receiptFixture('PROPOSED')).ok, false);
  const registry = new ReceiptReplayRegistry();
  assert.equal(registry.register(verified).ok, true);
  assert.equal(registry.register(verified).ok, false);
  const duplicateOp = sealReceipt({ ...verified, paymentId: 'pay-2',
    idempotencyKey: 'pay-2', integrityDigest: '' });
  assert.equal(registry.register(duplicateOp).ok, false);
});

const CROSS_LANGUAGE_DIGEST = '36dc9801d82d937a6b12eaa985e41613a589c8b5ab1c3e3afd5b2dbb140567f2';

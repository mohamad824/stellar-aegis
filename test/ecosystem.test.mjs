import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DuplicateGuard } from '../src/engines/guard.mjs';
import {
  ECOSYSTEM_POSITIONING, normalizePaymentInstruction, evaluatePolicy,
  CrossSystemIdempotencyGuard, reconcileIndependent,
  issueVerifiableReceipt, verifyVerifiableReceipt,
  ExecutionAuthorizationGate, createSdpAdapter, runComparativeValidation,
} from '../src/ecosystem.mjs';

const policy = { version: 'v1', maxPerTransaction: '1000',
  recipientAllowlist: ['GSELLER'], assetAllowlist: ['USDC:GISSUER'],
  networkAllowlist: ['testnet'], requiredApprovals: 1,
  roleSeparation: true };
const mk = (id = 'pay-1', amount = '25') => normalizePaymentInstruction({
  externalSystem: 'stellar-disbursement-platform', externalId: id,
  sender: 'GSENDER', destination: 'GSELLER', asset: 'USDC:GISSUER',
  amount, network: 'testnet', initiatedBy: 'initiator-1' });
const approve = ins => ({ approvals: [{ approver: 'approver-1',
  instructionFingerprint: ins.fingerprint }] });

test('ecosystem positioning complements, never replaces, Stellar infra', () => {
  assert.match(ECOSYSTEM_POSITIONING.category, /Independent Payment Assurance/);
  assert.ok(ECOSYSTEM_POSITIONING.doesNotReplace
    .some(s => /channel-account/.test(s)));
});

test('policy-as-code allows a compliant, approved instruction', () => {
  const ins = mk();
  const d = evaluatePolicy(policy, ins, approve(ins));
  assert.equal(d.decision, 'ALLOW');
  assert.equal(d.policyVersion, 'v1');
  assert.ok(d.decisionDigest);
});

test('policy fails closed: limit, allowlists, unversioned policy', () => {
  assert.equal(evaluatePolicy(policy, mk('a', '5000'),
    approve(mk('a', '5000'))).decision, 'DENY');
  assert.equal(evaluatePolicy({ ...policy, version: '' }, mk(),
    approve(mk())).decision, 'DENY');
  const other = normalizePaymentInstruction({ externalId: 'b',
    sender: 'GSENDER', destination: 'GOTHER', asset: 'USDC:GISSUER',
    amount: '1', network: 'testnet' });
  assert.equal(evaluatePolicy(policy, other, approve(other)).decision, 'DENY');
});

test('policy approval must bind exact content; role separation enforced', () => {
  const ins = mk();
  const wrong = evaluatePolicy(policy, ins, { approvals: [{
    approver: 'approver-1', instructionFingerprint: 'f'.repeat(64) }] });
  assert.equal(wrong.decision, 'DENY');
  const self = evaluatePolicy(policy, ins, { approvals: [{
    approver: 'initiator-1', instructionFingerprint: ins.fingerprint }] });
  assert.equal(self.decision, 'DENY');
  assert.ok(self.reasons.some(r => r.rule === 'policy.roleSeparation'));
});

test('cross-system idempotency: 32 concurrent instructions, one reservation', () => {
  const guard = new CrossSystemIdempotencyGuard();
  const ins = mk();
  const results = Array.from({ length: 32 },
    () => guard.reserveInstruction(ins));
  assert.equal(results.filter(r => r.reserved).length, 1);
  assert.equal(results.filter(r => r.outcome === 'duplicate_instruction').length, 31);
});

test('cross-system idempotency survives restart via durable file store', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'praesidium-eco-')), 'guard.json');
  const ins = mk();
  assert.equal(new CrossSystemIdempotencyGuard(new DuplicateGuard(file))
    .reserveInstruction(ins).reserved, true);
  // New process/instance over the same durable store: still duplicate.
  assert.equal(new CrossSystemIdempotencyGuard(new DuplicateGuard(file))
    .reserveInstruction(ins).reserved, false);
});

test('duplicate tx hash is distinguished from duplicate business instruction', () => {
  const guard = new CrossSystemIdempotencyGuard();
  const ins = mk();
  assert.equal(guard.classifyObservation(ins,
    { txHash: 'a' }, { txHash: 'a' }).kind, 'duplicate_transaction_hash');
  assert.equal(guard.classifyObservation(ins,
    { txHash: 'b' }, { txHash: 'a' }).kind, 'duplicate_business_instruction');
});

test('idempotency store failure fails closed', () => {
  const broken = { reserve() { throw new Error('db down'); } };
  const r = new CrossSystemIdempotencyGuard(broken).reserveInstruction(mk());
  assert.equal(r.reserved, false);
  assert.equal(r.outcome, 'store_unavailable');
});

test('independent reconciliation detects every mismatch class', () => {
  const ins = mk();
  const ev = over => ({ paymentIdentity: ins.paymentIdentity,
    successful: true, destination: 'GSELLER', asset: 'USDC:GISSUER',
    amount: '25', txHash: 'h1', ledger: 10, ...over });
  assert.equal(reconcileIndependent([ins], [ev({})]).rows[0].status,
    'SETTLED_VERIFIED');
  assert.equal(reconcileIndependent([ins], [ev({}), ev({ txHash: 'h2' })])
    .rows[0].status, 'DUPLICATE_PAYOUT');
  assert.equal(reconcileIndependent([ins], [ev({ amount: '24.9999999' })])
    .rows[0].status, 'INCORRECT_AMOUNT');
  assert.equal(reconcileIndependent([ins], [ev({ destination: 'GX' })])
    .rows[0].status, 'INCORRECT_DESTINATION');
  assert.equal(reconcileIndependent([ins], []).rows[0].status,
    'MISSING_EVIDENCE');
  assert.equal(reconcileIndependent([ins],
    [{ paymentIdentity: ins.paymentIdentity, status: 'UNKNOWN' }])
    .rows[0].status, 'UNRESOLVED_UNKNOWN');
});

test('verifiable receipt: tamper rejected; digest alone never proves payment', () => {
  const ins = mk();
  const evidence = { paymentIdentity: ins.paymentIdentity, successful: true,
    destination: 'GSELLER', asset: 'USDC:GISSUER', amount: '25',
    txHash: 'h1', ledger: 10, operationIndex: 0 };
  const receipt = issueVerifiableReceipt({ instruction: ins,
    reconciliation: { status: 'SETTLED_VERIFIED' },
    ledgerEvidence: evidence });
  assert.deepEqual(
    (({ integrity, settlement }) => [integrity, settlement])(
      verifyVerifiableReceipt(receipt, evidence)),
    ['VERIFIED', 'VERIFIED']);
  assert.equal(verifyVerifiableReceipt(receipt).settlement, 'UNVERIFIED');
  const tampered = { ...receipt,
    instructed: { ...receipt.instructed, amount: '2500' } };
  assert.equal(verifyVerifiableReceipt(tampered, evidence).integrity, 'INVALID');
});

test('execution authorization gate: single-use, bound, expiring', () => {
  const ins = mk();
  const gate = new ExecutionAuthorizationGate();
  const decision = evaluatePolicy(policy, ins, approve(ins));
  const { issued, authorization } = gate.issue(
    { instruction: ins, policyDecision: decision, nowMs: 1000 });
  assert.equal(issued, true);
  assert.equal(gate.consume(authorization, mk('other'),
    { nowMs: 1001 }).consumed, false);
  assert.equal(gate.consume(authorization, ins,
    { nowMs: 1001 }).consumed, true);
  assert.equal(gate.consume(authorization, ins,
    { nowMs: 1002 }).outcome, 'replay_or_unknown');
  const again = gate.issue({ instruction: ins, policyDecision: decision,
    ttlMs: 10, nowMs: 2000 }).authorization;
  assert.equal(gate.consume(again, ins, { nowMs: 3000 }).outcome, 'expired');
  assert.equal(gate.issue({ instruction: ins,
    policyDecision: { decision: 'DENY' } }).issued, false);
});

test('SDP adapter maps instructions without claiming direct integration', () => {
  const adapter = createSdpAdapter({ policy });
  assert.equal(adapter.directIntegrationClaim, false);
  assert.match(adapter.limitation, /operator-run SDP 7\.2\.0 testnet/);
  assert.match(adapter.limitation, /not a third-party tenant, not production/);
  const ins = mk('sdp-1');
  const out = adapter.receiveInstruction({
    id: 'sdp-1', distributionAccount: 'GSENDER', receiver: 'GSELLER',
    asset: 'USDC:GISSUER', amount: '25',
  }, { initiatedBy: 'initiator-1', approvals: approve(ins).approvals });
  assert.equal(out.policyDecision.decision, 'ALLOW');
  assert.equal(out.reservation.reserved, true);
  assert.equal(out.authorization.issued, true);
  const dup = adapter.receiveInstruction({
    id: 'sdp-1', distributionAccount: 'GSENDER', receiver: 'GSELLER',
    asset: 'USDC:GISSUER', amount: '25',
  }, { initiatedBy: 'initiator-1', approvals: approve(ins).approvals });
  assert.equal(dup.reservation.reserved, false);
  const { reconciliation, receipt } = adapter.reconcileAndReceipt(
    out.instruction, [{ paymentIdentity: out.instruction.paymentIdentity,
      successful: true, destination: 'GSELLER', asset: 'USDC:GISSUER',
      amount: '25', txHash: 'h9', ledger: 11, operationIndex: 0 }]);
  assert.equal(reconciliation.status, 'SETTLED_VERIFIED');
  assert.ok(receipt.integrityDigest);
});

test('comparative validation is labelled simulation with measured overhead', () => {
  const r = runComparativeValidation();
  assert.equal(r.evidenceType, 'SIMULATION');
  assert.match(r.baselineModel, /not a measurement of SDP/);
  const dup = r.scenarios.find(s => s.name.includes('duplicate'));
  assert.equal(dup.praesidiumReservations, 1);
  assert.equal(dup.praesidiumDuplicatesBlocked, 31);
  for (const s of r.scenarios)
    assert.equal(typeof s.praesidiumOverheadMs, 'number');
});

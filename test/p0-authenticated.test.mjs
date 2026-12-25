// P0 regression tests (25 Dec 2026): Signed Proof Certificate,
// Authenticated Approval & Policy, Persistent Recovery Autopilot.
// Each test pins a gap that existed before: digest-only forgeable
// certificates, plain-string approvals / unsigned policies, and an
// in-memory-only autopilot that forgot UNKNOWN cases on restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import * as S from '@stellar/stellar-sdk';
import { inspectTransaction, evaluateFirewall, issueCertificate,
  verifyCertificate } from '../src/top5.mjs';
import { generateOperatorKeyPair, issueApproval, verifyApproval,
  signPolicy, verifySignedPolicy, policyDigestOf,
  ApprovalReplayRegistry, operatorPrivateKeyFromEnv }
  from '../src/operator-auth.mjs';
import { PersistentRecoveryAutopilot, FileApprovalReplayRegistry }
  from '../src/persistent-recovery.mjs';
import { canonicalJson } from '../src/chain.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'praesidium-p0-'));
const certFields = { txHash: 'ab'.repeat(32), network: 'testnet',
  ledger: 123, reservationId: 'r1', asset: 'XLM', amount: '25',
  destination: 'GDESTINATION', status: 'CONFIRMED',
  evidenceHash: 'cd'.repeat(32) };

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

// --- P0-1 Signed Proof Certificate -----------------------------------

test('P0-1 unsigned certificate issuance is refused; digest-only forgery rejected', () => {
  assert.throws(() => issueCertificate(certFields), /unsigned/);
  assert.throws(() => issueCertificate(certFields, { signer: {} }),
    /unsigned/);
  // The old attack: edit body, recompute digest -> was VERIFIED.
  const body = { v: 1, certificateId: 'x', ...certFields,
    destinationHash: 'e'.repeat(64), verifiedAtMs: 1 };
  delete body.destination;
  const forged = { ...body,
    digest: createHash('sha256').update(canonicalJson(body)).digest('hex') };
  const v = verifyCertificate(forged,
    { trustedIssuers: { op: generateOperatorKeyPair().publicKeyHex } });
  assert.equal(v.result, 'INVALID');
  assert.match(v.reasons[0], /UNSIGNED/);
});

test('P0-1 signed certificate verifies independently; tamper/wrong issuer/expiry rejected', () => {
  const op = generateOperatorKeyPair();
  const attacker = generateOperatorKeyPair();
  const cert = issueCertificate(certFields,
    { signer: { issuerId: 'op', privateKey: op.privateKeyPem } });
  assert.equal(cert.signature.algorithm, 'Ed25519');
  assert.ok(!JSON.stringify(cert).includes('GDESTINATION'));
  assert.ok(!JSON.stringify(cert).includes('PRIVATE KEY'));
  // Independent verification: cert + pinned public key only.
  assert.equal(verifyCertificate(cert,
    { trustedIssuers: { op: op.publicKeyHex } }).result, 'VERIFIED');
  // Tamper + recompute digest (old forgery) now fails signature.
  const { signature, digest, ...body } = cert;
  const tamperedBody = { ...body, amount: '2500' };
  const tampered = { ...tamperedBody, signature,
    digest: createHash('sha256')
      .update(canonicalJson(tamperedBody)).digest('hex') };
  assert.equal(verifyCertificate(tampered,
    { trustedIssuers: { op: op.publicKeyHex } }).result, 'INVALID');
  // Attacker re-signs with own key claiming issuer 'op': pinned key wins.
  const forged = issueCertificate({ ...certFields, amount: '2500' },
    { signer: { issuerId: 'op', privateKey: attacker.privateKeyPem } });
  const fv = verifyCertificate(forged,
    { trustedIssuers: { op: op.publicKeyHex } });
  assert.equal(fv.result, 'INVALID');
  assert.match(fv.reasons[0], /NOT_TRUSTED/);
  // No pinned trust configured: fail-closed, never self-trusting.
  assert.equal(verifyCertificate(cert).result, 'INVALID');
  assert.equal(verifyCertificate(cert, { trustedIssuers: {} }).result,
    'INVALID');
  // Expiry enforced.
  const expiring = issueCertificate(
    { ...certFields, expiresAtMs: 1000 },
    { signer: { issuerId: 'op', privateKey: op.privateKeyPem } });
  assert.equal(verifyCertificate(expiring,
    { trustedIssuers: { op: op.publicKeyHex }, nowMs: 2000 }).result,
    'INVALID');
});

test('P0-1 operator key from env: absent = null (fail-closed), present = usable, never default', () => {
  assert.equal(operatorPrivateKeyFromEnv({}), null);
  const op = generateOperatorKeyPair();
  const key = operatorPrivateKeyFromEnv(
    { PRAESIDIUM_OPERATOR_PRIVATE_KEY_PEM: op.privateKeyPem });
  const cert = issueCertificate(certFields,
    { signer: { issuerId: 'op', privateKey: key } });
  assert.equal(verifyCertificate(cert,
    { trustedIssuers: { op: op.publicKeyHex } }).result, 'VERIFIED');
});

// --- P0-2 Authenticated Approval & Policy ----------------------------

test('P0-2 plain-string approvals and unconfigured trust never ALLOW', () => {
  const ins = inspection();
  const policy = { requiredApprovals: 1 };
  assert.equal(evaluateFirewall(policy, ins,
    { approvals: ['alice'] }).decision, 'REAPPROVAL_REQUIRED');
  const op = generateOperatorKeyPair();
  const approval = issueApproval({ approverId: 'alice',
    subjectFingerprint: ins.fingerprint,
    policyDigest: policyDigestOf(policy),
    expiresAtMs: Date.now() + 60000 },
    { privateKey: op.privateKeyPem });
  // Genuine approval but no pinned approvers: fail-closed.
  assert.equal(evaluateFirewall(policy, ins,
    { approvals: [approval] }).decision, 'REAPPROVAL_REQUIRED');
  assert.equal(evaluateFirewall(policy, ins,
    { trustedApprovers: { alice: op.publicKeyHex },
      approvals: [approval] }).decision, 'ALLOW');
});

test('P0-2 approval binding: wrong subject/policy, expired, forged key, duplicate approver rejected', () => {
  const ins = inspection();
  const policy = { requiredApprovals: 2 };
  const alice = generateOperatorKeyPair(), bob = generateOperatorKeyPair();
  const attacker = generateOperatorKeyPair();
  const trusted = { alice: alice.publicKeyHex, bob: bob.publicKeyHex };
  const mk = (id, key, over = {}) => issueApproval({ approverId: id,
    subjectFingerprint: ins.fingerprint,
    policyDigest: policyDigestOf(policy),
    expiresAtMs: Date.now() + 60000, ...over }, { privateKey: key });
  const a = mk('alice', alice.privateKeyPem);
  // One genuine + attacker forging bob's identity: still 1 of 2.
  let r = evaluateFirewall(policy, ins, { trustedApprovers: trusted,
    approvals: [a, mk('bob', attacker.privateKeyPem)] });
  assert.equal(r.decision, 'REAPPROVAL_REQUIRED');
  assert.ok(r.reasons.includes('SIGNER_KEY_NOT_TRUSTED'));
  // Same approver twice does not make a quorum.
  r = evaluateFirewall(policy, ins, { trustedApprovers: trusted,
    approvals: [a, mk('alice', alice.privateKeyPem)] });
  assert.equal(r.decision, 'REAPPROVAL_REQUIRED');
  // Approval for a different transaction cannot be transplanted.
  r = evaluateFirewall(policy, ins, { trustedApprovers: trusted,
    approvals: [a, mk('bob', bob.privateKeyPem,
      { subjectFingerprint: 'f'.repeat(64) })] });
  assert.equal(r.decision, 'REAPPROVAL_REQUIRED');
  assert.ok(r.reasons.includes('APPROVAL_SUBJECT_MISMATCH'));
  // Approval under a different policy cannot be transplanted.
  r = evaluateFirewall(policy, ins, { trustedApprovers: trusted,
    approvals: [a, mk('bob', bob.privateKeyPem,
      { policyDigest: policyDigestOf({ requiredApprovals: 1 }) })] });
  assert.ok(r.reasons.includes('APPROVAL_POLICY_MISMATCH'));
  // Expired approval rejected.
  const expired = issueApproval({ approverId: 'bob',
    subjectFingerprint: ins.fingerprint,
    policyDigest: policyDigestOf(policy),
    issuedAtMs: Date.now() - 120000, expiresAtMs: Date.now() - 60000 },
    { privateKey: bob.privateKeyPem });
  r = evaluateFirewall(policy, ins, { trustedApprovers: trusted,
    approvals: [a, expired] });
  assert.ok(r.reasons.includes('APPROVAL_EXPIRED'));
  // Two distinct genuine approvers: ALLOW.
  r = evaluateFirewall(policy, ins, { trustedApprovers: trusted,
    approvals: [a, mk('bob', bob.privateKeyPem)] });
  assert.equal(r.decision, 'ALLOW');
});

test('P0-2 approval replay rejected, incl. across restart via file registry; rejected attempt does not burn nonce', () => {
  const ins = inspection();
  const policy = { requiredApprovals: 1 };
  const op = generateOperatorKeyPair();
  const trusted = { alice: op.publicKeyHex };
  const approval = issueApproval({ approverId: 'alice',
    subjectFingerprint: ins.fingerprint,
    policyDigest: policyDigestOf(policy),
    expiresAtMs: Date.now() + 60000 }, { privateKey: op.privateKeyPem });
  const file = join(tmp(), 'replay.json');
  const registry = new FileApprovalReplayRegistry({ file });
  assert.equal(evaluateFirewall(policy, ins,
    { trustedApprovers: trusted, approvals: [approval],
      approvalReplayRegistry: registry }).decision, 'ALLOW');
  // Replay in same process.
  let r = evaluateFirewall(policy, ins,
    { trustedApprovers: trusted, approvals: [approval],
      approvalReplayRegistry: registry });
  assert.equal(r.decision, 'REAPPROVAL_REQUIRED');
  assert.ok(r.reasons.includes('APPROVAL_REPLAYED'));
  // Replay after "restart" (new registry instance over same file).
  const restarted = new FileApprovalReplayRegistry({ file });
  r = evaluateFirewall(policy, ins,
    { trustedApprovers: trusted, approvals: [approval],
      approvalReplayRegistry: restarted });
  assert.ok(r.reasons.includes('APPROVAL_REPLAYED'));
  // A DENY (allowlist) attempt must not burn a genuine approval nonce.
  const fresh = issueApproval({ approverId: 'alice',
    subjectFingerprint: ins.fingerprint,
    policyDigest: policyDigestOf({ requiredApprovals: 1,
      destinationAllowlist: [] }),
    expiresAtMs: Date.now() + 60000 }, { privateKey: op.privateKeyPem });
  const denyPolicy = { requiredApprovals: 1, destinationAllowlist: [] };
  assert.equal(evaluateFirewall(denyPolicy, ins,
    { trustedApprovers: trusted, approvals: [fresh],
      approvalReplayRegistry: restarted }).decision, 'DENY');
  assert.equal(restarted.has(fresh), false);
  // In-memory registry unit behaviour.
  const mem = new ApprovalReplayRegistry();
  assert.equal(verifyApproval(approval,
    { trustedApprovers: trusted, replayRegistry: mem }).ok, true);
  assert.equal(mem.record(approval), true);
  assert.equal(mem.record(approval), false);
  assert.equal(verifyApproval(approval,
    { trustedApprovers: trusted, replayRegistry: mem }).reason,
    'APPROVAL_REPLAYED');
});

test('P0-2 signed policy: swapped/edited/expired/untrusted policy fails closed', () => {
  const ins = inspection();
  const op = generateOperatorKeyPair(), attacker = generateOperatorKeyPair();
  const policy = { destinationAllowlist: [], requiredApprovals: 0 };
  const signed = signPolicy(policy, { signerId: 'op',
    privateKey: op.privateKeyPem, expiresAtMs: Date.now() + 60000 });
  // Genuine signed policy is honoured (allowlist denies).
  assert.equal(evaluateFirewall(null, ins,
    { signedPolicy: signed,
      trustedPolicySigners: { op: op.publicKeyHex } }).decision, 'DENY');
  // Attacker edits policy body to allow everything: signature breaks.
  const edited = { ...signed,
    policy: { destinationAllowlist: null, requiredApprovals: 0 } };
  let r = evaluateFirewall(null, ins, { signedPolicy: edited,
    trustedPolicySigners: { op: op.publicKeyHex } });
  assert.equal(r.decision, 'DENY');
  assert.ok(r.reasons.includes('SIGNATURE_INVALID'));
  // Attacker signs permissive policy with own key as 'op': untrusted.
  const forged = signPolicy({ requiredApprovals: 0 },
    { signerId: 'op', privateKey: attacker.privateKeyPem });
  r = evaluateFirewall(null, ins, { signedPolicy: forged,
    trustedPolicySigners: { op: op.publicKeyHex } });
  assert.equal(r.decision, 'DENY');
  // No pinned signer: fail-closed.
  assert.equal(verifySignedPolicy(signed, {}).ok, false);
  // Expired signed policy: REAPPROVAL_REQUIRED, never ALLOW.
  const expired = signPolicy({ requiredApprovals: 0 },
    { signerId: 'op', privateKey: op.privateKeyPem,
      issuedAtMs: Date.now() - 120000, expiresAtMs: Date.now() - 60000 });
  r = evaluateFirewall(null, ins, { signedPolicy: expired,
    trustedPolicySigners: { op: op.publicKeyHex } });
  assert.equal(r.decision, 'REAPPROVAL_REQUIRED');
});

// --- P0-3 Persistent Recovery Autopilot ------------------------------

test('P0-3 autopilot state survives restart; UNKNOWN resumes without reissue', async () => {
  const file = join(tmp(), 'autopilot.json');
  const ap1 = new PersistentRecoveryAutopilot(
    { file, lookup: async () => null });
  ap1.track('case-1', { hash: 'aa'.repeat(32) });
  let r = await ap1.reconcile('case-1');
  assert.equal(r.state, 'UNKNOWN');
  assert.equal(r.action, 'WAIT_NO_RETRY');
  // Simulate process restart: brand-new instance over the same file.
  let lookups = 0;
  const ap2 = new PersistentRecoveryAutopilot({ file,
    lookup: async () => { lookups++; return { successful: true }; } });
  assert.equal(ap2.get('case-1').state, 'UNKNOWN');
  assert.equal(ap2.pending().length, 1);
  r = await ap2.reconcile('case-1');
  assert.equal(r.state, 'CONFIRMED');
  assert.equal(lookups, 1);
  // Terminal outcome is idempotent after another restart: no lookup.
  const ap3 = new PersistentRecoveryAutopilot({ file,
    lookup: async () => { throw new Error('must not be called'); } });
  r = await ap3.reconcile('case-1');
  assert.equal(r.state, 'CONFIRMED');
  assert.equal(r.idempotentReplay, true);
  assert.equal(ap3.pending().length, 0);
});

test('P0-3 track idempotent; conflicting re-track and tampered state fail closed', async () => {
  const file = join(tmp(), 'autopilot.json');
  const ap = new PersistentRecoveryAutopilot(
    { file, lookup: async () => ({ successful: false }) });
  const first = ap.track('c1', { hash: 'bb'.repeat(32) });
  const again = ap.track('c1', { hash: 'bb'.repeat(32) });
  assert.equal(first.created, true);
  assert.equal(again.created, false);
  assert.throws(() => ap.track('c1', { hash: 'cc'.repeat(32) }),
    /different payment/);
  const r = await ap.reconcile('c1');
  assert.equal(r.state, 'FAILED');
  assert.equal(r.action, 'DIAGNOSE_THEN_REPAIR');
  // Tamper: flip FAILED -> UNKNOWN in the snapshot to resurrect it.
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  doc.cases[0].state = 'UNKNOWN';
  writeFileSync(file, JSON.stringify(doc));
  assert.throws(() => new PersistentRecoveryAutopilot(
    { file, lookup: async () => null }), /fail-closed/);
  // Corrupt file also fails closed, never silently resets to empty.
  writeFileSync(file, 'not json');
  assert.throws(() => new PersistentRecoveryAutopilot(
    { file, lookup: async () => null }), /fail-closed/);
});

test('P0-3 resumeAll reconciles only pending; lookup failure keeps UNKNOWN persisted', async () => {
  const file = join(tmp(), 'autopilot.json');
  const ap = new PersistentRecoveryAutopilot({ file,
    lookup: async hash => hash.startsWith('aa')
      ? { successful: true } : Promise.reject(new Error('horizon down')) });
  ap.track('ok', { hash: 'aa'.repeat(32) });
  ap.track('stuck', { hash: 'dd'.repeat(32) });
  const results = await ap.resumeAll();
  assert.equal(results.find(x => x.id === 'ok').state, 'CONFIRMED');
  const stuck = results.find(x => x.id === 'stuck');
  assert.equal(stuck.state, 'UNKNOWN');
  assert.equal(stuck.action, 'WAIT_NO_RETRY');
  const restarted = new PersistentRecoveryAutopilot(
    { file, lookup: async () => null });
  assert.deepEqual(restarted.pending().map(c => c.id), ['stuck']);
  assert.equal(restarted.get('stuck').attempts, 1);
  // Unknown case escalates, never invents a state.
  assert.equal((await restarted.reconcile('nope')).action, 'ESCALATE');
});

// P1/P2 regression tests (26 Dec 2026): deployment-mode hardening.
// Gaps pinned: evaluateFirewall accepted a plain unsigned policy even
// for multi-operator deployments, and the approval replay registry
// was optional (in-memory registries forget consumed nonces on
// restart). Also: policy-signer keys had no lifecycle (validity
// window / revocation) consistent with receipt issuers, and
// evaluatePolicy never recorded approval nonces, so an approval
// could be replayed across evaluations even with a registry supplied.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as S from '@stellar/stellar-sdk';
import { inspectTransaction, evaluateFirewall, evaluateFirewallAsync } from '../src/top5.mjs';
import { normalizePaymentInstruction, evaluatePolicy, evaluatePolicyAsync }
  from '../src/ecosystem.mjs';
import { brandCapability } from '../src/capability.mjs';
// Wiring-only PostgreSQL-scope registry double: branded exactly as
// the shipped PostgresSecurityRegistries approval registry is, with
// in-memory has/record so the async ALLOW/replay path is exercised
// without a server. Real PostgreSQL behaviour is CI-tested live.
function postgresScopeRegistry() {
  const seen = new Set();
  const reg = {
    has: async a => seen.has(a.nonce ?? JSON.stringify(a)),
    record: async a => {
      const k = a.nonce ?? JSON.stringify(a);
      if (seen.has(k)) return false;
      seen.add(k); return true;
    },
  };
  return brandCapability(reg, { persistent: true, shared: true,
    durable: true, async: true, scope: 'postgres-shared' });
}
import { generateOperatorKeyPair, issueApproval, signPolicy,
  verifySignedPolicy, policyDigestOf, ApprovalReplayRegistry }
  from '../src/operator-auth.mjs';
import { FileApprovalReplayRegistry }
  from '../src/persistent-recovery.mjs';
import { KEY_ROLES, createOperatorKeyRegistry, registerOperatorKey,
  rotateOperatorKey, revokeOperatorKey, proveKeyPossession,
  verifySignedPolicyWithKeyRegistry, operatorKeyId }
  from '../src/operator-key-registry.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'praesidium-p1-'));
const NOW = Date.now();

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

function firewallFixture() {
  const ins = inspection();
  const signer = generateOperatorKeyPair();
  const approver = generateOperatorKeyPair();
  const policy = { requiredApprovals: 1 };
  const signedPolicy = signPolicy(policy, { signerId: 'ops',
    privateKey: signer.privateKeyPem, issuedAtMs: NOW - 1000,
    expiresAtMs: NOW + 3600_000 });
  const approval = issueApproval({ approverId: 'alice',
    subjectFingerprint: ins.fingerprint,
    policyDigest: policyDigestOf(policy), issuedAtMs: NOW - 1000,
    expiresAtMs: NOW + 3600_000 }, { privateKey: approver.privateKeyPem });
  return { ins, signer, approver, policy, signedPolicy, approval,
    trustedPolicySigners: { ops: signer.publicKeyHex },
    trustedApprovers: { alice: approver.publicKeyHex } };
}

test('P1 multi-operator: plain policy never ALLOWs; signed policy mandatory', () => {
  const f = firewallFixture();
  // Permissive plain policy in multi-operator mode: DENY.
  let r = evaluateFirewall({}, f.ins, { deploymentMode: 'multi-operator' });
  assert.equal(r.decision, 'DENY');
  assert.ok(r.reasons.includes('SIGNED_POLICY_REQUIRED'));
  // Even a genuine approval cannot rescue an unsigned policy.
  r = evaluateFirewall(f.policy, f.ins, { deploymentMode: 'multi-operator',
    trustedApprovers: f.trustedApprovers, approvals: [f.approval] });
  assert.equal(r.decision, 'DENY');
  assert.ok(r.reasons.includes('SIGNED_POLICY_REQUIRED'));
  // Individual switch behaves the same without the mode name.
  r = evaluateFirewall({}, f.ins, { requireSignedPolicy: true });
  assert.equal(r.decision, 'DENY');
  assert.ok(r.reasons.includes('SIGNED_POLICY_REQUIRED'));
  // Unknown deployment mode fails closed, never silently downgrades.
  r = evaluateFirewall({}, f.ins, { deploymentMode: 'yolo' });
  assert.equal(r.decision, 'DENY');
  assert.ok(r.reasons.includes('UNKNOWN_DEPLOYMENT_MODE'));
  // Default mode unchanged (backward compatible): plain policy works.
  assert.equal(evaluateFirewall({}, f.ins).decision, 'ALLOW');
});

test('P1 multi-operator: PostgreSQL-shared replay registry mandatory when approvals required', async () => {
  const f = firewallFixture();
  const base = { deploymentMode: 'multi-operator',
    signedPolicy: f.signedPolicy,
    trustedPolicySigners: f.trustedPolicySigners,
    trustedApprovers: f.trustedApprovers, approvals: [f.approval] };
  // No registry: cannot run.
  let r = evaluateFirewall(null, f.ins, base);
  assert.equal(r.decision, 'REAPPROVAL_REQUIRED');
  assert.ok(r.reasons.includes(
    'POSTGRES_APPROVAL_REPLAY_REGISTRY_REQUIRED'));
  // In-memory registry: still cannot run.
  r = evaluateFirewall(null, f.ins,
    { ...base, approvalReplayRegistry: new ApprovalReplayRegistry() });
  assert.ok(r.reasons.includes(
    'POSTGRES_APPROVAL_REPLAY_REGISTRY_REQUIRED'));
  // File registry (one host only): refused in multi-operator mode.
  const file = join(tmp(), 'replay.json');
  r = evaluateFirewall(null, f.ins,
    { ...base, approvalReplayRegistry:
      new FileApprovalReplayRegistry({ file }) });
  assert.equal(r.decision, 'REAPPROVAL_REQUIRED');
  assert.ok(r.reasons.includes(
    'POSTGRES_APPROVAL_REPLAY_REGISTRY_REQUIRED'));
  // PostgreSQL-shared registry via async API: ALLOW once, replay refused.
  const registry = postgresScopeRegistry();
  r = await evaluateFirewallAsync(null, f.ins,
    { ...base, approvalReplayRegistry: registry });
  assert.equal(r.decision, 'ALLOW', JSON.stringify(r.reasons));
  r = await evaluateFirewallAsync(null, f.ins,
    { ...base, approvalReplayRegistry: registry });
  assert.equal(r.decision, 'REAPPROVAL_REQUIRED');
  assert.ok(r.reasons.includes('APPROVAL_REPLAYED'));
});

test('P1 requirePersistentApprovalReplayRegistry works without signed-policy requirement', () => {
  const f = firewallFixture();
  const base = { requirePersistentApprovalReplayRegistry: true,
    trustedApprovers: f.trustedApprovers, approvals: [f.approval] };
  let r = evaluateFirewall(f.policy, f.ins, base);
  assert.equal(r.decision, 'REAPPROVAL_REQUIRED');
  assert.ok(r.reasons.includes(
    'PERSISTENT_APPROVAL_REPLAY_REGISTRY_REQUIRED'));
  const registry = new FileApprovalReplayRegistry(
    { file: join(tmp(), 'replay.json') });
  r = evaluateFirewall(f.policy, f.ins,
    { ...base, approvalReplayRegistry: registry });
  assert.equal(r.decision, 'ALLOW');
  // Policy without approvals does not need a registry.
  assert.equal(evaluateFirewall({}, f.ins,
    { requirePersistentApprovalReplayRegistry: true }).decision, 'ALLOW');
});

test('P1 ecosystem evaluatePolicy: same deployment contract + nonce recorded on ALLOW', async () => {
  const signer = generateOperatorKeyPair();
  const approver = generateOperatorKeyPair();
  const policy = { version: 'v1', requiredApprovals: 1,
    requireAuthenticatedApprovals: true };
  const ins = normalizePaymentInstruction({
    externalSystem: 'sdp', externalId: 'pay-1', sender: 'GSENDER',
    destination: 'GSELLER', asset: 'USDC:GISSUER', amount: '25',
    network: 'testnet', initiatedBy: 'initiator-1' });
  const signedPolicy = signPolicy(policy, { signerId: 'ops',
    privateKey: signer.privateKeyPem, issuedAtMs: NOW - 1000,
    expiresAtMs: NOW + 3600_000 });
  const approval = issueApproval({ approverId: 'alice',
    subjectFingerprint: ins.fingerprint,
    policyDigest: policyDigestOf(policy), issuedAtMs: NOW - 1000,
    expiresAtMs: NOW + 3600_000 }, { privateKey: approver.privateKeyPem });
  const base = { deploymentMode: 'multi-operator', signedPolicy,
    trustedPolicySigners: { ops: signer.publicKeyHex },
    trustedApprovers: { alice: approver.publicKeyHex },
    approvals: [approval] };
  // Plain policy in multi-operator mode: DENY.
  let d = evaluatePolicy(policy, ins,
    { deploymentMode: 'multi-operator', approvals: [approval],
      trustedApprovers: base.trustedApprovers });
  assert.equal(d.decision, 'DENY');
  assert.ok(d.reasons.some(r => r.rule === 'policy.signedPolicyRequired'));
  // Signed policy + approval but no PostgreSQL registry: DENY.
  d = evaluatePolicy(policy, ins, base);
  assert.equal(d.decision, 'DENY');
  assert.ok(d.reasons.some(
    r => r.rule === 'policy.postgresApprovalReplayRegistry'));
  d = evaluatePolicy(policy, ins,
    { ...base, approvalReplayRegistry: new ApprovalReplayRegistry() });
  assert.equal(d.decision, 'DENY');
  // File registry (one host): refused in multi-operator mode.
  d = evaluatePolicy(policy, ins,
    { ...base, approvalReplayRegistry: new FileApprovalReplayRegistry(
      { file: join(tmp(), 'replay.json') }) });
  assert.equal(d.decision, 'DENY');
  assert.ok(d.reasons.some(
    r => r.rule === 'policy.postgresApprovalReplayRegistry'));
  // PostgreSQL-shared registry via async API: ALLOW once, replay DENY
  // (nonce recorded on ALLOW).
  const registry = postgresScopeRegistry();
  d = await evaluatePolicyAsync(policy, ins,
    { ...base, approvalReplayRegistry: registry });
  assert.equal(d.decision, 'ALLOW', JSON.stringify(d.reasons));
  d = await evaluatePolicyAsync(policy, ins,
    { ...base, approvalReplayRegistry: registry });
  assert.equal(d.decision, 'DENY');
});

test('P2 policy-signer lifecycle: validity window + revocation, receipt-issuer semantics', () => {
  const signer = generateOperatorKeyPair();
  const signed = signPolicy({ requiredApprovals: 0 }, { signerId: 'ops',
    privateKey: signer.privateKeyPem, issuedAtMs: NOW - 1000,
    expiresAtMs: NOW + 3600_000 });
  const entry = over => ({ ops: { publicKeyHex: signer.publicKeyHex,
    ...over } });
  assert.equal(verifySignedPolicy(signed,
    { trustedPolicySigners: entry({ validFromMs: NOW - 2000,
      validUntilMs: NOW + 2000 }), nowMs: NOW }).ok, true);
  // Issued before the key validity window.
  assert.equal(verifySignedPolicy(signed,
    { trustedPolicySigners: entry({ validFromMs: NOW }),
      nowMs: NOW }).reason, 'POLICY_ISSUED_BEFORE_KEY_VALIDITY');
  // Issued after the key validity window.
  assert.equal(verifySignedPolicy(signed,
    { trustedPolicySigners: entry({ validUntilMs: NOW - 2000 }),
      nowMs: NOW }).reason, 'POLICY_ISSUED_AFTER_KEY_VALIDITY');
  // Revoked key stops authorizing at verification time.
  assert.equal(verifySignedPolicy(signed,
    { trustedPolicySigners: entry({ revokedAtMs: NOW - 1 }),
      nowMs: NOW }).reason, 'POLICY_SIGNER_KEY_REVOKED');
  // Plain hex pin still works (backward compatible).
  assert.equal(verifySignedPolicy(signed,
    { trustedPolicySigners: { ops: signer.publicKeyHex },
      nowMs: NOW }).ok, true);
  // Future-issued and malformed-expiry policies fail closed.
  const future = signPolicy({}, { signerId: 'ops',
    privateKey: signer.privateKeyPem, issuedAtMs: NOW + 60_000,
    expiresAtMs: NOW + 120_000 });
  assert.equal(verifySignedPolicy(future,
    { trustedPolicySigners: { ops: signer.publicKeyHex },
      nowMs: NOW }).reason, 'SIGNED_POLICY_NOT_YET_VALID');
  assert.throws(() => signPolicy({}, { signerId: 'ops',
    privateKey: signer.privateKeyPem, issuedAtMs: NOW,
    expiresAtMs: NOW - 1 }), /expiresAtMs/);
});

test('P2 policy-signer key registry: rotation + revocation windows enforced', () => {
  const T0 = 1_700_000_000_000;
  const admin = generateOperatorKeyPair();
  const key1 = generateOperatorKeyPair();
  const key2 = generateOperatorKeyPair();
  let doc = createOperatorKeyRegistry({ registryId: 'reg-p1',
    adminId: 'admin-1', adminPrivateKey: admin.privateKeyPem,
    createdAtMs: T0 });
  const reg = (kp, atMs) => {
    const key = { kind: 'ed25519-hex', value: kp.publicKeyHex };
    doc = registerOperatorKey(doc, { role: KEY_ROLES.POLICY_SIGNER,
      subjectId: 'ops', key, notBeforeMs: atMs, recordedAtMs: atMs,
      proofOfPossession: proveKeyPossession({ registryId: 'reg-p1',
        role: KEY_ROLES.POLICY_SIGNER, subjectId: 'ops', key,
        validFromMs: atMs }, kp.privateKeyPem) },
      { adminPrivateKey: admin.privateKeyPem });
  };
  reg(key1, T0);
  const sign = (kp, issuedAtMs) => signPolicy({ requiredApprovals: 0 },
    { signerId: 'ops', privateKey: kp.privateKeyPem, issuedAtMs,
      expiresAtMs: issuedAtMs + 10_000_000 });
  const verify = (signed, atMs) => verifySignedPolicyWithKeyRegistry(
    signed, { registry: doc,
      trustedAdminPublicKeyHex: admin.publicKeyHex, nowMs: atMs });
  assert.equal(verify(sign(key1, T0 + 1000), T0 + 2000).ok, true);
  // Unregistered signer key: refused.
  assert.equal(verify(sign(key2, T0 + 1000), T0 + 2000).ok, false);
  // Rotate at T0+5000: old key valid before, refused at/after cutover.
  const toKey = { kind: 'ed25519-hex', value: key2.publicKeyHex };
  doc = rotateOperatorKey(doc, { role: KEY_ROLES.POLICY_SIGNER,
    subjectId: 'ops', fromKeyId: operatorKeyId(key1.publicKeyHex),
    toKey, effectiveAtMs: T0 + 5000, recordedAtMs: T0 + 5000,
    proofOfPossession: proveKeyPossession({ registryId: 'reg-p1',
      role: KEY_ROLES.POLICY_SIGNER, subjectId: 'ops', key: toKey,
      validFromMs: T0 + 5000 }, key2.privateKeyPem) },
    { adminPrivateKey: admin.privateKeyPem });
  assert.equal(verify(sign(key1, T0 + 4000), T0 + 6000).ok, true);
  assert.equal(verify(sign(key1, T0 + 6000), T0 + 7000).ok, false);
  assert.equal(verify(sign(key2, T0 + 6000), T0 + 7000).ok, true);
  // Revoke key2 compromised since T0+8000: policies issued before the
  // compromise verify flagged; at/after are refused.
  doc = revokeOperatorKey(doc, { role: KEY_ROLES.POLICY_SIGNER,
    subjectId: 'ops', keyId: operatorKeyId(key2.publicKeyHex),
    effectiveAtMs: T0 + 9000, compromisedSinceMs: T0 + 8000,
    recordedAtMs: T0 + 9000, reason: 'test compromise' },
    { adminPrivateKey: admin.privateKeyPem });
  const before = verify(sign(key2, T0 + 7000), T0 + 9500);
  assert.equal(before.ok, true);
  assert.equal(before.keyStatus, 'revoked-after-issuance');
  assert.equal(verify(sign(key2, T0 + 8500), T0 + 9500).ok, false);
});

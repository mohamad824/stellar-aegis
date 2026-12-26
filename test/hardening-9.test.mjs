// Hardening 9/10 regression suite (26 Dec 2026). Each test pins a
// gap found by audit: async registries driven from synchronous
// consumers, caller-asserted keyId/persistent flags, NaN clocks/TTLs,
// partial receipt mutation, registry-file deletion, production REST
// gate bypasses, bare-Client transaction interleaving, ambiguous
// COMMIT, and state-machine evidence overrides.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildUnsigned, verifyBeforeSigning }
  from '../src/engines/planner.mjs';
import { DuplicateGuard, MemoryGuardStore, FileGuardStore, reservePlan }
  from '../src/engines/guard.mjs';
import {
  consumeSigningAuthorization, consumeSigningAuthorizationAsync,
  registerSigningAuthorization, registerSigningAuthorizationAsync,
} from '../src/signing-gate.mjs';
import {
  FileSigningBurnRegistry, MemorySigningBurnRegistry,
  FileSigningAuthorizationRegistry, MemorySigningAuthorizationRegistry,
} from '../src/shared-registry.mjs';
import {
  generateOperatorKeyPair, issueApproval, verifyApproval,
  verifyApprovalAsync, operatorKeyIdOf, ApprovalReplayRegistry,
  signPolicy, policyDigestOf,
} from '../src/operator-auth.mjs';
import { FileApprovalReplayRegistry }
  from '../src/persistent-recovery.mjs';
import { issuePaymentIntent, verifyPaymentIntent }
  from '../src/payment-intent.mjs';
import { sealReceipt, ReceiptReplayRegistry }
  from '../src/evidence-receipt.mjs';
import {
  normalizePaymentInstruction, evaluatePolicy, evaluatePolicyAsync,
  ExecutionAuthorizationGate,
} from '../src/ecosystem.mjs';
import { evaluateFirewall, evaluateFirewallAsync, inspectTransaction }
  from '../src/top5.mjs';
import { createRestHandler, createAegisServer } from '../src/rest.mjs';
import {
  parseEnvBoolean, isProductionEnv, resolveDeploymentMode,
  assertProductionDeployment,
} from '../src/deployment-mode.mjs';
import { capabilityOf, isBrandedPersistent } from '../src/capability.mjs';
import { SqliteGuardStore } from '../src/stores/sqlite-store.mjs';
import { PostgresSecurityRegistries }
  from '../src/stores/postgres-registries.mjs';
import { PostgresGuardStore, AsyncDuplicateGuard }
  from '../src/stores/postgres-store.mjs';
import { withTransaction, CommitAmbiguousError }
  from '../src/stores/postgres-store.mjs';
import { RecoveryMachine, RECOVERY_TRANSITIONS }
  from '../src/recovery-machine.mjs';
import { SubmissionTracker } from '../src/engines/submission-state.mjs';
import { verifyEvidence } from '../src/verifier.mjs';
import { verifyIndependentBundle } from '../src/independent-verifier.mjs';
import { verifyChain, appendEntry } from '../src/chain.mjs';
import { verifyWebhookSignature, signWebhookPayload }
  from '../src/operator.mjs';

const acct = n => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, n));
const SRC = acct(91), DST = acct(92);
const tmp = () => mkdtempSync(join(tmpdir(), 'praesidium-h9-'));
let counter = 0;
const authorizer = generateOperatorKeyPair();
const trusted = { 'gate-1': authorizer.publicKeyHex };

function makeGate() {
  const n = ++counter;
  const sequence = String(30000 + n * 10);
  const plan = { memo: 'salary', networkPassphrase: S.Networks.PUBLIC,
    steps: [{ step: 1, action: 'sender_reissues_payments', signer: SRC,
      sequenceUsed: sequence,
      xdr: buildUnsigned({ source: SRC, sequence, memo: 'salary',
        networkPassphrase: S.Networks.PUBLIC,
        operations: [S.Operation.payment({ destination: DST,
          asset: S.Asset.native(), amount: '5' })] }),
      payments: [{ destination: DST, asset: 'XLM', amount: '5',
        memo: 'salary', sender: SRC, idempotencyKey: `h9-${n}` }] }] };
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const res = reservePlan(plan, guard, 'h9-test');
  assert.equal(res.reserved, true, res.detail);
  const states = {
    [SRC]: { exists: true, xlm: 1000, balances: {}, trustlines: {}, subentryCount: 1 },
    [DST]: { exists: true, xlm: 100, balances: {}, trustlines: {}, subentryCount: 1 } };
  const gate = verifyBeforeSigning(plan, { guard,
    reservationIds: res.reservationIds,
    currentSequences: { [SRC]: sequence }, states,
    signingAuthorizer: { authorizerId: 'gate-1',
      privateKey: authorizer.privateKeyPem } });
  assert.equal(gate.ok, true, gate.warning);
  return { gate, auth: gate.authorization, xdr: plan.steps[0].xdr };
}
const serialized = a => JSON.parse(JSON.stringify(a));

// Minimal fake pg Pool/Client for registry/transaction semantics.
function fakePool() {
  const rows = new Map();
  const query = async (sql, params = []) => {
    if (/INSERT INTO praesidium_security_registry/.test(sql)) {
      const key = `${params[0]}|${params[1]}`;
      if (rows.has(key)) return { rowCount: 0, rows: [] };
      rows.set(key, { owner: JSON.parse(params[2]).owner ?? null,
        record: JSON.parse(params[2]) });
      return { rowCount: 1, rows: [] };
    }
    if (/SELECT record->>'owner'/.test(sql)) {
      const r = rows.get(`${params[0]}|${params[1]}`);
      return { rows: r ? [{ owner: r.owner }] : [] };
    }
    if (/SELECT 1 FROM praesidium_security_registry/.test(sql))
      return { rows: rows.has(`${params[0]}|${params[1]}`) ? [{}] : [] };
    if (/SELECT registry_key/.test(sql))
      return { rows: [...rows.keys()]
        .filter(k => k.startsWith(`${params[0]}|`))
        .map(k => ({ registry_key: k.split('|')[1] })) };
    return { rowCount: 0, rows: [] };
  };
  return { rows, query, connect: async () => ({ query, release() {} }) };
}

test('P0-1 sync signing consumer refuses branded-async PG registries before any write', async () => {
  const { auth, xdr } = makeGate();
  const pool = fakePool();
  const pg = new PostgresSecurityRegistries(pool);
  assert.equal(capabilityOf(pg.signingBurn).async, true);
  assert.equal(capabilityOf(pg.signingBurn).scope, 'postgres-shared');
  // register: sync throws, async works.
  assert.throws(() => registerSigningAuthorization(auth, pg.signingAuthorizations),
    /registerSigningAuthorizationAsync/);
  assert.equal(pool.rows.size, 0, 'no registry write on sync refusal');
  // consume with async burn registry: refused, nothing burned, and
  // the same envelope still consumes via the async API exactly once.
  const refused = consumeSigningAuthorization(auth,
    { xdr, burnRegistry: pg.signingBurn });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'ASYNC_REGISTRY_REQUIRES_ASYNC_API');
  assert.equal(pool.rows.size, 0);
  const ok = await consumeSigningAuthorizationAsync(auth,
    { xdr, burnRegistry: pg.signingBurn });
  assert.equal(ok.ok, true, ok.reason);
  const replay = await consumeSigningAuthorizationAsync(auth,
    { xdr, burnRegistry: pg.signingBurn });
  assert.equal(replay.ok, false);
});

test('P0-1 unbranded Promise-returning burn registry fails closed (truthy Promise is not a burn)', () => {
  const { auth, xdr } = makeGate();
  const asyncBurn = { burn: async () => true };
  const r = consumeSigningAuthorization(auth, { xdr, burnRegistry: asyncBurn });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'ASYNC_REGISTRY_REQUIRES_ASYNC_API');
  // Envelope burned locally: a second attempt cannot sign it either.
  const again = consumeSigningAuthorization(auth, { xdr });
  assert.equal(again.ok, false);
  assert.equal(again.code, 'DUPLICATE_SIGNING');
});

test('P0-1 memory registries are honestly labelled not shared/durable', () => {
  for (const reg of [new MemorySigningBurnRegistry(),
      new MemorySigningAuthorizationRegistry(),
      new ApprovalReplayRegistry(), new ReceiptReplayRegistry()]) {
    const cap = capabilityOf(reg);
    assert.equal(cap.scope, 'in-process-memory');
    assert.equal(cap.persistent, false);
    assert.equal(cap.shared, false);
    assert.equal(cap.durable, false);
    assert.equal(reg.persistent, false);
  }
  const dir = tmp();
  try {
    const file = new FileSigningBurnRegistry({ file: join(dir, 'burn.json') });
    assert.equal(capabilityOf(file).persistent, true);
    assert.equal(capabilityOf(file).shared, false,
      'single-host file is not multi-host shared');
    const mem = new SqliteGuardStore(':memory:');
    assert.equal(capabilityOf(mem).scope, 'in-process-memory');
    assert.equal(isBrandedPersistent(mem), false);
    mem.close();
    const fileStore = new SqliteGuardStore(join(dir, 'guard.db'));
    assert.equal(capabilityOf(fileStore).persistent, true);
    assert.equal(capabilityOf(fileStore).shared, false);
    fileStore.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('P0-1/P1 persistent flag spoof: plain {persistent:true} satisfies no gate', () => {
  const approver = generateOperatorKeyPair();
  const policy = { version: 'v1', requiredApprovals: 1,
    requireAuthenticatedApprovals: true };
  const ins = normalizePaymentInstruction({ sender: SRC,
    destination: DST, asset: 'XLM', amount: '5',
    idempotencyKey: 'spoof-1', network: 'testnet' });
  const approval = issueApproval({ approverId: 'alice',
    subjectFingerprint: ins.fingerprint,
    policyDigest: policyDigestOf(policy),
    expiresAtMs: Date.now() + 60000 },
    { privateKey: approver.privateKeyPem });
  const spoof = { persistent: true, shared: true,
    has: () => false, record: () => true };
  const d = evaluatePolicy(policy, ins, {
    approvals: [approval], trustedApprovers: { alice: approver.publicKeyHex },
    approvalReplayRegistry: spoof, deploymentMode: 'multi-operator',
    signedPolicy: signPolicy(policy, { signerId: 'pol',
      privateKey: approver.privateKeyPem }),
    trustedPolicySigners: { pol: approver.publicKeyHex } });
  assert.equal(d.decision, 'DENY');
  assert.ok(d.reasons.some(
    r => r.rule === 'policy.postgresApprovalReplayRegistry'),
    JSON.stringify(d.reasons));
});

test('P0-2 signature.keyId is derived; tampered keyId refused, revocation cannot be dodged', () => {
  const signer = generateOperatorKeyPair();
  const fields = { sender: SRC, destination: DST, assetCode: 'XLM',
    amount: '5', network: 'testnet', idempotencyKey: 'intent-1',
    expiresAt: new Date(Date.now() + 60000).toISOString() };
  const signed = issuePaymentIntent(fields, signer.privateKeyPem);
  assert.equal(signed.signature.keyId,
    operatorKeyIdOf(signer.publicKeyHex));
  const ok = verifyPaymentIntent(signed, fields,
    { trustedPublicKeyHex: signer.publicKeyHex });
  assert.equal(ok.ok, true, ok.reason);
  // Swap keyId to dodge the revocation list: refused as mismatch.
  const tampered = structuredClone(signed);
  tampered.signature.keyId = 'deadbeefdeadbeef';
  const r1 = verifyPaymentIntent(tampered, fields, {
    trustedPublicKeyHex: signer.publicKeyHex,
    revokedKeyIds: [operatorKeyIdOf(signer.publicKeyHex)] });
  assert.equal(r1.ok, false);
  // Revoked derived id refuses even with the genuine keyId present.
  const r2 = verifyPaymentIntent(signed, fields, {
    trustedPublicKeyHex: signer.publicKeyHex,
    revokedKeyIds: [operatorKeyIdOf(signer.publicKeyHex)] });
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'SIGNING_KEY_REVOKED');
  // NaN clock fails closed.
  assert.equal(verifyPaymentIntent(signed, fields, {
    trustedPublicKeyHex: signer.publicKeyHex, nowMs: NaN }).ok, false);
});

test('P0-2 signing authorizer keyId tamper refused at consumption', async () => {
  const { auth, xdr } = makeGate();
  const dir = tmp();
  try {
    const registry = new FileSigningAuthorizationRegistry(
      { file: join(dir, 'auth.json') });
    assert.equal(registerSigningAuthorization(auth, registry).ok, true);
    const copy = serialized(auth);
    copy.signature.keyId = 'deadbeefdeadbeef';
    const r = consumeSigningAuthorization(copy, { xdr,
      authorizationRegistry: registry, trustedAuthorizers: trusted });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'KEY_ID_MISMATCH');
    // Genuine copy still consumes exactly once.
    const ok = consumeSigningAuthorization(serialized(auth), { xdr,
      authorizationRegistry: registry, trustedAuthorizers: trusted });
    assert.equal(ok.ok, true, ok.reason);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('P1 clock/TTL/requiredApprovals NaN fails closed everywhere', async () => {
  const approver = generateOperatorKeyPair();
  const approval = issueApproval({ approverId: 'alice',
    subjectFingerprint: 'fp', expiresAtMs: Date.now() + 60000 },
    { privateKey: approver.privateKeyPem });
  const trustedApprovers = { alice: approver.publicKeyHex };
  assert.equal(verifyApproval(approval,
    { trustedApprovers, nowMs: NaN }).ok, false);
  // Async registry: sync refuses, async honours.
  const pool = fakePool();
  const pg = new PostgresSecurityRegistries(pool);
  assert.equal(verifyApproval(approval, { trustedApprovers,
    replayRegistry: pg.approvalReplay }).reason,
    'ASYNC_REPLAY_REGISTRY_REQUIRES_ASYNC_API');
  assert.equal((await verifyApprovalAsync(approval,
    { trustedApprovers, replayRegistry: pg.approvalReplay })).ok, true);
  await pg.approvalReplay.record(approval);
  assert.equal((await verifyApprovalAsync(approval,
    { trustedApprovers, replayRegistry: pg.approvalReplay })).ok, false);

  const ins = normalizePaymentInstruction({ sender: SRC,
    destination: DST, asset: 'XLM', amount: '5',
    idempotencyKey: 'nan-1', network: 'testnet' });
  for (const requiredApprovals of [NaN, -1, 1.5, '1', Infinity]) {
    const d = evaluatePolicy(
      { version: 'v1', requiredApprovals }, ins, { env: {} });
    assert.equal(d.decision, 'DENY', `requiredApprovals=${requiredApprovals}`);
  }
  assert.equal(evaluatePolicy({ version: 'v1' }, ins,
    { env: {}, nowMs: NaN }).decision, 'DENY');

  const inspection = { fingerprint: 'fp',
    info: { operations: [{ destination: DST, asset: 'XLM', amount: '5' }] } };
  assert.equal(evaluateFirewall({ requiredApprovals: NaN }, inspection,
    { env: {} }).decision, 'DENY');
  assert.equal(evaluateFirewall({}, inspection,
    { env: {}, nowMs: NaN }).decision, 'DENY');
  assert.equal(evaluateFirewall(
    { velocityLimit: { count: NaN, windowMs: 1000 } }, inspection,
    { env: {} }).decision, 'DENY');
  assert.equal(inspectTransaction('x', { networkPassphrase: 'y',
    nowMs: NaN }).decision, 'UNKNOWN');

  // Verifiers + webhook.
  assert.equal(verifyEvidence({}, { nowMs: NaN }).ok, false);
  assert.equal(verifyEvidence({}, { maxAgeMs: NaN }).ok, false);
  assert.equal(verifyIndependentBundle({}, { nowMs: NaN }).ok, false);
  assert.equal(verifyIndependentBundle({}, { maxAgeMs: NaN }).ok, false);
  const chain = appendEntry([], { type: 't', payload: {}, atMs: 1000 });
  assert.equal(verifyChain(chain, { nowMs: NaN }).ok, false);
  const sig = signWebhookPayload('body', 'secret', 1000);
  assert.equal(verifyWebhookSignature('body', 'secret', 1000, sig,
    { nowSec: 1000, toleranceSec: 300 }), true);
  assert.equal(verifyWebhookSignature('body', 'secret', 1000, sig,
    { nowSec: NaN }), false);
  assert.equal(verifyWebhookSignature('body', 'secret', 1000, sig,
    { nowSec: 999999, toleranceSec: NaN }), false);
  assert.equal(verifyWebhookSignature('body', 'secret', 'junk', sig,
    { nowSec: 1000 }), false);
});

test('P1 evaluatePolicyAsync/evaluateFirewallAsync honour PG replay registry', async () => {
  const approver = generateOperatorKeyPair();
  const policy = { version: 'v1', requiredApprovals: 1,
    requireAuthenticatedApprovals: true };
  const ins = normalizePaymentInstruction({ sender: SRC,
    destination: DST, asset: 'XLM', amount: '5',
    idempotencyKey: 'async-pol-1', network: 'testnet' });
  const approval = issueApproval({ approverId: 'alice',
    subjectFingerprint: ins.fingerprint,
    policyDigest: policyDigestOf(policy),
    expiresAtMs: Date.now() + 60000 },
    { privateKey: approver.privateKeyPem });
  const pool = fakePool();
  const pg = new PostgresSecurityRegistries(pool);
  const ctx = { approvals: [approval], env: {},
    trustedApprovers: { alice: approver.publicKeyHex },
    approvalReplayRegistry: pg.approvalReplay };
  assert.equal(evaluatePolicy(policy, ins, ctx).decision, 'DENY',
    'sync policy refuses async registry');
  const allow = await evaluatePolicyAsync(policy, ins, ctx);
  assert.equal(allow.decision, 'ALLOW', JSON.stringify(allow.reasons));
  const replay = await evaluatePolicyAsync(policy, ins, ctx);
  assert.equal(replay.decision, 'DENY', 'approval nonce burned in PG registry');

  const inspection = { fingerprint: ins.fingerprint,
    info: { operations: [{ destination: DST, asset: 'XLM', amount: '5' }] } };
  const fwApproval = issueApproval({ approverId: 'alice',
    subjectFingerprint: ins.fingerprint,
    policyDigest: policyDigestOf(policy),
    expiresAtMs: Date.now() + 60000 },
    { privateKey: approver.privateKeyPem });
  const fwCtx = { approvals: [fwApproval], env: {},
    trustedApprovers: { alice: approver.publicKeyHex },
    approvalReplayRegistry: pg.approvalReplay };
  assert.equal(evaluateFirewall(policy, inspection, fwCtx).decision, 'DENY');
  assert.equal((await evaluateFirewallAsync(policy, inspection, fwCtx))
    .decision, 'ALLOW');
  assert.equal((await evaluateFirewallAsync(policy, inspection, fwCtx))
    .decision, 'REAPPROVAL_REQUIRED');
});

test('P1 execution gate: forged decisionDigest, NaN TTL/clock, random nonce', () => {
  const ins = normalizePaymentInstruction({ sender: SRC,
    destination: DST, asset: 'XLM', amount: '5',
    idempotencyKey: 'exec-1', network: 'testnet' });
  const decision = evaluatePolicy({ version: 'v1' }, ins, { env: {} });
  assert.equal(decision.decision, 'ALLOW');
  const gate = new ExecutionAuthorizationGate();
  const forged = { decision: 'ALLOW',
    instructionFingerprint: ins.fingerprint,
    paymentIdentity: ins.paymentIdentity, policyVersion: 'v1',
    decisionDigest: 'f'.repeat(64) };
  assert.equal(gate.issue({ instruction: ins, policyDecision: forged })
    .issued, false);
  const tampered = { ...decision, approvers: ['mallory'] };
  assert.equal(gate.issue({ instruction: ins, policyDecision: tampered })
    .issued, false);
  for (const ttlMs of [NaN, -1, 0, Infinity, 24 * 3600_000]) {
    assert.equal(gate.issue({ instruction: ins,
      policyDecision: decision, ttlMs }).issued, false, `ttl=${ttlMs}`);
  }
  assert.equal(gate.issue({ instruction: ins, policyDecision: decision,
    nowMs: NaN }).issued, false);
  const a = gate.issue({ instruction: ins, policyDecision: decision });
  const b = gate.issue({ instruction: ins, policyDecision: decision });
  assert.equal(a.issued, true);
  assert.notEqual(a.authorization.nonce, b.authorization.nonce);
  assert.match(a.authorization.nonce, /^[0-9a-f]{64}$/);
  assert.equal(gate.consume(a.authorization, ins, { nowMs: NaN })
    .consumed, false);
  assert.equal(gate.consume(a.authorization, ins).consumed, true);
  assert.equal(gate.consume(a.authorization, ins).consumed, false);
});

test('P1 receipt memory registry: rejected receipt burns nothing (PG parity)', () => {
  const base = { sender: SRC, destination: DST, asset: 'XLM',
    amount: '5', memo: 'm', preflightVerdict: 'GO',
    finalGateResult: 'READY FOR HUMAN SIGNING', status: 'VERIFIED',
    operationIndex: 0, ledger: 100, ledgerVerificationResult: 'proven',
    recoveryActions: [], reconciliationResult: 'matched',
    issuedAtMs: 2000, evidenceFetchedAtMs: 1000, evidenceFreshnessMs: 60000 };
  const hashA = 'a'.repeat(64), hashB = 'b'.repeat(64);
  const reg = new ReceiptReplayRegistry();
  const first = sealReceipt({ ...base, paymentId: 'p1',
    idempotencyKey: 'k1', transactionHash: hashA });
  assert.equal(reg.register(first).ok, true);
  // Conflicts on idempotency (k1) but claims a NEW operation (hashB):
  // previously byOperation was mutated before the idempotency check.
  const conflicting = sealReceipt({ ...base, paymentId: 'p2',
    idempotencyKey: 'k1', transactionHash: hashB });
  assert.equal(reg.register(conflicting).ok, false);
  // The genuine owner of hashB must still register.
  const genuine = sealReceipt({ ...base, paymentId: 'p3',
    idempotencyKey: 'k3', transactionHash: hashB });
  assert.equal(reg.register(genuine).ok, true,
    'partial mutation blocked the genuine receipt');
  // Uppercase hash normalizes to the same operation identity.
  const upper = sealReceipt({ ...base, paymentId: 'p4',
    idempotencyKey: 'k4', transactionHash: hashA.toUpperCase() });
  assert.equal(upper.transactionHash, hashA);
  assert.equal(reg.register(upper).ok, false,
    'uppercase hash must conflict with the lowercase operation');
});

test('P1 registry file deleted after startup is detected, never reset', () => {
  const dir = tmp();
  try {
    const burnFile = join(dir, 'burn.json');
    const burn = new FileSigningBurnRegistry({ file: burnFile });
    assert.equal(burn.burn('k1'), true);
    unlinkSync(burnFile);
    assert.throws(() => burn.has('k1'), /deleted after startup/);
    assert.throws(() => burn.burn('k2'), /deleted after startup/);

    const authFile = join(dir, 'auth.json');
    const auth = new FileSigningAuthorizationRegistry({ file: authFile });
    unlinkSync(authFile);
    assert.throws(() => auth.export(), /deleted after startup/);

    const apprFile = join(dir, 'appr.json');
    const appr = new FileApprovalReplayRegistry({ file: apprFile });
    assert.equal(appr.record({ approverId: 'a', nonce: 'n1' }), true);
    unlinkSync(apprFile);
    assert.throws(() => appr.has({ approverId: 'a', nonce: 'n1' }),
      /deleted after startup/);

    const guardFile = join(dir, 'guard.json');
    const guard = new DuplicateGuard(new FileGuardStore(guardFile));
    const payout = { sender: SRC, destination: DST, asset: 'XLM',
      amount: '5', memo: 'm', idempotencyKey: 'del-1' };
    assert.equal(guard.reserve(payout, 'op').reserved, true);
    unlinkSync(guardFile);
    assert.throws(() => guard.check(payout), /deleted after startup/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('P1 RecoveryMachine refuses existing file; resume rejects illegal transitions', () => {
  const dir = tmp();
  try {
    const file = join(dir, 'recovery.json');
    const m = new RecoveryMachine({ id: 'r1',
      payout: { destination: DST, amount: '5' }, file });
    assert.equal(m.transition('SUBMITTED').ok, true);
    assert.throws(() => new RecoveryMachine({ id: 'r1',
      payout: { destination: DST, amount: '5' }, file }),
      /already exists/);
    const resumed = RecoveryMachine.resume(file);
    assert.equal(resumed.state, 'UNKNOWN',
      'in-flight at restart resumes UNKNOWN');
    // Forged chain: legal hashes, illegal jump to REISSUE_ELIGIBLE.
    let chain = appendEntry([], { type: 'created',
      payload: { id: 'r2', state: 'NOT_SUBMITTED',
        payout: { destination: DST } }, atMs: 1000 });
    chain = appendEntry(chain, { type: 'transition',
      payload: { id: 'r2', from: 'NOT_SUBMITTED', to: 'REISSUE_ELIGIBLE',
        evidenceDigestKeys: [] }, atMs: 2000 });
    const forgedFile = join(dir, 'forged.json');
    writeFileSync(forgedFile, JSON.stringify({ id: 'r2',
      payout: { destination: DST }, state: 'REISSUE_ELIGIBLE',
      chain, createdAtMs: 1000, updatedAtMs: 2000, reissueCount: 0 }));
    assert.throws(() => RecoveryMachine.resume(forgedFile),
      /illegal transition/);
    assert.ok(RECOVERY_TRANSITIONS.NOT_SUBMITTED);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('P1 SubmissionTracker evidence whitelist: payout/hash override refused', () => {
  const payout = { sender: SRC, destination: DST, asset: 'XLM',
    amount: '5', memo: 'm' };
  const tracker = new SubmissionTracker({ payout });
  tracker.markSubmitted({ hash: 'a'.repeat(64), maxTime: 9999999999 });
  const record = { hash: 'b'.repeat(64), successful: true, ledger: 10,
    source_account: SRC, memo: 'm' };
  const operations = [{ type: 'payment', to: DST, asset_type: 'native',
    amount: '5.0000000' }];
  // Evidence tries to override expectedHash + payout to match itself.
  const r = tracker.confirm({ record, operations,
    expectedHash: 'b'.repeat(64),
    payout: { ...payout, destination: DST } });
  assert.equal(r.ok, false, 'hash override must not confirm');
  assert.equal(tracker.state, 'SUBMITTED');
  const good = { ...record, hash: 'a'.repeat(64) };
  assert.equal(tracker.confirm({ record: good, operations }).ok, true);
});

test('P1 production REST gate: auth, PostgreSQL-shared guard, idempotency, rate limit, unknown options', () => {
  const dir = tmp();
  try {
    const env = { PRAESIDIUM_PRODUCTION: 'true',
      PRAESIDIUM_DEPLOYMENT_MODE: 'strict' };
    // No auth.
    assert.throws(() => createRestHandler({ env }), /authentication/);
    // Auth but memory guard.
    assert.throws(() => createRestHandler({ env, apiKey: 'k' }),
      /PostgreSQL-shared guard/);
    // SQLite :memory: and durable SQLite file are one-host/non-durable:
    // both refused in production (multi-operator requires PostgreSQL).
    const memGuard = new DuplicateGuard(new SqliteGuardStore(':memory:'));
    assert.throws(() => createRestHandler(
      { env, apiKey: 'k', guard: memGuard }), /PostgreSQL-shared/);
    memGuard.store.close();
    const fileGuard = new DuplicateGuard(
      new SqliteGuardStore(join(dir, 'guard.db')));
    assert.throws(() => createRestHandler(
      { env, apiKey: 'k', guard: fileGuard }), /PostgreSQL-shared/);
    fileGuard.store.close();
    // PostgreSQL-shared guard (branded AsyncDuplicateGuard; pool is a
    // construction-only double here — real PG behaviour is CI-tested
    // against a live server) + idempotency/rate-limit refusals.
    const pool = { on() {}, async connect() {
      return { async query() { return { rows: [], rowCount: 0 }; },
        release() {} }; },
      async query() { return { rows: [], rowCount: 0 }; } };
    const guard = new AsyncDuplicateGuard(new PostgresGuardStore(pool));
    assert.throws(() => createRestHandler(
      { env, apiKey: 'k', guard, idempotency: false }), /idempotency/);
    assert.throws(() => createRestHandler(
      { env, apiKey: 'k', guard, tenantRateLimit: false }), /rate limit/);
    assert.throws(() => createAegisServer(
      { env, apiKey: 'k', guard, rateLimit: false, logger: false }),
      /rate limit/);
    // Full production config starts.
    const handler = createRestHandler({ env, apiKey: 'k', guard });
    assert.equal(typeof handler, 'function');
    const server = createAegisServer(
      { env, apiKey: 'k', guard, logger: false });
    server.close();
    // Unknown options rejected everywhere (misspelled security opts).
    assert.throws(() => createRestHandler({ apiKye: 'k' }), /unknown/);
    assert.throws(() => createAegisServer({ rateLimt: false }), /unknown/);
    assert.throws(() => createRestHandler(
      { tenants: { a: { apiKey: 'k', gaurd: null } } }), /unknown/);
    assert.throws(() => createRestHandler(
      { idempotency: { ttl: 5 } }), /unknown/);
    // Explicit production flag without env also gates.
    assert.throws(() => createRestHandler(
      { production: true, deploymentMode: 'strict', env: {} }),
      /authentication/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('P1 env boolean strict: true/Production/whitespace recognised, junk refused', () => {
  assert.equal(parseEnvBoolean(' true '), true);
  assert.equal(parseEnvBoolean('TRUE'), true);
  assert.equal(parseEnvBoolean('0'), false);
  assert.equal(parseEnvBoolean(''), false);
  assert.throws(() => parseEnvBoolean('yes'), /not a recognized boolean/);
  assert.equal(isProductionEnv({ NODE_ENV: ' Production ' }), true);
  assert.equal(isProductionEnv({ PRAESIDIUM_PRODUCTION: 'true' }), true);
  assert.equal(isProductionEnv({ NODE_ENV: 'development' }), false);
  assert.throws(() => assertProductionDeployment(
    { env: { PRAESIDIUM_PRODUCTION: 'yes' } }), /boolean/);
  assert.throws(() => assertProductionDeployment(
    { env: { NODE_ENV: 'Production' } }), /refusing production/);
  assert.equal(resolveDeploymentMode(
    { env: { PRAESIDIUM_DEPLOYMENT_MODE: ' Strict ' } }).mode, 'strict');
  assert.equal(resolveDeploymentMode(
    { env: { PRAESIDIUM_STRICT_DEFAULT: 'yes' } }).ok, false);
});

test('P0-3 bare Client transactions serialize; nested refused; lock_timeout set', async () => {
  const log = [];
  let active = 0, maxActive = 0;
  const client = { query: async sql => {
    if (sql === 'BEGIN') { active++; maxActive = Math.max(maxActive, active); }
    if (sql === 'COMMIT' || sql === 'ROLLBACK') active--;
    log.push(sql);
    await new Promise(r => setTimeout(r, 5));
    return { rows: [], rowCount: 0 };
  } };
  const results = await Promise.all([1, 2, 3].map(i =>
    withTransaction(client, async q => {
      await q(`SELECT ${i}`);
      return i;
    })));
  assert.deepEqual(results, [1, 2, 3]);
  assert.equal(maxActive, 1, 'bare Client transactions never interleave');
  assert.ok(log.some(s => /SET LOCAL lock_timeout/.test(s)));
  await assert.rejects(
    withTransaction(client, async () => {
      await withTransaction(client, async () => {});
    }), /nested/);
  await assert.rejects(
    withTransaction(client, async () => {}, { lockTimeoutMs: NaN }),
    /lockTimeoutMs/);
});

test('P0-3 COMMIT ambiguous is distinguishable; broken pool conn released with error', async () => {
  const releases = [];
  const pool = { connect: async () => ({
    query: async sql => {
      if (sql === 'COMMIT') throw new Error('connection terminated');
      return { rows: [], rowCount: 0 };
    },
    release: err => releases.push(err ?? null),
  }) };
  await assert.rejects(withTransaction(pool, async () => 'done'),
    e => e instanceof CommitAmbiguousError
      && e.code === 'COMMIT_AMBIGUOUS' && e.outcomeUnknown === true);
  assert.equal(releases.length, 1);
  assert.ok(releases[0] instanceof Error,
    'broken connection destroyed via release(err), not pooled');
  // Rollback failure also destroys the connection.
  const releases2 = [];
  const pool2 = { connect: async () => ({
    query: async sql => {
      if (sql === 'ROLLBACK') throw new Error('dead');
      return { rows: [], rowCount: 0 };
    },
    release: err => releases2.push(err ?? null),
  }) };
  await assert.rejects(withTransaction(pool2, async () => {
    throw new Error('fn failed');
  }), /fn failed/);
  assert.ok(releases2[0] instanceof Error);
});

test('P0-3 receiptRegistrationStatus reconciles ambiguous commit outcomes', async () => {
  const pool = fakePool();
  const pg = new PostgresSecurityRegistries(pool);
  const receipt = sealReceipt({ paymentId: 'amb-1', sender: SRC,
    destination: DST, asset: 'XLM', amount: '5', memo: 'm',
    idempotencyKey: 'amb-k', preflightVerdict: 'GO',
    finalGateResult: 'READY FOR HUMAN SIGNING', status: 'VERIFIED',
    transactionHash: 'c'.repeat(64), operationIndex: 0, ledger: 100,
    ledgerVerificationResult: 'proven', recoveryActions: [],
    reconciliationResult: 'matched', issuedAtMs: 2000,
    evidenceFetchedAtMs: 1000, evidenceFreshnessMs: 60000 });
  assert.equal((await pg.receiptRegistrationStatus(receipt)).state,
    'not-registered');
  // registerReceipt needs advisory locks + owner selects: fake pool
  // lacks tx semantics, so claim identities directly to simulate a
  // landed commit, then verify the lookup reports registered.
  for (const [ns, key, owner] of [
      ['receipt-digest', receipt.integrityDigest, 'amb-1'],
      ['receipt-payment', 'amb-1', receipt.integrityDigest],
      ['receipt-operation', `${'c'.repeat(64)}:0`, 'amb-1'],
      ['receipt-idempotency', `${SRC}\namb-k`, 'amb-1']])
    pool.rows.set(`${ns}|${key}`, { owner, record: { owner } });
  assert.equal((await pg.receiptRegistrationStatus(receipt)).state,
    'registered');
  pool.rows.set(`receipt-payment|amb-1`,
    { owner: 'other-digest', record: { owner: 'other-digest' } });
  assert.equal((await pg.receiptRegistrationStatus(receipt)).state,
    'conflict');
});

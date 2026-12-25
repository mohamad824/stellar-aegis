// Fase 4 regression suite: durable multi-process signing
// authorization. Gaps pinned: authorization was unsigned, had no
// nonce/expiry, and lived only in one process's WeakMap; the shared
// registry recorded only opaque envelope burns, so a signer in
// another process could not verify an authorization was ever issued
// and replay defence rested on each process re-running the gate.
// Now: signed authorization (pinned authorizer key) + durable
// registry (single-use nonce, per-step tx fingerprint, network
// binding, expiry, atomic cross-process consumption, revocation),
// with operator key rotation/revocation honoured at consumption.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildUnsigned, verifyBeforeSigning }
  from '../src/engines/planner.mjs';
import { DuplicateGuard, MemoryGuardStore, reservePlan }
  from '../src/engines/guard.mjs';
import {
  bindPlanXdr, consumeSigningAuthorization, issueSigningAuthorization,
  registerSigningAuthorization, signingTxFingerprint,
  verifySigningAuthorization, DEFAULT_SIGNING_AUTHORIZATION_TTL_MS,
} from '../src/signing-gate.mjs';
import {
  FileSigningAuthorizationRegistry, MemorySigningAuthorizationRegistry,
} from '../src/shared-registry.mjs';
import { generateOperatorKeyPair } from '../src/operator-auth.mjs';
import {
  KEY_ROLES, createOperatorKeyRegistry, registerOperatorKey,
  rotateOperatorKey, revokeOperatorKey, proveKeyPossession,
  operatorKeyId, signingAuthorizerStatusCheck,
} from '../src/operator-key-registry.mjs';
import { walletAdapter } from '../src/integrations.mjs';

const acct = n => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, n));
const SRC = acct(51), DST = acct(52);
const T0 = Date.now();
const AUTHORIZER_ID = 'gate-1';
const authorizer = generateOperatorKeyPair();
const trusted = { [AUTHORIZER_ID]: authorizer.publicKeyHex };
let counter = 0;
const tmpFile = name =>
  join(mkdtempSync(join(tmpdir(), 'praesidium-fase4-')), name);

// Gate-passing one-payment plan; fresh sequence per call so envelopes
// never collide with the process-wide burn set.
function makeGate({ issuedAtMs = T0, ttlMs = undefined,
    signingAuthorizer = { authorizerId: AUTHORIZER_ID,
      privateKey: authorizer.privateKeyPem } } = {}) {
  const n = ++counter;
  const sequence = String(20000 + n * 10);
  const plan = { memo: 'salary', networkPassphrase: S.Networks.PUBLIC,
    steps: [{ step: 1, action: 'sender_reissues_payments', signer: SRC,
      sequenceUsed: sequence,
      xdr: buildUnsigned({ source: SRC, sequence, memo: 'salary',
        networkPassphrase: S.Networks.PUBLIC,
        operations: [S.Operation.payment({ destination: DST,
          asset: S.Asset.native(), amount: '5' })] }),
      payments: [{ destination: DST, asset: 'XLM', amount: '5',
        memo: 'salary', sender: SRC, idempotencyKey: `fase4-${n}` }] }] };
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const res = reservePlan(plan, guard, 'fase4-test');
  assert.equal(res.reserved, true, res.detail);
  const states = {
    [SRC]: { exists: true, xlm: 1000, balances: {}, trustlines: {}, subentryCount: 1 },
    [DST]: { exists: true, xlm: 100, balances: {}, trustlines: {}, subentryCount: 1 } };
  const gateArgs = { guard, reservationIds: res.reservationIds,
    currentSequences: { [SRC]: sequence }, states,
    signingAuthorizer, authorizationNowMs: issuedAtMs,
    ...(ttlMs != null ? { authorizationTtlMs: ttlMs } : {}) };
  const gate = verifyBeforeSigning(plan, gateArgs);
  assert.equal(gate.ok, true, gate.warning);
  return { plan, gate, gateArgs, xdr: plan.steps[0].xdr,
    auth: gate.authorization };
}
const serialized = auth => JSON.parse(JSON.stringify(auth));
const consumeDurable = (auth, xdr, registry, extra = {}) =>
  consumeSigningAuthorization(serialized(auth), {
    xdr, networkPassphrase: S.Networks.PUBLIC,
    authorizationRegistry: registry, trustedAuthorizers: trusted,
    nowMs: T0 + 60_000, ...extra });

test('signed authorization carries nonce, expiry, fingerprint, hex tx hash', () => {
  const { auth, gate } = makeGate();
  assert.match(auth.nonce, /^[0-9a-f]{64}$/);
  assert.equal(auth.issuedAtMs, T0);
  assert.equal(auth.expiresAtMs - auth.issuedAtMs,
    DEFAULT_SIGNING_AUTHORIZATION_TTL_MS);
  assert.equal(auth.durable, true);
  assert.equal(auth.consumableInProcessOnly, false);
  assert.equal(auth.authorizerId, AUTHORIZER_ID);
  assert.ok(auth.signature?.signatureHex);
  const step = auth.steps[0];
  assert.match(step.txHash, /^[0-9a-f]{64}$/); // not comma-decimal bytes
  assert.match(step.txFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(step.txFingerprint,
    signingTxFingerprint(step, S.Networks.PUBLIC));
  assert.notEqual(step.txFingerprint,
    signingTxFingerprint(step, S.Networks.TESTNET)); // network-bound
  assert.equal(gate.xdrBinding.steps[0].txFingerprint, step.txFingerprint);
  const again = makeGate();
  assert.notEqual(again.auth.nonce, auth.nonce);
});

test('unsigned legacy authorization: in-process only, expiry enforced, expiry does not burn', () => {
  const { auth, xdr } = makeGate({ signingAuthorizer: null, ttlMs: 60_000 });
  assert.equal(auth.durable, false);
  assert.equal(auth.consumableInProcessOnly, true);
  assert.equal(auth.signature, null);
  const expired = consumeSigningAuthorization(auth,
    { xdr, nowMs: T0 + 60_001 });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, 'AUTHORIZATION_EXPIRED');
  // Not burned by the expired attempt: still consumable in-window.
  const ok = consumeSigningAuthorization(auth, { xdr, nowMs: T0 + 1000 });
  assert.equal(ok.ok, true, ok.reason);
  assert.equal(ok.burnScope, 'in-process');
  assert.equal(ok.nonce, auth.nonce);
  const replay = consumeSigningAuthorization(auth, { xdr, nowMs: T0 + 2000 });
  assert.equal(replay.ok, false);
  assert.match(replay.reason, /duplicate signing/);
});

const childConsumeScript = `
import { consumeSigningAuthorization } from ${JSON.stringify(new URL('../src/signing-gate.mjs', import.meta.url).href)};
import { FileSigningAuthorizationRegistry } from ${JSON.stringify(new URL('../src/shared-registry.mjs', import.meta.url).href)};
const input = JSON.parse(process.argv[1]);
const registry = new FileSigningAuthorizationRegistry({ file: input.file });
const r = consumeSigningAuthorization(input.authorization, {
  xdr: input.xdr, networkPassphrase: input.network,
  authorizationRegistry: registry,
  trustedAuthorizers: { [input.authorizerId]: input.publicKeyHex },
  nowMs: input.nowMs });
console.log(JSON.stringify({ ok: r.ok, code: r.code ?? null,
  burnScope: r.burnScope ?? null }));
`;
const childInput = (file, auth, xdr) => JSON.stringify({
  file, authorization: serialized(auth), xdr,
  network: S.Networks.PUBLIC, authorizerId: AUTHORIZER_ID,
  publicKeyHex: authorizer.publicKeyHex, nowMs: T0 + 60_000 });

test('durable authorization consumed in a child process; replay refused from durable state', () => {
  const { auth, xdr } = makeGate();
  const file = tmpFile('auth.json');
  const registry = new FileSigningAuthorizationRegistry({ file });
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).ok, true);
  const out = execFileSync(process.execPath,
    ['--input-type=module', '-e', childConsumeScript,
     childInput(file, auth, xdr)], { encoding: 'utf8' });
  const child = JSON.parse(out.trim());
  assert.equal(child.ok, true, out);
  assert.equal(child.burnScope, 'durable-authorization-registry');
  // This process never consumed it locally, yet durable state refuses.
  const replay = consumeDurable(auth, xdr, registry);
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'FINGERPRINT_ALREADY_CONSUMED');
  assert.equal(registry.get(auth.nonce).consumed.length, 1);
});

test('concurrent multi-process consumption: exactly one winner', async () => {
  const { auth, xdr } = makeGate();
  const file = tmpFile('auth.json');
  const registry = new FileSigningAuthorizationRegistry({ file });
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).ok, true);
  const runChild = () => new Promise((resolve, reject) => {
    const p = spawn(process.execPath,
      ['--input-type=module', '-e', childConsumeScript,
       childInput(file, auth, xdr)], { encoding: 'utf8' });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => code === 0
      ? resolve(JSON.parse(out.trim()))
      : reject(new Error(`child ${code}: ${err}`)));
  });
  const results = await Promise.all(
    Array.from({ length: 8 }, runChild));
  assert.equal(results.filter(r => r.ok).length, 1, JSON.stringify(results));
  assert.equal(results.filter(r => !r.ok).length, 7);
  assert.equal(registry.get(auth.nonce).consumed.length, 1);
});

test('serialized token alone, unpinned/wrong key, tamper, unregistered: all refused, nothing burned', () => {
  const { auth, xdr } = makeGate();
  const file = tmpFile('auth.json');
  const registry = new FileSigningAuthorizationRegistry({ file });
  // No registry: serialized copy never authorizes.
  assert.equal(consumeSigningAuthorization(serialized(auth),
    { xdr, nowMs: T0 + 1000 }).ok, false);
  // Registered but no pinned trust / wrong pinned key.
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).ok, true);
  const noTrust = consumeSigningAuthorization(serialized(auth), { xdr,
    authorizationRegistry: registry, nowMs: T0 + 1000 });
  assert.equal(noTrust.code, 'TRUSTED_AUTHORIZER_NOT_CONFIGURED');
  const wrongTrust = consumeDurable(auth, xdr, registry, {
    trustedAuthorizers: { [AUTHORIZER_ID]:
      generateOperatorKeyPair().publicKeyHex } });
  assert.equal(wrongTrust.ok, false);
  assert.match(wrongTrust.code, /SIGNER_KEY_NOT_TRUSTED|SIGNATURE_INVALID/);
  // Tampered body (signer swap, expiry extension) breaks the digest.
  const tampered = serialized(auth);
  tampered.steps[0].signer = DST;
  assert.equal(consumeSigningAuthorization(tampered, { xdr,
    authorizationRegistry: registry, trustedAuthorizers: trusted,
    nowMs: T0 + 1000 }).code, 'AUTHORIZATION_DIGEST_MISMATCH');
  const extended = serialized(auth);
  extended.expiresAtMs += 10 * 60_000;
  assert.equal(consumeSigningAuthorization(extended, { xdr,
    authorizationRegistry: registry, trustedAuthorizers: trusted,
    nowMs: T0 + 1000 }).ok, false);
  // Different envelope than authorized.
  const other = makeGate();
  const wrongXdr = consumeDurable(auth, other.xdr, registry);
  assert.equal(wrongXdr.code, 'ENVELOPE_NOT_AUTHORIZED');
  // None of the attacks consumed the nonce: genuine consume still works.
  assert.equal(registry.get(auth.nonce).consumed.length, 0);
  assert.equal(consumeDurable(auth, xdr, registry).ok, true);
  // Signed but never registered.
  const unregistered = makeGate();
  const refused = consumeDurable(unregistered.auth, unregistered.xdr,
    new FileSigningAuthorizationRegistry({ file: tmpFile('auth.json') }));
  assert.equal(refused.code, 'AUTHORIZATION_NOT_REGISTERED');
});

test('live authorization with a registry is never downgraded: unregistered refused, registered consumes', () => {
  const { auth, xdr } = makeGate();
  const registry = new FileSigningAuthorizationRegistry(
    { file: tmpFile('auth.json') });
  const downgrade = consumeSigningAuthorization(auth, { xdr,
    authorizationRegistry: registry, trustedAuthorizers: trusted,
    nowMs: T0 + 1000 });
  assert.equal(downgrade.ok, false);
  assert.equal(downgrade.code, 'AUTHORIZATION_NOT_REGISTERED');
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).ok, true);
  const ok = consumeSigningAuthorization(auth, { xdr,
    authorizationRegistry: registry, trustedAuthorizers: trusted,
    nowMs: T0 + 2000 });
  assert.equal(ok.ok, true, ok.reason);
  assert.equal(ok.burnScope, 'durable-authorization-registry');
});

test('duplicate nonce and second live authorization for same envelope refused at registration', () => {
  const { auth, plan, gateArgs } = makeGate();
  const registry = new FileSigningAuthorizationRegistry(
    { file: tmpFile('auth.json') });
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).ok, true);
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).reason, 'DUPLICATE_NONCE');
  const second = verifyBeforeSigning(plan,
    { ...gateArgs, authorizationNowMs: T0 + 1000 });
  assert.equal(second.ok, true, second.warning);
  const conflict = registerSigningAuthorization(
    second.authorization, registry, { nowMs: T0 + 1000 });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, 'FINGERPRINT_ALREADY_AUTHORIZED');
});

test('durable expiry: refused, not consumed, prunable, fresh authorization then allowed', () => {
  const { auth, xdr, plan, gateArgs } = makeGate({ ttlMs: 60_000 });
  const registry = new FileSigningAuthorizationRegistry(
    { file: tmpFile('auth.json') });
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).ok, true);
  const expired = consumeDurable(auth, xdr, registry,
    { nowMs: T0 + 60_001 });
  assert.equal(expired.code, 'AUTHORIZATION_EXPIRED');
  assert.equal(registry.get(auth.nonce).consumed.length, 0);
  assert.deepEqual(registry.pruneExpired({ nowMs: T0 + 60_001 }),
    { ok: true, pruned: 1, retained: 0 });
  const fresh = verifyBeforeSigning(plan,
    { ...gateArgs, authorizationNowMs: T0 + 61_000 });
  assert.equal(fresh.ok, true, fresh.warning);
  assert.equal(registerSigningAuthorization(fresh.authorization,
    registry, { nowMs: T0 + 61_000 }).ok, true);
  assert.equal(consumeDurable(fresh.authorization, xdr, registry,
    { nowMs: T0 + 62_000 }).ok, true);
  // Consumed records are replay evidence: never pruned.
  assert.deepEqual(registry.pruneExpired({ nowMs: T0 + 10_000_000 }),
    { ok: true, pruned: 0, retained: 1 });
});

test('network binding: testnet consumption of mainnet authorization refused, not consumed', () => {
  const { auth, xdr } = makeGate();
  const registry = new FileSigningAuthorizationRegistry(
    { file: tmpFile('auth.json') });
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).ok, true);
  const wrong = consumeDurable(auth, xdr, registry,
    { networkPassphrase: S.Networks.TESTNET });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, 'NETWORK_MISMATCH');
  assert.equal(registry.get(auth.nonce).consumed.length, 0);
  assert.equal(consumeDurable(auth, xdr, registry).ok, true);
});

test('revoked authorization refused; fresh authorization for same envelope allowed after revoke', () => {
  const { auth, xdr, plan, gateArgs } = makeGate();
  const registry = new FileSigningAuthorizationRegistry(
    { file: tmpFile('auth.json') });
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).ok, true);
  assert.equal(registry.revoke(auth.nonce,
    { revokedAtMs: T0 + 1000, reason: 'operator hold' }).ok, true);
  const refused = consumeDurable(auth, xdr, registry);
  assert.equal(refused.code, 'AUTHORIZATION_REVOKED');
  const fresh = verifyBeforeSigning(plan,
    { ...gateArgs, authorizationNowMs: T0 + 2000 });
  assert.equal(registerSigningAuthorization(fresh.authorization,
    registry, { nowMs: T0 + 2000 }).ok, true);
  assert.equal(consumeDurable(fresh.authorization, xdr, registry,
    { nowMs: T0 + 3000 }).ok, true);
});

test('multi-step authorization: nonce+fingerprint single-use per step', () => {
  const seq = String(40000 + (++counter) * 10);
  const step = (n, sequenceUsed, amount) => ({
    step: n, action: 'sender_reissues_payments', signer: SRC,
    sequenceUsed,
    xdr: buildUnsigned({ source: SRC, sequence: sequenceUsed,
      memo: 'salary', networkPassphrase: S.Networks.PUBLIC,
      operations: [S.Operation.payment({ destination: DST,
        asset: S.Asset.native(), amount })] }),
    payments: [{ destination: DST, asset: 'XLM', amount,
      memo: 'salary', sender: SRC }] });
  const plan = { memo: 'salary', networkPassphrase: S.Networks.PUBLIC,
    steps: [step(1, seq, '5'),
      step(2, String(BigInt(seq) + 1n), '6')] };
  const binding = bindPlanXdr(plan);
  assert.equal(binding.bound, true, JSON.stringify(binding.errors));
  const registry = new MemorySigningAuthorizationRegistry();
  const auth = issueSigningAuthorization({ binding, reservationIds: [],
    authorizerId: AUTHORIZER_ID,
    authorizerPrivateKey: authorizer.privateKeyPem,
    issuedAtMs: T0, registry });
  assert.equal(registry.has(auth.nonce), true);
  for (const s of plan.steps) {
    assert.equal(consumeDurable(auth, s.xdr, registry).ok, true);
    const replay = consumeDurable(auth, s.xdr, registry);
    assert.equal(replay.ok, false);
    assert.match(replay.reason, /duplicate signing|already consumed/);
  }
  assert.equal(registry.get(auth.nonce).consumed.length, 2);
});

// --- Operator key rotation / revocation integration -------------------
let registryCounter = 0;
function keyRegistry(keyPair, { notBeforeMs = T0 - 10_000 } = {}) {
  const admin = generateOperatorKeyPair();
  const registryId = `fase4-reg-${++registryCounter}`;
  let doc = createOperatorKeyRegistry({ registryId, adminId: 'admin-1',
    adminPrivateKey: admin.privateKeyPem, createdAtMs: notBeforeMs });
  const key = { kind: 'ed25519-hex', value: keyPair.publicKeyHex };
  doc = registerOperatorKey(doc, {
    role: KEY_ROLES.SIGNING_AUTHORIZER, subjectId: AUTHORIZER_ID, key,
    notBeforeMs, recordedAtMs: notBeforeMs,
    proofOfPossession: proveKeyPossession({ registryId,
      role: KEY_ROLES.SIGNING_AUTHORIZER, subjectId: AUTHORIZER_ID,
      key, validFromMs: notBeforeMs }, keyPair.privateKeyPem),
  }, { adminPrivateKey: admin.privateKeyPem });
  return { admin, doc, registryId };
}
const checkerFor = ({ admin, doc }) => signingAuthorizerStatusCheck(doc,
  { trustedAdminPublicKeyHex: admin.publicKeyHex });

test('key rotation: pre-rotation authorization consumable, old key refused after, new key works', () => {
  const key1 = generateOperatorKeyPair();
  const key2 = generateOperatorKeyPair();
  const { admin, doc, registryId } = keyRegistry(key1);
  const rotateAt = T0 + 60_000;
  const key2Ref = { kind: 'ed25519-hex', value: key2.publicKeyHex };
  const rotated = rotateOperatorKey(doc, {
    role: KEY_ROLES.SIGNING_AUTHORIZER, subjectId: AUTHORIZER_ID,
    fromKeyId: operatorKeyId(key1.publicKeyHex), toKey: key2Ref,
    effectiveAtMs: rotateAt, recordedAtMs: rotateAt, reason: 'scheduled',
    proofOfPossession: proveKeyPossession({ registryId,
      role: KEY_ROLES.SIGNING_AUTHORIZER, subjectId: AUTHORIZER_ID,
      key: key2Ref, validFromMs: rotateAt }, key2.privateKeyPem),
  }, { adminPrivateKey: admin.privateKeyPem });
  const check = checkerFor({ admin, doc: rotated });
  const registry = new FileSigningAuthorizationRegistry(
    { file: tmpFile('auth.json') });
  const consumeWith = (auth, xdr, keyPair, nowMs) =>
    consumeSigningAuthorization(serialized(auth), { xdr,
      networkPassphrase: S.Networks.PUBLIC,
      authorizationRegistry: registry,
      trustedAuthorizers: { [AUTHORIZER_ID]: keyPair.publicKeyHex },
      keyStatusCheck: check, nowMs });

  const before = makeGate({ issuedAtMs: T0, signingAuthorizer: {
    authorizerId: AUTHORIZER_ID, privateKey: key1.privateKeyPem } });
  assert.equal(registerSigningAuthorization(before.auth, registry,
    { nowMs: T0 }).ok, true);
  assert.equal(consumeWith(before.auth, before.xdr, key1,
    rotateAt + 60_000).ok, true);

  const afterOld = makeGate({ issuedAtMs: rotateAt + 1000,
    signingAuthorizer: { authorizerId: AUTHORIZER_ID,
      privateKey: key1.privateKeyPem } });
  assert.equal(registerSigningAuthorization(afterOld.auth, registry,
    { nowMs: rotateAt + 1000 }).ok, true);
  const refused = consumeWith(afterOld.auth, afterOld.xdr, key1,
    rotateAt + 2000);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'AUTHORIZER_KEY_NOT_TRUSTED_AT_ISSUANCE');

  const afterNew = makeGate({ issuedAtMs: rotateAt + 3000,
    signingAuthorizer: { authorizerId: AUTHORIZER_ID,
      privateKey: key2.privateKeyPem } });
  assert.equal(registerSigningAuthorization(afterNew.auth, registry,
    { nowMs: rotateAt + 3000 }).ok, true);
  assert.equal(consumeWith(afterNew.auth, afterNew.xdr, key2,
    rotateAt + 4000).ok, true);
});

test('key revocation kills outstanding authorizations (compromise window, after-issuance, retroactive)', () => {
  const scenarios = [
    // [compromisedSinceMs, expectedCodePattern]
    [T0 - 5000, /AUTHORIZER_KEY_(NOT_TRUSTED_AT_ISSUANCE|REVOKED)/],
    [T0 + 30_000, /AUTHORIZER_KEY_REVOKED/], // issued before compromise
    [null, /AUTHORIZER_KEY_(NOT_TRUSTED_AT_ISSUANCE|REVOKED)/],
  ];
  for (const [compromisedSinceMs, pattern] of scenarios) {
    const key1 = generateOperatorKeyPair();
    const { admin, doc } = keyRegistry(key1);
    const { auth, xdr } = makeGate({ issuedAtMs: T0,
      signingAuthorizer: { authorizerId: AUTHORIZER_ID,
        privateKey: key1.privateKeyPem } });
    const registry = new FileSigningAuthorizationRegistry(
      { file: tmpFile('auth.json') });
    assert.equal(registerSigningAuthorization(auth, registry,
      { nowMs: T0 }).ok, true);
    const revoked = revokeOperatorKey(doc, {
      role: KEY_ROLES.SIGNING_AUTHORIZER, subjectId: AUTHORIZER_ID,
      keyId: operatorKeyId(key1.publicKeyHex),
      effectiveAtMs: T0 + 60_000, recordedAtMs: T0 + 60_000,
      compromisedSinceMs, reason: 'compromise' },
      { adminPrivateKey: admin.privateKeyPem });
    const refused = consumeSigningAuthorization(serialized(auth), { xdr,
      networkPassphrase: S.Networks.PUBLIC,
      authorizationRegistry: registry,
      trustedAuthorizers: { [AUTHORIZER_ID]: key1.publicKeyHex },
      keyStatusCheck: checkerFor({ admin, doc: revoked }),
      nowMs: T0 + 120_000 });
    assert.equal(refused.ok, false, String(compromisedSinceMs));
    assert.match(refused.code, pattern);
    assert.equal(registry.get(auth.nonce).consumed.length, 0);
  }
});

test('corrupt durable registry fails closed at startup and at consumption', () => {
  const file = tmpFile('auth.json');
  writeFileSync(file, 'not json{{{');
  assert.throws(() => new FileSigningAuthorizationRegistry({ file }),
    /unreadable|malformed/);
  const { auth, xdr } = makeGate();
  const file2 = tmpFile('auth.json');
  const registry = new FileSigningAuthorizationRegistry({ file: file2 });
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).ok, true);
  writeFileSync(file2, JSON.stringify({ format: 'evil', authorizations: [] }));
  const refused = consumeDurable(auth, xdr, registry);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'AUTHORIZATION_REGISTRY_UNAVAILABLE');
  assert.match(refused.reason, /fail-closed/);
});

test('wallet adapter consumes durable authorization exactly once', async () => {
  const { auth, xdr } = makeGate();
  const registry = new FileSigningAuthorizationRegistry(
    { file: tmpFile('auth.json') });
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).ok, true);
  let calls = 0;
  const w = walletAdapter({
    signTransaction: async x => { calls++; return 'signed:' + x; },
    authorizationRegistry: registry, trustedAuthorizers: trusted,
    nowMs: T0 + 60_000 });
  const first = await w.signUnsigned(
    { xdr, authorization: serialized(auth) });
  assert.equal(first.signed, true, first.reason);
  assert.equal(first.burnScope, 'durable-authorization-registry');
  assert.equal(first.nonce, auth.nonce);
  const second = await w.signUnsigned(
    { xdr, authorization: serialized(auth) });
  assert.equal(second.signed, false);
  assert.equal(calls, 1);
});

test('gate issuance failure is DO NOT SIGN, never ok without authorization', () => {
  const { plan, gateArgs } = makeGate();
  const badAuthorizer = verifyBeforeSigning(plan, { ...gateArgs,
    signingAuthorizer: { authorizerId: AUTHORIZER_ID } }); // no key
  assert.equal(badAuthorizer.ok, false);
  assert.equal(badAuthorizer.authorization, null);
  assert.match(badAuthorizer.warning, /DO NOT SIGN/);
  const excessiveTtl = verifyBeforeSigning(plan, { ...gateArgs,
    authorizationTtlMs: 48 * 60 * 60 * 1000 });
  assert.equal(excessiveTtl.ok, false);
  assert.equal(excessiveTtl.authorization, null);
});

test('verifySigningAuthorization is pure: verification does not consume', () => {
  const { auth, xdr } = makeGate();
  const registry = new MemorySigningAuthorizationRegistry();
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).ok, true);
  const v = verifySigningAuthorization(serialized(auth), { xdr,
    networkPassphrase: S.Networks.PUBLIC, trustedAuthorizers: trusted,
    nowMs: T0 + 1000 });
  assert.equal(v.ok, true, v.reason);
  assert.equal(registry.get(auth.nonce).consumed.length, 0);
  assert.equal(consumeDurable(auth, xdr, registry).ok, true);
});

test('hardening: NaN clock and malformed shapes refuse, never bypass expiry or corrupt registry', () => {
  const { auth, xdr } = makeGate();
  const registry = new MemorySigningAuthorizationRegistry();
  assert.equal(registerSigningAuthorization(auth, registry,
    { nowMs: T0 }).ok, true);
  assert.equal(consumeDurable(auth, xdr, registry,
    { nowMs: NaN }).ok, false);
  assert.equal(verifySigningAuthorization(serialized(auth),
    { xdr, trustedAuthorizers: trusted, nowMs: NaN }).ok, false);
  const malformed = serialized(auth);
  malformed.reservationIds = 42;
  assert.equal(verifySigningAuthorization(malformed,
    { xdr, trustedAuthorizers: trusted, nowMs: T0 }).ok, false);
  assert.equal(registry.consume({ nonce: auth.nonce,
    txFingerprint: auth.steps[0].txFingerprint, nowMs: NaN }).ok, false);
  assert.throws(() => registry.pruneExpired({ nowMs: NaN }), /finite/);
  // Registry untouched and still consumable exactly once.
  assert.equal(registry.get(auth.nonce).consumed.length, 0);
  assert.equal(consumeDurable(auth, xdr, registry).ok, true);
});

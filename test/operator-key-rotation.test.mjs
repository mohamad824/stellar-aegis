// Operator key rotation/revocation regression tests (25 Dec 2026).
// Gap pinned: Signed Proof Certificate issuers and Evidence Registry
// authorizers had one static pinned key each — no rotation record,
// no revocation semantics. These tests pin the lifecycle: rotation
// preserves pre-rotation documents and refuses post-rotation use of
// the old key; revocation refuses documents from the compromise
// window (fully retroactive when the window is unknown); tampered
// or unpinned registries fail closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as S from '@stellar/stellar-sdk';
import { generateOperatorKeyPair, issueSignedCertificate }
  from '../src/operator-auth.mjs';
import {
  KEY_ROLES, createOperatorKeyRegistry, registerOperatorKey,
  rotateOperatorKey, revokeOperatorKey, proveKeyPossession,
  verifyOperatorKeyRegistry, operatorKeyStatusAt,
  verifyCertificateWithKeyRegistry, verifyAuthorizerAnchor,
  operatorKeyId, FileOperatorKeyRegistry,
} from '../src/operator-key-registry.mjs';

const T0 = 1_700_000_000_000;
const certFields = atMs => ({ txHash: 'ab'.repeat(32), network: 'testnet',
  ledger: 123, reservationId: 'r1', asset: 'XLM', amount: '25',
  destination: 'GDESTINATION', status: 'CONFIRMED',
  evidenceHash: 'cd'.repeat(32), verifiedAtMs: atMs });

function fixture() {
  const admin = generateOperatorKeyPair();
  const issuer1 = generateOperatorKeyPair();
  const issuer2 = generateOperatorKeyPair();
  let doc = createOperatorKeyRegistry({ registryId: 'reg-1',
    adminId: 'admin-1', adminPrivateKey: admin.privateKeyPem,
    createdAtMs: T0 });
  const key1 = { kind: 'ed25519-hex', value: issuer1.publicKeyHex };
  doc = registerOperatorKey(doc, { role: KEY_ROLES.CERTIFICATE_ISSUER,
    subjectId: 'issuer-1', key: key1, notBeforeMs: T0, recordedAtMs: T0,
    proofOfPossession: proveKeyPossession({ registryId: 'reg-1',
      role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
      key: key1, validFromMs: T0 }, issuer1.privateKeyPem) },
    { adminPrivateKey: admin.privateKeyPem });
  return { admin, issuer1, issuer2, doc };
}

const issue = (issuer, atMs) => issueSignedCertificate(certFields(atMs),
  { signer: { issuerId: 'issuer-1', privateKey: issuer.privateKeyPem } });
const verifyCert = (cert, doc, admin) => verifyCertificateWithKeyRegistry(
  cert, { registry: doc, trustedAdminPublicKeyHex: admin.publicKeyHex,
    nowMs: T0 + 10_000_000 });

test('registered issuer cert verifies; unpinned registry admin fails closed', () => {
  const { admin, issuer1, doc } = fixture();
  const cert = issue(issuer1, T0 + 1000);
  assert.equal(verifyCert(cert, doc, admin).result, 'VERIFIED');
  const unpinned = verifyCertificateWithKeyRegistry(cert,
    { registry: doc, nowMs: T0 + 10_000_000 });
  assert.equal(unpinned.result, 'INVALID');
  assert.match(unpinned.reasons[0], /TRUSTED_REGISTRY_ADMIN_NOT_CONFIGURED/);
  const wrongAdmin = generateOperatorKeyPair();
  assert.equal(verifyCert(cert, doc, wrongAdmin).result, 'INVALID');
});

test('rotation: pre-rotation cert still verifies, old key refused after, new key verifies', () => {
  const { admin, issuer1, issuer2, doc } = fixture();
  const rotateAt = T0 + 100_000;
  const key2 = { kind: 'ed25519-hex', value: issuer2.publicKeyHex };
  const rotated = rotateOperatorKey(doc, {
    role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
    fromKeyId: operatorKeyId(issuer1.publicKeyHex), toKey: key2,
    effectiveAtMs: rotateAt, recordedAtMs: rotateAt, reason: 'scheduled',
    proofOfPossession: proveKeyPossession({ registryId: 'reg-1',
      role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
      key: key2, validFromMs: rotateAt }, issuer2.privateKeyPem) },
    { adminPrivateKey: admin.privateKeyPem });

  const before = verifyCert(issue(issuer1, rotateAt - 1), rotated, admin);
  assert.equal(before.result, 'VERIFIED');
  assert.equal(before.keyStatus, 'superseded-after-issuance');

  const oldAfter = verifyCert(issue(issuer1, rotateAt), rotated, admin);
  assert.equal(oldAfter.result, 'INVALID');
  assert.match(oldAfter.reasons[0], /KEY_SUPERSEDED_AT_ISSUANCE/);

  const newAfter = verifyCert(issue(issuer2, rotateAt), rotated, admin);
  assert.equal(newAfter.result, 'VERIFIED');
  assert.equal(newAfter.keyStatus, 'active');

  // New key backdated before its window is refused too.
  const newBefore = verifyCert(issue(issuer2, rotateAt - 1), rotated, admin);
  assert.equal(newBefore.result, 'INVALID');
  assert.match(newBefore.reasons[0], /KEY_NOT_YET_VALID/);
});

test('revocation with compromise window: earlier cert flagged-valid, later refused', () => {
  const { admin, issuer1, doc } = fixture();
  const compromised = T0 + 50_000;
  const revoked = revokeOperatorKey(doc, {
    role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
    keyId: operatorKeyId(issuer1.publicKeyHex),
    effectiveAtMs: T0 + 60_000, compromisedSinceMs: compromised,
    recordedAtMs: T0 + 60_000, reason: 'laptop stolen' },
    { adminPrivateKey: admin.privateKeyPem });

  const early = verifyCert(issue(issuer1, compromised - 1), revoked, admin);
  assert.equal(early.result, 'VERIFIED');
  assert.equal(early.keyStatus, 'revoked-after-issuance');
  assert.ok(early.reasons.some(r => /KEY_LATER_REVOKED/.test(r)));

  const late = verifyCert(issue(issuer1, compromised), revoked, admin);
  assert.equal(late.result, 'INVALID');
  assert.match(late.reasons[0], /KEY_COMPROMISED_AT_ISSUANCE/);
});

test('revocation without compromise window is fully retroactive', () => {
  const { admin, issuer1, doc } = fixture();
  const revoked = revokeOperatorKey(doc, {
    role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
    keyId: operatorKeyId(issuer1.publicKeyHex),
    effectiveAtMs: T0 + 60_000, recordedAtMs: T0 + 60_000,
    reason: 'compromise window unknown' },
    { adminPrivateKey: admin.privateKeyPem });
  const cert = verifyCert(issue(issuer1, T0 + 1), revoked, admin);
  assert.equal(cert.result, 'INVALID');
  assert.match(cert.reasons[0], /KEY_REVOKED_RETROACTIVE/);
});

test('unknown issuer key and tampered registry fail closed', () => {
  const { admin, issuer1, doc } = fixture();
  const stranger = generateOperatorKeyPair();
  const cert = issue(stranger, T0 + 1000);
  const r = verifyCert(cert, doc, admin);
  assert.equal(r.result, 'INVALID');
  assert.match(r.reasons[0], /KEY_NOT_IN_REGISTRY/);

  const tampered = structuredClone(doc);
  tampered.events[0].notBeforeMs = T0 - 999_999; // backdate trust window
  const v = verifyOperatorKeyRegistry(tampered,
    { trustedAdminPublicKeyHex: admin.publicKeyHex });
  assert.equal(v.ok, false);

  const dropped = structuredClone(doc);
  dropped.events = [];
  // Empty log is chain-valid but trusts nobody: cert must refuse.
  assert.equal(verifyCert(issue(issuer1, T0 + 1), dropped, admin).result,
    'INVALID');
});

test('invalid transitions are refused before signing', () => {
  const { admin, issuer1, issuer2, doc } = fixture();
  const key1 = { kind: 'ed25519-hex', value: issuer1.publicKeyHex };
  // Duplicate registration.
  assert.throws(() => registerOperatorKey(doc, {
    role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1', key: key1,
    notBeforeMs: T0, recordedAtMs: T0,
    proofOfPossession: proveKeyPossession({ registryId: 'reg-1',
      role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
      key: key1, validFromMs: T0 }, issuer1.privateKeyPem) },
    { adminPrivateKey: admin.privateKeyPem }), /already registered/);
  // Proof of possession by the wrong key.
  const key2 = { kind: 'ed25519-hex', value: issuer2.publicKeyHex };
  assert.throws(() => proveKeyPossession({ registryId: 'reg-1',
    role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
    key: key2, validFromMs: T0 }, issuer1.privateKeyPem),
    /does not match/);
  // Rotate unknown key / revoke unknown key / wrong admin key.
  assert.throws(() => rotateOperatorKey(doc, {
    role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
    fromKeyId: 'deadbeefdeadbeef', toKey: key2,
    effectiveAtMs: T0 + 1, recordedAtMs: T0 + 1,
    proofOfPossession: proveKeyPossession({ registryId: 'reg-1',
      role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
      key: key2, validFromMs: T0 + 1 }, issuer2.privateKeyPem) },
    { adminPrivateKey: admin.privateKeyPem }), /unknown key/);
  assert.throws(() => revokeOperatorKey(doc, {
    role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
    keyId: 'deadbeefdeadbeef', effectiveAtMs: T0 + 1,
    recordedAtMs: T0 + 1 },
    { adminPrivateKey: admin.privateKeyPem }), /unknown key/);
  const otherAdmin = generateOperatorKeyPair();
  assert.throws(() => revokeOperatorKey(doc, {
    role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
    keyId: operatorKeyId(issuer1.publicKeyHex),
    effectiveAtMs: T0 + 1, recordedAtMs: T0 + 1 },
    { adminPrivateKey: otherAdmin.privateKeyPem }),
    /does not match the registry adminPublicKeyHex/);
});

test('evidence authorizer: anchor attribution across rotation and revocation', () => {
  const admin = generateOperatorKeyPair();
  const auth1 = S.Keypair.random();
  const auth2 = S.Keypair.random();
  let doc = createOperatorKeyRegistry({ registryId: 'reg-2',
    adminId: 'admin-1', adminPrivateKey: admin.privateKeyPem,
    createdAtMs: T0 });
  const k1 = { kind: 'stellar-address', value: auth1.publicKey() };
  doc = registerOperatorKey(doc, { role: KEY_ROLES.EVIDENCE_AUTHORIZER,
    subjectId: 'registry-main', key: k1, notBeforeMs: T0, recordedAtMs: T0,
    proofOfPossession: proveKeyPossession({ registryId: 'reg-2',
      role: KEY_ROLES.EVIDENCE_AUTHORIZER, subjectId: 'registry-main',
      key: k1, validFromMs: T0 }, auth1) },
    { adminPrivateKey: admin.privateKeyPem });

  const anchor = (kp, atMs) => verifyAuthorizerAnchor(
    { authorizerId: 'registry-main', authorizerAddress: kp.publicKey(),
      anchoredAtMs: atMs },
    { registry: doc, trustedAdminPublicKeyHex: admin.publicKeyHex });
  assert.equal(anchor(auth1, T0 + 1000).ok, true);
  assert.equal(anchor(auth2, T0 + 1000).ok, false); // never registered

  const rotateAt = T0 + 100_000;
  const k2 = { kind: 'stellar-address', value: auth2.publicKey() };
  doc = rotateOperatorKey(doc, { role: KEY_ROLES.EVIDENCE_AUTHORIZER,
    subjectId: 'registry-main',
    fromKeyId: operatorKeyId(auth1.publicKey()), toKey: k2,
    effectiveAtMs: rotateAt, recordedAtMs: rotateAt,
    reason: 'scheduled authorizer rotation (mirrors on-chain rotate_authorizer)',
    proofOfPossession: proveKeyPossession({ registryId: 'reg-2',
      role: KEY_ROLES.EVIDENCE_AUTHORIZER, subjectId: 'registry-main',
      key: k2, validFromMs: rotateAt }, auth2) },
    { adminPrivateKey: admin.privateKeyPem });
  assert.equal(anchor(auth1, rotateAt - 1).ok, true);   // historical anchor
  assert.equal(anchor(auth1, rotateAt).ok, false);      // old authorizer after rotation
  assert.equal(anchor(auth2, rotateAt).ok, true);       // new authorizer

  doc = revokeOperatorKey(doc, { role: KEY_ROLES.EVIDENCE_AUTHORIZER,
    subjectId: 'registry-main', keyId: operatorKeyId(auth2.publicKey()),
    effectiveAtMs: rotateAt + 10_000,
    compromisedSinceMs: rotateAt + 5_000,
    recordedAtMs: rotateAt + 10_000, reason: 'hot key leaked' },
    { adminPrivateKey: admin.privateKeyPem });
  assert.equal(anchor(auth2, rotateAt + 4_999).ok, true);
  const bad = anchor(auth2, rotateAt + 5_000);
  assert.equal(bad.ok, false);
  assert.match(bad.reasons[0], /KEY_COMPROMISED_AT_ISSUANCE/);
});

test('file-backed registry persists, refuses overwrite, detects tampering', () => {
  const dir = mkdtempSync(join(tmpdir(), 'praesidium-keyreg-'));
  const file = join(dir, 'keys.json');
  const admin = generateOperatorKeyPair();
  const issuer = generateOperatorKeyPair();
  const reg = FileOperatorKeyRegistry.create(file, { registryId: 'reg-3',
    adminId: 'admin-1', adminPrivateKey: admin.privateKeyPem,
    createdAtMs: T0 });
  assert.throws(() => FileOperatorKeyRegistry.create(file,
    { registryId: 'reg-3', adminId: 'admin-1',
      adminPrivateKey: admin.privateKeyPem }), /already exists/);
  const key = { kind: 'ed25519-hex', value: issuer.publicKeyHex };
  reg.register({ role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
    key, notBeforeMs: T0, recordedAtMs: T0,
    proofOfPossession: proveKeyPossession({ registryId: 'reg-3',
      role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
      key, validFromMs: T0 }, issuer.privateKeyPem) },
    { adminPrivateKey: admin.privateKeyPem });
  // Fresh instance over the same file sees the same verified history.
  const reopened = new FileOperatorKeyRegistry(file);
  const v = reopened.verify(
    { trustedAdminPublicKeyHex: admin.publicKeyHex });
  assert.equal(v.ok, true);
  assert.equal(v.eventCount, 1);
  const status = operatorKeyStatusAt(v, {
    role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
    keyValue: issuer.publicKeyHex, atMs: T0 + 1 });
  assert.equal(status.trusted, true);
  // On-disk tamper (extend trust backwards) breaks verification.
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  doc.events[0].notBeforeMs = 0;
  writeFileSync(file, JSON.stringify(doc));
  assert.equal(reopened.verify(
    { trustedAdminPublicKeyHex: admin.publicKeyHex }).ok, false);
});

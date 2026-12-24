// Proof Network 2.0: self-contained public verification package,
// offline verify (no network/DB), honest digest-vs-signature labelling,
// Soroban testnet anchor reference with derived relation, real Ed25519
// signature verification (external signer; Aegis holds no keys).
import test from 'node:test'; import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  buildProofBatch, getProof, verifyProof,
  exportPublicVerificationPackage, verifyPublicVerificationPackage,
  verifyPublicVerificationPackageAsync, publicVerificationSigningMessage,
  AEGIS_SOROBAN_TESTNET_ANCHOR, PUBLIC_VERIFICATION_PACKAGE_FORMAT,
} from '../src/proof-network.mjs';

const receipts = [
  { paymentId: 'pay-1', status: 'VERIFIED', amount: '5.0000000',
    transactionHash: 'a'.repeat(64), ledger: 6418737 },
  { paymentId: 'pay-2', status: 'VERIFIED', amount: '7.5000000',
    transactionHash: 'b'.repeat(64), ledger: 6418738 },
  { paymentId: 'pay-3', status: 'FAILED', amount: '1.0000000',
    transactionHash: null, ledger: null },
];
const batch = () => buildProofBatch(
  receipts.map(r => ({ subjectId: r.paymentId, payload: r })),
  { batchId: 'public-1', network: 'testnet', createdAtMs: 1766534400000,
    retainPayloads: true });
const pkg = (over = {}) => exportPublicVerificationPackage(batch(),
  { receipts, exportedAtMs: 1766534401000, ...over });

test('proof2 package: self-contained offline verify, anchor is reference-only', () => {
  const out = pkg();
  assert.equal(out.ok, true, JSON.stringify(out));
  const doc = JSON.parse(out.json);
  assert.equal(doc.format, PUBLIC_VERIFICATION_PACKAGE_FORMAT);
  assert.equal(doc.receipts.length, 3);
  assert.equal(doc.proofs.length, 3);
  assert.equal(doc.digestSeal.kind, 'digest-seal-not-a-signature');
  assert.equal(doc.anchor.contractId,
    'CCXOM627Y7ZQSOPPMMUPNAVW5TVWOFBTSSUKFAM2R3U37BSEKHLV7XHI');
  assert.equal(doc.anchor.network, 'testnet');
  // This bundle was NOT anchored on-chain; the package must say so.
  assert.equal(doc.anchor.relation, 'reference-only-not-this-bundle');
  assert.equal(out.anchorRelation, 'reference-only-not-this-bundle');
  assert.equal(out.signatureStatus, 'NONE');

  const verdict = verifyPublicVerificationPackage(out.json,
    { expectedBatchRoot: out.batchRoot, expectedBundleDigest: out.bundleDigest,
      expectedNetwork: 'testnet' });
  assert.equal(verdict.ok, true, JSON.stringify(verdict));
  assert.equal(verdict.anchored, true);
  assert.equal(verdict.receiptCount, 3);
  assert.match(verdict.note, /not a signature/);

  // Without an expected root/digest: consistent only, stated plainly.
  const unanchored = verifyPublicVerificationPackage(out.json);
  assert.equal(unanchored.ok, true);
  assert.equal(unanchored.anchored, false);
  assert.match(unanchored.note, /not established/);

  // Deterministic export.
  assert.equal(pkg().json, out.json);
  assert.equal(pkg().bundleDigest, out.bundleDigest);
});

test('proof2 tamper: receipt, proof, batch, digest, anchor claim all fail closed', () => {
  const out = pkg();
  const tamper = mutate => {
    const doc = JSON.parse(out.json); mutate(doc);
    return verifyPublicVerificationPackage(JSON.stringify(doc),
      { expectedBatchRoot: out.batchRoot });
  };
  assert.equal(tamper(d => { d.receipts[0].receipt.amount = '500.0000000'; }).ok, false);
  assert.equal(tamper(d => { d.proofs[0].steps[0].hash = '0'.repeat(64); }).ok, false);
  assert.equal(tamper(d => { d.batch.leaves[0].payloadDigest = '0'.repeat(64); }).ok, false);
  assert.equal(tamper(d => { d.batchRoot = '0'.repeat(64); }).ok, false);
  assert.equal(tamper(d => { d.title = 'forged title'; }).ok, false); // digest seal
  assert.equal(tamper(d => { d.digestSeal.kind = 'signature'; }).ok, false);
  // Upgrading the anchor relation is a false claim: INVALID.
  const upgraded = tamper(d => { d.anchor.relation = 'known-anchored-hash-matches'; });
  assert.equal(upgraded.ok, false);
  assert.match(upgraded.errors.join(' '), /anchor\.relation/);
  // Wrong expected root/network.
  assert.equal(verifyPublicVerificationPackage(out.json,
    { expectedBatchRoot: '0'.repeat(64) }).ok, false);
  assert.equal(verifyPublicVerificationPackage(out.json,
    { expectedNetwork: 'public' }).ok, false);
  assert.equal(verifyPublicVerificationPackage('not json').status, 'UNKNOWN');
  assert.equal(verifyPublicVerificationPackage('{}').status, 'UNKNOWN');
});

test('proof2 export refuses receipts outside the batch and duplicate receipts', () => {
  const foreign = exportPublicVerificationPackage(batch(), {
    receipts: [{ paymentId: 'pay-foreign', status: 'VERIFIED', amount: '9' }] });
  assert.equal(foreign.ok, false);
  assert.equal(foreign.status, 'CONFLICT');
  const dup = exportPublicVerificationPackage(batch(),
    { receipts: [receipts[0], receipts[0]] });
  assert.equal(dup.ok, false);
  // Retained payloads are used when receipts are not supplied.
  const retained = exportPublicVerificationPackage(batch(), {});
  assert.equal(retained.ok, true);
  assert.equal(JSON.parse(retained.json).receipts.length, 3);
  // No anchor / custom anchor.
  const noAnchor = pkg({ anchor: null });
  assert.equal(JSON.parse(noAnchor.json).anchor, null);
  assert.equal(verifyPublicVerificationPackage(noAnchor.json).ok, true);
  const badAnchor = pkg({ anchor: { network: 'testnet', contractId: 'nope' } });
  assert.equal(badAnchor.ok, false);
  assert.equal(AEGIS_SOROBAN_TESTNET_ANCHOR.anchorLedger, 6425129);
  assert.match(AEGIS_SOROBAN_TESTNET_ANCHOR.limits, /testnet only/);
});

test('proof2 signatures: real Ed25519 verified async; sync fails closed; forgery INVALID', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const jwk = publicKey.export({ format: 'jwk' });
  const publicKeyHex = Buffer.from(jwk.x, 'base64url').toString('hex');
  // Sign the final package digest (signatures are excluded from the
  // digest body, so adding them does not change what was signed).
  const unsigned = pkg();
  const signatureHex = sign(null,
    Buffer.from(publicVerificationSigningMessage(unsigned.bundleDigest)),
    privateKey).toString('hex');
  const signed = pkg({ signatures: [{ signer: 'external-operator',
    algorithm: 'Ed25519', publicKeyHex, signatureHex,
    signedDigest: unsigned.bundleDigest }] });
  assert.equal(signed.ok, true, JSON.stringify(signed));
  assert.equal(signed.bundleDigest, unsigned.bundleDigest);
  assert.equal(signed.signatureStatus, 'PRESENT_UNVERIFIED');

  // Sync verifier never assumes a signature is valid.
  const sync = verifyPublicVerificationPackage(signed.json);
  assert.equal(sync.ok, false);
  assert.equal(sync.status, 'UNKNOWN');
  assert.equal(sync.signatureStatus, 'PRESENT_UNVERIFIED');

  const verdict = await verifyPublicVerificationPackageAsync(signed.json,
    { expectedBatchRoot: signed.batchRoot, requireSignatures: true });
  assert.equal(verdict.ok, true, JSON.stringify(verdict));
  assert.equal(verdict.signatureStatus, 'VERIFIED');
  assert.equal(verdict.signatureResults[0].valid, true);

  // Forged signature bytes: INVALID, not UNKNOWN.
  const forgedDoc = JSON.parse(signed.json);
  forgedDoc.signatures[0].signatureHex = '0'.repeat(128);
  const forged = await verifyPublicVerificationPackageAsync(
    JSON.stringify(forgedDoc));
  assert.equal(forged.ok, false);
  assert.equal(forged.status, 'INVALID');
  assert.equal(forged.signatureStatus, 'INVALID');

  // A signature over a different digest is refused at export.
  const wrongDigest = pkg({ signatures: [{ signer: 'x', algorithm: 'Ed25519',
    publicKeyHex, signatureHex, signedDigest: '0'.repeat(64) }] });
  assert.equal(wrongDigest.ok, false);
  // Unknown algorithm claims are refused, never carried unverifiable.
  const badAlg = pkg({ signatures: [{ signer: 'x', algorithm: 'RSA',
    publicKeyHex, signatureHex, signedDigest: unsigned.bundleDigest }] });
  assert.equal(badAlg.ok, false);
  // requireSignatures with none present fails (digest seal != signature).
  const required = await verifyPublicVerificationPackageAsync(unsigned.json,
    { requireSignatures: true });
  assert.equal(required.ok, false);
});

test('proof2 v1 API unchanged: batch/proof/verify still behave as before', () => {
  const b = batch();
  assert.equal(b.ok, true);
  const proof = getProof(b, 1);
  assert.equal(verifyProof(proof, { expectedBatchRoot: b.batchRoot,
    payload: receipts[1] }).ok, true);
  assert.equal(verifyProof(proof, { payload: receipts[0] }).ok, false);
});

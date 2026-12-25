// Fase 7 verifier: all five statuses, duplicate/missing/tamper/
// replay/network/head/binding, JSONL, sample downloads.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyEvidence, buildEvidenceBundle } from '../src/verifier.mjs';
import { sealReceipt } from '../src/evidence-receipt.mjs';
import { appendEntry, exportChain } from '../src/chain.mjs';

const NOW = 1766534400000;
const receipt = (over = {}) => sealReceipt({
  paymentId: 'pay-1', sender: 'G' + 'A'.repeat(55),
  destination: 'G' + 'B'.repeat(55), asset: 'XLM', amount: '5.0000000',
  memo: 'm', idempotencyKey: 'k1', preflightVerdict: 'GO',
  finalGateResult: 'READY FOR HUMAN SIGNING', status: 'VERIFIED',
  transactionHash: 'a'.repeat(64), operationIndex: 0, ledger: 6418737,
  ledgerVerificationResult: 'proven', recoveryActions: [],
  reconciliationResult: 'matched', issuedAtMs: NOW,
  evidenceFetchedAtMs: NOW - 1000, evidenceFreshnessMs: 600000, ...over });
const bundle = (rs = [receipt()]) =>
  buildEvidenceBundle(rs, { network: 'testnet', exportedAtMs: NOW });

test('verifier VERIFIED: head, binding, ledger refs, disclaimer', () => {
  const b = bundle();
  const r = verifyEvidence(b, { nowMs: NOW + 1000, expectedNetwork: 'testnet',
    expectedHead: b.headDigest, expectedCount: 1 });
  assert.equal(r.status, 'VERIFIED');
  assert.equal(r.headHash, b.headDigest);
  assert.equal(r.network, 'testnet');
  assert.equal(r.binding[0].paymentId, 'pay-1');
  assert.equal(r.ledgerEvidence[0].ledger, 6418737);
  assert.match(r.ledgerEvidence[0].horizon, /horizon-testnet/);
  assert.match(r.disclaimer, /NOT proof of payment/);
  assert.ok(Object.values(r.checks).every(Boolean));
});
test('verifier INVALID: tamper, network mismatch, wrong anchored head', () => {
  const b = bundle();
  const tampered = structuredClone(b);
  tampered.receipts[0].receipt.amount = '999';
  assert.equal(verifyEvidence(tampered, { nowMs: NOW }).status, 'INVALID');
  assert.equal(verifyEvidence(b, { nowMs: NOW, expectedNetwork: 'public' }).status, 'INVALID');
  assert.equal(verifyEvidence(b, { nowMs: NOW, expectedHead: 'f'.repeat(64) }).status, 'INVALID');
  const missing = structuredClone(bundle([receipt(),
    receipt({ paymentId: 'pay-2', idempotencyKey: 'k2',
      transactionHash: 'b'.repeat(64) })]));
  missing.receipts.splice(0, 1);
  assert.equal(verifyEvidence(missing, { nowMs: NOW }).status, 'INVALID');
});
test('verifier INVALID: duplicate/replay receipt and duplicate operation', () => {
  const dup = bundle([receipt(), receipt()]);
  const r = verifyEvidence(dup, { nowMs: NOW });
  assert.equal(r.status, 'INVALID');
  assert.equal(r.checks.noDuplicateOrReplay, false);
  const dupOp = bundle([receipt(),
    receipt({ paymentId: 'pay-2', idempotencyKey: 'k2' })]);
  assert.equal(verifyEvidence(dupOp, { nowMs: NOW }).status, 'INVALID');
});
test('verifier INCOMPLETE: truncated vs expected, missing fields', () => {
  assert.equal(verifyEvidence(bundle(), { nowMs: NOW, expectedCount: 3 }).status,
    'INCOMPLETE');
  assert.equal(verifyEvidence({ paymentId: 'x' }, { nowMs: NOW }).status, 'INCOMPLETE');
  assert.equal(verifyEvidence({ format: 'stellar-aegis/evidence-bundle/v1' },
    { nowMs: NOW }).status, 'INCOMPLETE');
});
test('verifier EXPIRED: stale receipt evidence and old export', () => {
  assert.equal(verifyEvidence(bundle(), { nowMs: NOW + 601000 }).status, 'EXPIRED');
  assert.equal(verifyEvidence(bundle(),
    { nowMs: NOW + 1000, maxAgeMs: 500 }).status, 'EXPIRED');
  let chain = appendEntry([], { type: 'audit', payload: { n: 1 },
    atMs: NOW, expiresAtMs: NOW + 1000 });
  assert.equal(verifyEvidence(JSON.parse(exportChain(chain)),
    { nowMs: NOW + 2000 }).status, 'EXPIRED');
});
test('verifier UNVERIFIED: garbage and unknown format', () => {
  assert.equal(verifyEvidence('not json', { nowMs: NOW }).status, 'UNVERIFIED');
  assert.equal(verifyEvidence({ hello: 1 }, { nowMs: NOW }).status, 'UNVERIFIED');
  assert.equal(verifyEvidence(null, { nowMs: NOW }).status, 'UNVERIFIED');
});
test('verifier JSONL bundle and chain export', () => {
  const b = bundle();
  const header = { format: 'stellar-aegis/evidence-jsonl/v1',
    network: b.network, exportedAtMs: b.exportedAtMs,
    receiptCount: b.receiptCount, headDigest: b.headDigest };
  const jsonl = [header, ...b.receipts].map(o => JSON.stringify(o)).join('\n');
  assert.equal(verifyEvidence(jsonl, { nowMs: NOW + 1000 }).status, 'UNANCHORED');
  assert.equal(verifyEvidence(jsonl, { nowMs: NOW + 1000, expectedHead: b.headDigest }).status, 'VERIFIED');
  let chain = appendEntry([], { type: 'audit', payload: { n: 1 }, atMs: NOW });
  chain = appendEntry(chain, { type: 'audit', payload: { n: 2 }, atMs: NOW + 1 });
  const r = verifyEvidence(exportChain(chain), { nowMs: NOW + 2 });
  assert.equal(r.status, 'UNANCHORED'); assert.equal(r.count, 2); assert.equal(r.ok, false);
  const tampered = JSON.parse(exportChain(chain));
  tampered.chain[0].payload.n = 99;
  assert.equal(verifyEvidence(tampered, { nowMs: NOW + 2 }).status, 'INVALID');
});
test('verifier sample downloads verify (receipt + bundle)', () => {
  const sample = JSON.parse(readFileSync(
    new URL('../docs/sample-receipt.json', import.meta.url), 'utf8'));
  assert.match(sample.note, /NOT proof of payment/);
  assert.ok(sample.reservationId);
  const issued = sample.receipt.issuedAtMs;
  assert.equal(verifyEvidence(sample, { nowMs: issued + 1000,
    network: 'testnet' }).status, 'UNANCHORED');
  const b = JSON.parse(readFileSync(
    new URL('../docs/sample-evidence-bundle.json', import.meta.url), 'utf8'));
  const r = verifyEvidence(b, { nowMs: issued + 1000,
    expectedNetwork: 'testnet', expectedHead: b.headDigest });
  assert.equal(r.status, 'VERIFIED');
  assert.equal(r.binding[0].paymentId, sample.reservationId);
});
test('verifier testnet evidence doc: legacy unbound settlements warned', () => {
  const doc = JSON.parse(readFileSync(
    new URL('../docs/TESTNET-EVIDENCE.json', import.meta.url), 'utf8'));
  const r = verifyEvidence(doc, { network: 'testnet' });
  assert.equal(r.status, 'UNANCHORED');
  assert.ok(r.warnings.some(w => /without reservationId/.test(w)));
  assert.ok(r.ledgerEvidence.length >= 4);
});
test('verifier parity hardening: empty/future/backwards/missing-head bundles never VERIFIED', () => {
  // Blind validation 2026-12-25: JS verifier was weaker than the Rust
  // kernel (rust/src/evidence.rs verify_entries) on all of these.
  assert.equal(verifyEvidence(buildEvidenceBundle([], { network: 'testnet', exportedAtMs: NOW }),
    { nowMs: NOW }).status, 'INCOMPLETE');
  const backwards = bundle([receipt(), receipt({ paymentId: 'pay-2', idempotencyKey: 'k2',
    transactionHash: 'b'.repeat(64), issuedAtMs: NOW - 1000, evidenceFetchedAtMs: NOW - 2000 })]);
  assert.equal(verifyEvidence(backwards, { nowMs: NOW }).status, 'INVALID');
  const afterExport = buildEvidenceBundle([receipt()], { network: 'testnet', exportedAtMs: NOW - 10000 });
  assert.equal(verifyEvidence(afterExport, { nowMs: NOW }).status, 'INVALID');
  const future = buildEvidenceBundle(
    [receipt({ issuedAtMs: NOW + 365 * 86400000, evidenceFetchedAtMs: NOW + 365 * 86400000 })],
    { network: 'testnet', exportedAtMs: NOW + 365 * 86400000 });
  assert.equal(verifyEvidence(future, { nowMs: NOW }).status, 'INVALID');
  assert.equal(verifyEvidence(bundle(), { nowMs: NOW, expectedCount: 0 }).status, 'INVALID');
  for (const mutate of [
    b => { delete b.receiptCount; }, b => { delete b.headDigest; },
    b => { delete b.exportedAtMs; }, b => { b.exportedAtMs = -5; },
  ]) { const b = bundle(); mutate(b);
    assert.equal(verifyEvidence(b, { nowMs: NOW }).status, 'INVALID'); }
  const badHash = bundle([receipt({ transactionHash: 'not-a-hash' })]);
  assert.equal(verifyEvidence(badHash, { nowMs: NOW }).status, 'INVALID');
});

test('verifier: headDigest mismatch alone is INVALID (mutation survivor regression)', () => {
  // Mutation run 26 Dec 2026: removing the headDigest check in
  // src/verifier.mjs survived because the only mismatch test used a
  // sample bundle that failed for other reasons too. This bundle is
  // otherwise valid, so the head check is the sole failure cause.
  const b = bundle();
  assert.notEqual(verifyEvidence(b, { nowMs: NOW }).status, 'INVALID');
  const tampered = { ...b, headDigest: 'e'.repeat(64) };
  const r = verifyEvidence(tampered, { nowMs: NOW });
  assert.equal(r.status, 'INVALID');
  assert.ok(r.errors.some(e => /headDigest mismatch/.test(e)),
    `expected headDigest mismatch error, got ${JSON.stringify(r.errors)}`);
});

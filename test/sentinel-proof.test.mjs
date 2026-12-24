// Feature A (Sentinel) + Feature C (Proof Network Merkle):
// deterministic HOLD/UNKNOWN detection with explainable evidence, and
// Merkle batch root/proof/verify with replay-resistant proof ids and
// offline export/import. No network, no wall clock: fixed timestamps.
import test from 'node:test'; import assert from 'node:assert/strict';
import {
  evaluateSentinel, explainSentinel, sentinelEvidenceRecord, Sentinel,
  amountToStroops, SENTINEL_RULES,
} from '../src/sentinel.mjs';
import {
  buildProofBatch, getProof, verifyProof, exportProofBatch, exportProof,
  importAndVerifyProofBatch, importAndVerifyProof, payloadDigest,
  ProofNetworkRegistry,
} from '../src/proof-network.mjs';

const NOW = 1766534400000;
// Valid StrKey account addresses (SDK-generated fixtures).
const A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC6PV';
const B = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEGWF';
const C = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGO6V';
const D = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJXFF';
const E = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAL7NV';
const ISSUER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANHUF';

const ev = (over = {}) => ({
  id: 'pay-1', sender: A, destination: B, asset: 'XLM', amount: '5.0000000',
  memo: 'invoice-1', idempotencyKey: 'k1', status: 'PROPOSED',
  network: 'testnet', atMs: NOW, ...over,
});
const codes = r => r.findings.map(f => f.code);

// ---------- Sentinel: clean + determinism ----------

test('sentinel ALLOW: clean distinct payments, deterministic verdict + digest', () => {
  const events = [
    ev(),
    ev({ id: 'pay-2', destination: C, amount: '7.5', memo: 'invoice-2',
      idempotencyKey: 'k2', atMs: NOW + 1000 }),
    ev({ id: 'pay-3', sender: D, destination: E, amount: '1', memo: '',
      idempotencyKey: 'k3', atMs: NOW + 2000 }),
  ];
  const r1 = evaluateSentinel(events, { nowMs: NOW + 3000 });
  const r2 = evaluateSentinel(structuredClone(events), { nowMs: NOW + 3000 });
  assert.equal(r1.decision, 'ALLOW');
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.findings, []);
  assert.deepEqual(r1, r2); // byte-identical: no wall clock, no randomness
  assert.match(r1.evidence.verdictDigest, /^[0-9a-f]{64}$/);
  assert.match(explainSentinel(r1), /ALLOW/);
});

test('sentinel lifecycle: PROPOSED -> EXECUTED -> VERIFIED same id is not a conflict', () => {
  const r = evaluateSentinel([
    ev({ atMs: NOW }),
    ev({ status: 'EXECUTED', transactionHash: 'a'.repeat(64), operationIndex: 0,
      atMs: NOW + 1000 }),
    ev({ status: 'VERIFIED', transactionHash: 'a'.repeat(64), operationIndex: 0,
      ledger: 6418737, atMs: NOW + 2000 }),
  ], { nowMs: NOW + 3000 });
  assert.equal(r.decision, 'ALLOW', explainSentinel(r));
});

test('sentinel amount parsing: stroops exact, malformed rejected', () => {
  assert.equal(amountToStroops('5.0000000'), 50000000n);
  assert.equal(amountToStroops('0.0000001'), 1n);
  assert.equal(amountToStroops('0'), null);
  assert.equal(amountToStroops('-1'), null);
  assert.equal(amountToStroops('1.00000001'), null); // 8 dp
  assert.equal(amountToStroops('1e3'), null);
  assert.equal(amountToStroops(''), null);
});

// ---------- Sentinel: duplicate / conflict / replay ----------

test('sentinel HOLD: exact replay, payment-id conflict, status regression', () => {
  const replay = evaluateSentinel([ev(), ev({ atMs: NOW + 60000 })], { nowMs: NOW + 61000 });
  assert.equal(replay.decision, 'HOLD');
  assert.ok(codes(replay).includes('DUPLICATE_EXACT'));
  const f = replay.findings.find(x => x.code === 'DUPLICATE_EXACT');
  assert.deepEqual(f.eventIndexes, [0, 1]);
  assert.equal(f.evidence.eventId, 'pay-1');

  const conflict = evaluateSentinel(
    [ev(), ev({ amount: '50', atMs: NOW + 1000 })], { nowMs: NOW + 2000 });
  assert.equal(conflict.decision, 'HOLD');
  assert.ok(codes(conflict).includes('CONFLICT_PAYMENT_ID'));

  const regress = evaluateSentinel([
    ev({ status: 'VERIFIED', transactionHash: 'a'.repeat(64), operationIndex: 0, ledger: 10 }),
    ev({ status: 'PROPOSED', atMs: NOW + 1000 }),
  ], { nowMs: NOW + 2000 });
  assert.equal(regress.decision, 'HOLD');
  assert.ok(codes(regress).includes('CONFLICT_PAYMENT_ID'));
});

test('sentinel HOLD: idempotency reuse (duplicate vs conflict economics)', () => {
  const dup = evaluateSentinel(
    [ev(), ev({ id: 'pay-2', atMs: NOW + 3600000 })], { nowMs: NOW + 3601000 });
  assert.equal(dup.decision, 'HOLD');
  assert.ok(codes(dup).includes('DUPLICATE_IDEMPOTENCY'));
  const conflict = evaluateSentinel(
    [ev(), ev({ id: 'pay-2', amount: '9', atMs: NOW + 3600000 })],
    { nowMs: NOW + 3601000 });
  assert.ok(codes(conflict).includes('CONFLICT_IDEMPOTENCY'));
});

test('sentinel HOLD: one ledger operation proving two payments; unbound hash UNKNOWN', () => {
  const settled = over => ev({ status: 'VERIFIED', transactionHash: 'b'.repeat(64),
    operationIndex: 2, ledger: 99, ...over });
  const dup = evaluateSentinel(
    [settled(), settled({ id: 'pay-2', idempotencyKey: 'k2', amount: '6',
      memo: 'x', atMs: NOW + 1000 })], { nowMs: NOW + 2000 });
  assert.equal(dup.decision, 'HOLD');
  assert.ok(codes(dup).includes('DUPLICATE_SETTLEMENT'));

  const unbound = evaluateSentinel([
    ev({ status: 'EXECUTED', transactionHash: 'c'.repeat(64) }),
    ev({ id: 'pay-2', idempotencyKey: 'k2', amount: '6', memo: 'x',
      status: 'EXECUTED', transactionHash: 'c'.repeat(64), atMs: NOW + 1000 }),
  ], { nowMs: NOW + 2000 });
  assert.equal(unbound.decision, 'UNKNOWN');
  assert.ok(codes(unbound).includes('UNBOUND_TRANSACTION_HASH'));
});

test('sentinel HOLD: evidence digest / sequence / nonce replay across payments', () => {
  const base = [
    ev({ evidenceDigest: 'd'.repeat(64), sequence: '100', nonce: 'n1' }),
    ev({ id: 'pay-2', idempotencyKey: 'k2', amount: '6', memo: 'x',
      evidenceDigest: 'd'.repeat(64), sequence: '100', nonce: 'n1',
      atMs: NOW + 3600000 }),
  ];
  const r = evaluateSentinel(base, { nowMs: NOW + 3601000 });
  assert.equal(r.decision, 'HOLD');
  for (const code of ['REPLAY_EVIDENCE_DIGEST', 'REPLAY_SEQUENCE', 'REPLAY_NONCE'])
    assert.ok(codes(r).includes(code), code);
});

test('sentinel HOLD: near duplicate inside window; policy can disable / widen', () => {
  const events = [ev(), ev({ id: 'pay-2', idempotencyKey: 'k2', atMs: NOW + 60000 })];
  const r = evaluateSentinel(events, { nowMs: NOW + 61000 });
  assert.equal(r.decision, 'HOLD');
  const f = r.findings.find(x => x.code === 'DUPLICATE_NEAR');
  assert.equal(f.evidence.deltaMs, 60000);
  assert.equal(f.evidence.amountStroops, '50000000');
  // Same pair an hour apart, or with the rule disabled: no near-duplicate.
  const later = evaluateSentinel(
    [ev(), ev({ id: 'pay-2', idempotencyKey: 'k2', atMs: NOW + 3600000 })],
    { nowMs: NOW + 3601000, maxEvidenceAgeMs: null });
  assert.equal(later.decision, 'ALLOW', explainSentinel(later));
  const disabled = evaluateSentinel(events,
    { nowMs: NOW + 61000, duplicateWindowMs: null });
  assert.equal(disabled.decision, 'ALLOW', explainSentinel(disabled));
});

// ---------- Sentinel: anomaly ----------

test('sentinel HOLD: amount outlier vs median, velocity count/amount, structuring', () => {
  const many = Array.from({ length: 9 }, (_, i) => ev({
    id: `pay-${i}`, destination: [B, C, D, E][i % 4], amount: '5',
    memo: `m${i}`, idempotencyKey: `k${i}`, atMs: NOW + i * 3600000 }));
  many.push(ev({ id: 'pay-big', destination: B, amount: '500', memo: 'big',
    idempotencyKey: 'kbig', atMs: NOW + 9 * 3600000 }));
  const outlier = evaluateSentinel(many, { nowMs: NOW + 9 * 3600000 + 1000 });
  assert.equal(outlier.decision, 'HOLD');
  const f = outlier.findings.find(x => x.code === 'AMOUNT_OUTLIER');
  assert.equal(f.evidence.medianStroops, '50000000');
  assert.equal(f.evidence.amountStroops, '5000000000');

  const burst = Array.from({ length: 6 }, (_, i) => ev({
    id: `b-${i}`, destination: [B, C, D, E][i % 4], amount: `${i + 1}`,
    memo: `b${i}`, idempotencyKey: `bk${i}`, atMs: NOW + i * 1000 }));
  const velocity = evaluateSentinel(burst,
    { nowMs: NOW + 10000, maxEventsPerSenderInWindow: 5 });
  assert.ok(codes(velocity).includes('VELOCITY_COUNT'));
  const velocityAmt = evaluateSentinel(burst,
    { nowMs: NOW + 10000, maxAmountStroopsPerSenderInWindow: '100000000' });
  assert.ok(codes(velocityAmt).includes('VELOCITY_AMOUNT'));

  const structured = [9.5, 9.6, 9.9].map((amt, i) => ev({
    id: `s-${i}`, destination: [B, C, D][i], amount: String(amt),
    memo: `s${i}`, idempotencyKey: `sk${i}`, atMs: NOW + i * 1000 }));
  const struct = evaluateSentinel(structured, { nowMs: NOW + 10000,
    structuringThresholdStroops: '100000000' }); // 10 XLM threshold
  assert.equal(struct.decision, 'HOLD');
  assert.ok(codes(struct).includes('STRUCTURING'));
});

test('sentinel HOLD: self-payment, blocklist, allowlist, look-alike issuer, secret seed redacted', () => {
  assert.ok(codes(evaluateSentinel([ev({ destination: A })], { nowMs: NOW }))
    .includes('SELF_PAYMENT'));
  assert.ok(codes(evaluateSentinel([ev()],
    { nowMs: NOW, blockedDestinations: [B] })).includes('BLOCKED_DESTINATION'));
  assert.ok(codes(evaluateSentinel([ev()],
    { nowMs: NOW, allowedDestinations: [C] })).includes('DESTINATION_NOT_ALLOWED'));
  const lookAlike = evaluateSentinel(
    [ev({ asset: `USDC:${D}` })],
    { nowMs: NOW, knownIssuers: { USDC: ISSUER } });
  assert.ok(codes(lookAlike).includes('ASSET_ISSUER_MISMATCH'));
  assert.equal(evaluateSentinel([ev({ asset: `USDC:${ISSUER}` })],
    { nowMs: NOW, knownIssuers: { USDC: ISSUER } }).decision, 'ALLOW');

  // A secret seed as destination: critical HOLD, never echoed in evidence.
  const secret = 'S' + 'A'.repeat(55);
  const r = evaluateSentinel([ev({ destination: secret })], { nowMs: NOW });
  assert.equal(r.decision, 'HOLD');
  assert.ok(!JSON.stringify(r).includes(secret));
  const invalid = evaluateSentinel([ev({ destination: 'not-an-address' })], { nowMs: NOW });
  assert.ok(codes(invalid).includes('INVALID_ADDRESS'));
});

test('sentinel HOLD: invalid amount/asset/tx-hash, network mix + expected mismatch', () => {
  assert.ok(codes(evaluateSentinel([ev({ amount: '1.00000001' })], { nowMs: NOW }))
    .includes('INVALID_AMOUNT'));
  assert.ok(codes(evaluateSentinel([ev({ asset: 'USDC' })], { nowMs: NOW }))
    .includes('INVALID_ASSET'));
  assert.ok(codes(evaluateSentinel(
    [ev({ status: 'EXECUTED', transactionHash: 'xyz', operationIndex: 0 })],
    { nowMs: NOW })).includes('INVALID_TX_HASH'));
  const mixed = evaluateSentinel(
    [ev(), ev({ id: 'pay-2', idempotencyKey: 'k2', amount: '6', memo: 'x',
      network: 'public', atMs: NOW + 1000 })], { nowMs: NOW + 2000 });
  assert.ok(codes(mixed).includes('CONFLICT_NETWORK'));
  const wrongNet = evaluateSentinel([ev()],
    { nowMs: NOW, expectedNetwork: 'public' });
  assert.equal(wrongNet.decision, 'HOLD');
  assert.ok(codes(wrongNet).includes('CONFLICT_NETWORK'));
});

// ---------- Sentinel: UNKNOWN (fail closed, never ALLOW) ----------

test('sentinel UNKNOWN: missing fields, stale/future evidence, incomplete VERIFIED', () => {
  const missing = evaluateSentinel([{ id: 'x' }], { nowMs: NOW });
  assert.equal(missing.decision, 'UNKNOWN');
  assert.ok(codes(missing).includes('MISSING_FIELD'));

  const stale = evaluateSentinel([ev()], { nowMs: NOW + 3600000 });
  assert.equal(stale.decision, 'UNKNOWN');
  assert.ok(codes(stale).includes('STALE_EVIDENCE'));
  // Historical analysis can explicitly disable freshness.
  assert.equal(evaluateSentinel([ev()],
    { nowMs: NOW + 3600000, maxEvidenceAgeMs: null }).decision, 'ALLOW');

  const future = evaluateSentinel([ev({ atMs: NOW + 3600000 })], { nowMs: NOW });
  assert.equal(future.decision, 'UNKNOWN');
  assert.ok(codes(future).includes('FUTURE_TIMESTAMP'));

  const incomplete = evaluateSentinel([ev({ status: 'VERIFIED' })], { nowMs: NOW });
  assert.equal(incomplete.decision, 'UNKNOWN');
  assert.ok(codes(incomplete).includes('INCOMPLETE_SETTLEMENT_EVIDENCE'));

  // No nowMs: time-vs-now checks are skipped, verdict is input+policy only.
  assert.equal(evaluateSentinel([ev()]).decision, 'ALLOW');
});

test('sentinel UNKNOWN: empty/non-array/oversized input and invalid policy', () => {
  assert.equal(evaluateSentinel([], { nowMs: NOW }).decision, 'UNKNOWN');
  assert.ok(codes(evaluateSentinel([], { nowMs: NOW })).includes('EMPTY_INPUT'));
  assert.equal(evaluateSentinel('nope', { nowMs: NOW }).decision, 'UNKNOWN');
  assert.equal(evaluateSentinel([null, 42], { nowMs: NOW }).decision, 'UNKNOWN');
  const big = evaluateSentinel([ev(), ev({ id: 'pay-2', idempotencyKey: 'k2',
    amount: '6', memo: 'x', atMs: NOW + 1000 })], { nowMs: NOW + 2000, maxEvents: 1 });
  assert.equal(big.decision, 'UNKNOWN');
  assert.ok(codes(big).includes('INPUT_TOO_LARGE'));
  assert.equal(big.evidence.truncated, true);
  const badPolicy = evaluateSentinel([ev()], { nowMs: NOW, maxEvents: 0 });
  assert.equal(badPolicy.decision, 'UNKNOWN');
  assert.ok(codes(badPolicy).includes('INVALID_POLICY'));
  // HOLD outranks UNKNOWN, but both are reported.
  const both = evaluateSentinel([ev(), ev(), { id: 'partial' }], { nowMs: NOW });
  assert.equal(both.decision, 'HOLD');
  assert.ok(both.evidence.countsByDecision.UNKNOWN >= 1);
});

test('sentinel explainable: every finding carries rule, indexes, evidence; catalogue complete', () => {
  const r = evaluateSentinel([ev(), ev()], { nowMs: NOW });
  const text = explainSentinel(r);
  assert.match(text, /DUPLICATE_EXACT/);
  assert.match(text, /evidence:/);
  assert.match(text, /do not sign\/pay/);
  const catalogue = new Set(SENTINEL_RULES.map(x => x.code));
  for (const f of r.findings) {
    assert.ok(catalogue.has(f.code));
    assert.ok(f.message.length > 10);
    assert.ok(f.evidence && typeof f.evidence === 'object');
  }
  const record = sentinelEvidenceRecord(r, { subjectId: 'batch-1' });
  assert.equal(record.decision, 'HOLD');
  assert.equal(record.verdictDigest, r.evidence.verdictDigest);
});

test('sentinel class: observe across time catches replay; snapshot/restore + tamper', () => {
  const s = new Sentinel();
  assert.equal(s.observe(ev(), { nowMs: NOW }).decision, 'ALLOW');
  const replay = s.observe(ev({ atMs: NOW + 3600000 }), { nowMs: NOW + 3600000 });
  assert.equal(replay.decision, 'HOLD');
  assert.ok(codes(replay).includes('DUPLICATE_EXACT'));
  assert.equal(replay.eventIndex, 1);
  // A fresh clean payment after a held one is judged on its own findings.
  const clean = s.observe(ev({ id: 'pay-9', destination: C, amount: '3',
    memo: 'ok', idempotencyKey: 'k9', atMs: NOW + 3700000 }),
    { nowMs: NOW + 3700000 });
  assert.equal(clean.decision, 'ALLOW', explainSentinel(clean));

  const restored = Sentinel.restore(s.snapshot());
  assert.equal(restored.ok, true);
  assert.equal(restored.sentinel.size, 3);
  const tampered = JSON.parse(s.snapshot());
  tampered.history[0].amount = '999';
  assert.equal(Sentinel.restore(JSON.stringify(tampered)).ok, false);
  assert.equal(Sentinel.restore('not json').ok, false);

  const tiny = new Sentinel({ maxEvents: 1 });
  tiny.observe(ev(), { nowMs: NOW });
  const full = tiny.observe(ev({ id: 'pay-2' }), { nowMs: NOW });
  assert.equal(full.decision, 'UNKNOWN');
  assert.ok(codes(full).includes('HISTORY_FULL'));
  assert.equal(full.recorded, false);
});

// ---------- Proof Network: build / proof / verify ----------

const items = n => Array.from({ length: n }, (_, i) => ({
  subjectId: `pay-${i}`,
  payload: { paymentId: `pay-${i}`, amount: `${i + 1}.0000000`, asset: 'XLM' },
}));
const batchOpts = { batchId: 'batch-2026-12-25', network: 'testnet', createdAtMs: NOW };

test('proof batch: roots deterministic; every leaf proof verifies (1, 2, 5, 16 leaves)', () => {
  for (const n of [1, 2, 5, 16]) {
    const batch = buildProofBatch(items(n), batchOpts);
    assert.equal(batch.ok, true, JSON.stringify(batch));
    assert.match(batch.batchRoot, /^[0-9a-f]{64}$/);
    assert.match(batch.merkleRoot, /^[0-9a-f]{64}$/);
    const again = buildProofBatch(items(n), batchOpts);
    assert.equal(again.batchRoot, batch.batchRoot);
    assert.deepEqual(again.leaves, batch.leaves);
    for (let i = 0; i < n; i++) {
      const proof = getProof(batch, i);
      assert.equal(proof.ok, true);
      assert.equal(proof.steps.length, Math.log2(batch.paddedLeafCount));
      const verdict = verifyProof(proof, { expectedBatchRoot: batch.batchRoot,
        expectedNetwork: 'testnet', payload: items(n)[i].payload });
      assert.equal(verdict.ok, true, JSON.stringify(verdict));
      assert.equal(verdict.anchored, true);
    }
    // Padding leaves are never provable.
    assert.equal(getProof(batch, n).ok, false);
  }
  // Different metadata (batch id / network / order) -> different root + ids.
  const a = buildProofBatch(items(3), batchOpts);
  const b = buildProofBatch(items(3), { ...batchOpts, batchId: 'other' });
  const c = buildProofBatch([...items(3)].reverse(), batchOpts);
  assert.notEqual(a.batchRoot, b.batchRoot);
  assert.notEqual(a.leaves[0].proofId, b.leaves[0].proofId);
  assert.notEqual(a.batchRoot, c.batchRoot);
});

test('proof verify: tamper/transplant/wrong-root/wrong-payload all INVALID', () => {
  const batch = buildProofBatch(items(5), batchOpts);
  const proof = getProof(batch, 2);
  const tamper = mutate => {
    const p = structuredClone(proof); mutate(p);
    return verifyProof(p, { expectedBatchRoot: batch.batchRoot });
  };
  assert.equal(tamper(p => { p.payloadDigest = 'f'.repeat(64); }).status, 'INVALID');
  assert.equal(tamper(p => { p.steps[0].hash = 'f'.repeat(64); }).status, 'INVALID');
  assert.equal(tamper(p => { p.index = 3; }).status, 'INVALID');
  assert.equal(tamper(p => { p.batchId = 'other-batch'; }).status, 'INVALID');
  assert.equal(tamper(p => { p.network = 'public'; }).status, 'INVALID');
  assert.equal(tamper(p => { p.leafCount = 6; p.paddedLeafCount = 8; }).status, 'INVALID');
  assert.equal(tamper(p => { p.steps[0].position =
    p.steps[0].position === 'left' ? 'right' : 'left'; }).status, 'INVALID');
  assert.equal(verifyProof(proof, { expectedBatchRoot: 'f'.repeat(64) }).status, 'INVALID');
  assert.equal(verifyProof(proof, { expectedNetwork: 'public' }).status, 'INVALID');
  assert.equal(verifyProof(proof, { payload: { paymentId: 'pay-2', amount: '999' } })
    .status, 'INVALID');
  // Malformed shape is UNKNOWN (unassessable), not INVALID.
  assert.equal(verifyProof({ hello: 1 }).status, 'UNKNOWN');
  assert.equal(verifyProof(null).status, 'UNKNOWN');
  // Self-consistent without an anchored root says so plainly.
  const unanchored = verifyProof(proof);
  assert.equal(unanchored.ok, true);
  assert.equal(unanchored.anchored, false);
  assert.match(unanchored.note, /self-consistent only/);
});

test('proof batch: duplicate payload/subject rejected; override bound into root', () => {
  const dup = buildProofBatch(
    [{ subjectId: 'a', payload: { x: 1 } }, { subjectId: 'b', payload: { x: 1 } }],
    batchOpts);
  assert.equal(dup.ok, false);
  assert.equal(dup.status, 'CONFLICT');
  const allowed = buildProofBatch(
    [{ subjectId: 'a', payload: { x: 1 } }, { subjectId: 'b', payload: { x: 1 } }],
    { ...batchOpts, allowDuplicatePayloads: true });
  assert.equal(allowed.ok, true);
  assert.notEqual(allowed.leaves[0].proofId, allowed.leaves[1].proofId);
  const subjectClash = buildProofBatch(
    [{ subjectId: 'a', payload: { x: 1 } }, { subjectId: 'a', payload: { x: 2 } }],
    batchOpts);
  assert.equal(subjectClash.ok, false);
  // Missing identity metadata fails closed; no default network.
  assert.equal(buildProofBatch(items(1), { batchId: 'b' }).status, 'UNKNOWN');
  assert.equal(buildProofBatch(items(1), { network: 'testnet' }).status, 'UNKNOWN');
  assert.equal(buildProofBatch([], batchOpts).status, 'UNKNOWN');
  // Precomputed digests and raw payloads are both accepted.
  const mixed = buildProofBatch(
    [{ subjectId: 'd', payloadDigest: payloadDigest({ x: 9 }) }, { raw: true }],
    batchOpts);
  assert.equal(mixed.ok, true, JSON.stringify(mixed));
});

test('proof payloads: canonical digest (key order free), non-JSON rejected', () => {
  assert.equal(payloadDigest({ a: 1, b: [2, 3] }), payloadDigest({ b: [2, 3], a: 1 }));
  assert.notEqual(payloadDigest({ a: 1 }), payloadDigest({ a: '1' }));
  for (const bad of [{ x: 1n }, { x: undefined }, { x: NaN }, { x: -0 },
      { x: () => 1 }, new Date(0)]) {
    assert.equal(payloadDigest(bad), null);
    assert.equal(buildProofBatch([{ payload: bad }], batchOpts).ok, false);
  }
  const circular = { a: 1 }; circular.self = circular;
  assert.equal(payloadDigest(circular), null);
});

// ---------- Proof Network: offline export / import ----------

test('proof export/import offline: batch round-trip, tamper/reorder/truncate caught', () => {
  const batch = buildProofBatch(items(5), { ...batchOpts, retainPayloads: true });
  const exported = exportProofBatch(batch, { includePayloads: true });
  assert.equal(exported.ok, true);
  const imported = importAndVerifyProofBatch(exported.json,
    { expectedBatchRoot: batch.batchRoot, expectedNetwork: 'testnet' });
  assert.equal(imported.ok, true, JSON.stringify(imported));
  assert.equal(imported.batch.batchRoot, batch.batchRoot);
  // Proofs extracted from the imported batch verify identically.
  assert.equal(verifyProof(getProof(imported.batch, 4),
    { expectedBatchRoot: batch.batchRoot }).ok, true);

  const mutate = fn => {
    const doc = JSON.parse(exported.json); fn(doc);
    return importAndVerifyProofBatch(JSON.stringify(doc));
  };
  assert.equal(mutate(d => { d.leaves[1].payload.amount = '999'; }).status, 'INVALID');
  assert.equal(mutate(d => { d.leaves.reverse(); }).status, 'INVALID');
  assert.equal(mutate(d => { d.leaves.pop(); }).status, 'INVALID');
  assert.equal(mutate(d => { d.leafCount = 99; }).status, 'INVALID');
  assert.equal(mutate(d => { d.batchId = 'forged'; }).status, 'INVALID');
  assert.equal(mutate(d => { d.merkleRoot = 'f'.repeat(64); }).status, 'INVALID');
  assert.equal(importAndVerifyProofBatch('not json').status, 'UNKNOWN');
  assert.equal(importAndVerifyProofBatch(exported.json,
    { expectedBatchRoot: 'f'.repeat(64) }).status, 'INVALID');
  // Payloads are not retained/exported unless explicitly requested.
  const lean = buildProofBatch(items(2), batchOpts);
  assert.equal(exportProofBatch(lean, { includePayloads: true }).ok, false);
  assert.ok(!exportProofBatch(lean).json.includes('paymentId'));
});

test('proof export/import offline: single proof bundle round-trip', () => {
  const batch = buildProofBatch(items(3), batchOpts);
  const exported = exportProof(getProof(batch, 1));
  assert.equal(exported.ok, true);
  const verdict = importAndVerifyProof(exported.json,
    { expectedBatchRoot: batch.batchRoot, payload: items(3)[1].payload });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.proof.proofId, batch.leaves[1].proofId);
  const doc = JSON.parse(exported.json); doc.index = 2;
  assert.equal(importAndVerifyProof(JSON.stringify(doc)).status, 'INVALID');
  assert.equal(importAndVerifyProof('nope').status, 'UNKNOWN');
});

// ---------- Proof Network: replay registry + chaining ----------

test('proof registry: batch replay/conflict, proof single-use, state export/import', () => {
  const registry = new ProofNetworkRegistry();
  const batch = buildProofBatch(items(4), batchOpts);
  assert.equal(registry.registerBatch(batch).ok, true);
  assert.equal(registry.registerBatch(batch).status, 'REPLAY');
  const fork = buildProofBatch(items(4).map((it, i) =>
    i === 0 ? { ...it, payload: { paymentId: 'pay-0', amount: '999' } } : it),
    batchOpts);
  assert.equal(registry.registerBatch(fork).status, 'CONFLICT');
  // Exported JSON registers identically in a fresh registry.
  const fresh = new ProofNetworkRegistry();
  assert.equal(fresh.registerBatch(exportProofBatch(batch).json).ok, true);

  const proof = getProof(batch, 0);
  assert.equal(registry.verifyAndRegisterProof(proof,
    { requireRegisteredBatch: true }).ok, true);
  assert.equal(registry.verifyAndRegisterProof(proof).status, 'REPLAY');
  assert.equal(registry.hasProof(proof.proofId), true);
  // Unregistered batch + requireRegisteredBatch -> UNKNOWN, id not burned.
  const other = buildProofBatch(items(2), { ...batchOpts, batchId: 'batch-2' });
  const otherProof = getProof(other, 0);
  assert.equal(registry.verifyAndRegisterProof(otherProof,
    { requireRegisteredBatch: true }).status, 'UNKNOWN');
  assert.equal(registry.hasProof(otherProof.proofId), false);
  // A proof from the forked batch conflicts with the registered root.
  assert.equal(registry.verifyAndRegisterProof(getProof(fork, 1)).status, 'CONFLICT');

  const restored = ProofNetworkRegistry.importState(registry.exportState());
  assert.equal(restored.ok, true);
  assert.equal(restored.registry.hasProof(proof.proofId), true);
  assert.equal(restored.registry.verifyAndRegisterProof(proof).status, 'REPLAY');
  assert.equal(restored.registry.registerBatch(batch).status, 'REPLAY');
  const tampered = JSON.parse(registry.exportState());
  tampered.proofIds = [];
  assert.equal(ProofNetworkRegistry.importState(JSON.stringify(tampered)).status,
    'INVALID');
});

test('proof chaining: previousBatchRoot bound into root; registry warns on gaps', () => {
  const first = buildProofBatch(items(2), batchOpts);
  const second = buildProofBatch(items(2),
    { ...batchOpts, batchId: 'batch-next', previousBatchRoot: first.batchRoot });
  const unchained = buildProofBatch(items(2), { ...batchOpts, batchId: 'batch-next' });
  assert.notEqual(second.batchRoot, unchained.batchRoot);
  assert.equal(verifyProof(getProof(second, 0),
    { expectedBatchRoot: second.batchRoot }).ok, true);
  // Rewriting history (dropping the chain link) breaks the root.
  const proof = getProof(second, 0);
  proof.previousBatchRoot = null;
  assert.equal(verifyProof(proof).status, 'INVALID');

  const registry = new ProofNetworkRegistry();
  const gap = registry.registerBatch(second); // first batch never registered
  assert.equal(gap.ok, true);
  assert.ok(gap.warnings.some(w => /gap or fork/.test(w)));
  const registry2 = new ProofNetworkRegistry();
  registry2.registerBatch(first);
  assert.deepEqual(registry2.registerBatch(second).warnings, []);
});

// ---------- Cross-feature: Sentinel verdicts anchored in Proof Network ----------

test('sentinel + proof network: verdict records batched, proven, replay-burned', () => {
  const clean = evaluateSentinel([ev()], { nowMs: NOW });
  const held = evaluateSentinel([ev(), ev()], { nowMs: NOW });
  const batch = buildProofBatch([
    { subjectId: 'sentinel-clean', payload: sentinelEvidenceRecord(clean) },
    { subjectId: 'sentinel-held', payload: sentinelEvidenceRecord(held) },
  ], { batchId: 'sentinel-verdicts', network: 'testnet', createdAtMs: NOW });
  assert.equal(batch.ok, true, JSON.stringify(batch));
  const registry = new ProofNetworkRegistry();
  registry.registerBatch(batch);
  const proof = getProof(batch, 1);
  const verdict = registry.verifyAndRegisterProof(proof, {
    expectedBatchRoot: batch.batchRoot,
    payload: sentinelEvidenceRecord(held),
    requireRegisteredBatch: true,
  });
  assert.equal(verdict.ok, true);
  assert.equal(held.decision, 'HOLD'); // the anchored verdict itself
  assert.equal(registry.verifyAndRegisterProof(proof).status, 'REPLAY');
});

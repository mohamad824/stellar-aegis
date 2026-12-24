// Independent verifier tests (Top-5 Elite V2, Tugas A) plus the
// mutation-killing regression tests for the critical gates the
// mutation harness (scripts/mutation-test.mjs) attacks. The verifier
// must agree with production on valid evidence and reject every
// forged variant on its own recomputation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyIndependentBundle, buildExampleBundles,
  independentCanonicalJson, independentSha256Hex,
  recomputeChainEntryHash, recomputeReceiptDigest,
  parseStroopsIndependent } from '../src/independent-verifier.mjs';
import { appendEntry, verifyChain } from '../src/chain.mjs';
import { sealReceipt, verifyReceipt } from '../src/evidence-receipt.mjs';
import { verifyEvidence } from '../src/verifier.mjs';
import { DuplicateGuard, payoutWellFormed, reservationExpired }
  from '../src/engines/guard.mjs';
import { validateLedgerEvidence }
  from '../src/engines/settlement-evidence.mjs';
import { classifySubmission, SubmissionTracker }
  from '../src/engines/submission-state.mjs';
import { RecoveryMachine } from '../src/recovery-machine.mjs';

const clone = v => JSON.parse(JSON.stringify(v));
const codes = r => r.findings.filter(f => f.kind !== 'warning').map(f => f.code);
const examples = buildExampleBundles();
const valid = () => clone(examples['valid-bundle']);

test('independent verifier imports no production engine', () => {
  const source = readFileSync(
    new URL('../src/independent-verifier.mjs', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/^import .* from '([^']+)';/gm)]
    .map(m => m[1]);
  assert.deepEqual(imports, ['node:crypto']);
});

test('own canonical JSON + SHA-256 match known vectors and production', () => {
  assert.equal(independentSha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(independentCanonicalJson({ b: 1, a: [true, null, 'x'] }),
    '{"a":[true,null,"x"],"b":1}');
  assert.equal(parseStroopsIndependent('5.0000001'), 50000001n);
  assert.equal(parseStroopsIndependent('0.00000001'), null); // 8 decimals
  // Agreement with production hashing on valid data (two
  // implementations, one specification).
  let chain = [];
  chain = appendEntry(chain, { type: 'a', payload: { n: 1 }, atMs: 1000 });
  chain = appendEntry(chain, { type: 'b', payload: { n: 2 }, atMs: 2000 });
  for (const e of chain) assert.equal(recomputeChainEntryHash(e), e.hash);
  const receipt = sealReceipt({ paymentId: 'p1', sender: 'GS', destination: 'GD',
    asset: 'XLM', amount: '1.0000000', memo: '', idempotencyKey: 'k1',
    preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
    status: 'PROPOSED', ledgerVerificationResult: 'unproven',
    recoveryActions: [], reconciliationResult: 'pending',
    issuedAtMs: 2000, evidenceFetchedAtMs: 1000, evidenceFreshnessMs: 600000 });
  assert.equal(recomputeReceiptDigest(receipt), receipt.integrityDigest);
});

test('generated examples: valid is VALID, each invalid names its defect', () => {
  const expected = {
    'valid-bundle': [],
    'invalid-forged-receipt': ['RECEIPT_DIGEST_MISMATCH'],
    'invalid-modified-chain-hash': ['HASH_MISMATCH'],
    'invalid-unknown-to-confirmed': ['UNKNOWN_TO_CONFIRMED_WITHOUT_PROOF'],
    'invalid-duplicate-reservation-expired-auth':
      ['DUPLICATE_RESERVATION', 'EXPIRED_AUTHORIZATION_USED'],
    'invalid-incomplete-recovery': ['INCOMPLETE_RECOVERY_CLAIMED_COMPLETE'],
  };
  for (const [name, want] of Object.entries(expected)) {
    const r = verifyIndependentBundle(clone(examples[name]));
    assert.deepEqual(codes(r), want, name);
    assert.equal(r.ok, want.length === 0, name);
  }
  const rollback = verifyIndependentBundle(
    clone(examples['invalid-rollback-head']));
  assert.equal(rollback.status, 'INVALID');
  assert.ok(codes(rollback).includes('ROLLBACK_HEAD_REGRESSION'));
  assert.ok(codes(rollback).includes('ROLLBACK_OR_FORK'));
  assert.equal(rollback.checks.rollback, false);
});

test('examples on disk are exactly the generated bundles; CLI exit codes', () => {
  const dir = new URL('../docs/examples/', import.meta.url);
  const files = readdirSync(dir).filter(f => f.endsWith('.json')).sort();
  assert.deepEqual(files, Object.keys(examples).map(n => `${n}.json`).sort());
  for (const [name, bundle] of Object.entries(examples)) {
    const onDisk = JSON.parse(readFileSync(new URL(`${name}.json`, dir), 'utf8'));
    assert.deepEqual(onDisk, clone(bundle), name);
  }
  // CLI exit codes on one valid + one invalid bundle (the rest are
  // verified in-process above; spawning node per file is slow).
  for (const name of ['valid-bundle', 'invalid-rollback-head']) {
    const run = spawnSync(process.execPath,
      ['bin/aegis-independent-verify.mjs', `docs/examples/${name}.json`],
      { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
    const out = JSON.parse(run.stdout); // machine-readable JSON
    assert.equal(run.status, name === 'valid-bundle' ? 0 : 1, name);
    assert.equal(out.ok, name === 'valid-bundle', name);
    assert.equal(typeof out.checks.hashChain, 'boolean');
  }
  // --write-examples regenerates identical files.
  const tmp = mkdtempSync(join(tmpdir(), 'aegis-examples-'));
  execFileSync(process.execPath,
    ['bin/aegis-independent-verify.mjs', '--write-examples', tmp],
    { cwd: new URL('..', import.meta.url) });
  assert.deepEqual(JSON.parse(readFileSync(join(tmp, 'valid-bundle.json'), 'utf8')),
    clone(examples['valid-bundle']));
  const usage = spawnSync(process.execPath,
    ['bin/aegis-independent-verify.mjs'],
    { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  assert.equal(usage.status, 2);
});

test('production sample bundle verifies independently; tamper rejected', () => {
  const sample = readFileSync(
    new URL('../docs/sample-evidence-bundle.json', import.meta.url), 'utf8');
  const r = verifyIndependentBundle(sample);
  assert.equal(r.status, 'VALID');
  assert.equal(r.head, JSON.parse(sample).headDigest);
  const tampered = JSON.parse(sample);
  tampered.receipts[0].receipt.amount = '500.0000000';
  const bad = verifyIndependentBundle(tampered);
  assert.equal(bad.status, 'INVALID');
  assert.ok(codes(bad).includes('RECEIPT_DIGEST_MISMATCH'));
  const truncated = JSON.parse(sample);
  truncated.receipts = [];
  assert.equal(verifyIndependentBundle(truncated).ok, false);
});

test('settlement binding: one-stroop, memo, reuse and digest attacks', () => {
  const oneStroop = valid();
  oneStroop.settlements[0].operations[0].amount = '5.0000001';
  assert.ok(codes(verifyIndependentBundle(oneStroop))
    .includes('SETTLEMENT_OPERATION_MISMATCH'));
  const memo = valid();
  memo.settlements[0].memo = 'other-memo';
  assert.ok(codes(verifyIndependentBundle(memo))
    .includes('SETTLEMENT_MEMO_MISMATCH'));
  const digest = valid();
  digest.settlements[0].ledger += 1;
  assert.ok(codes(verifyIndependentBundle(digest))
    .includes('SETTLEMENT_DIGEST_MISMATCH'));
  const reuse = valid();
  reuse.reservations.push({ ...clone(reuse.reservations[0]),
    reservationId: 'res-other', idempotencyKey: 'other-key' });
  reuse.settlements.push({ ...clone(reuse.settlements[0]),
    reservationId: 'res-other' });
  assert.ok(codes(verifyIndependentBundle(reuse))
    .includes('OPERATION_PROVES_TWO_PAYMENTS'));
  const stale = valid();
  stale.settlements[0].fetchedAtMs -= 3_600_000;
  assert.ok(codes(verifyIndependentBundle(stale))
    .includes('SETTLEMENT_EVIDENCE_STALE'));
  const partial = valid();
  partial.settlements[0].operationsComplete = false;
  assert.equal(verifyIndependentBundle(partial).ok, false);
});

test('replay, illegal transitions and evidence gates', () => {
  const replayReceipt = valid();
  replayReceipt.receipts.push(clone(replayReceipt.receipts[0]));
  assert.ok(codes(verifyIndependentBundle(replayReceipt))
    .includes('REPLAYED_RECEIPT'));
  const illegal = valid();
  illegal.transitions = [
    { id: 'x', from: 'NOT_SUBMITTED', to: 'SUBMITTED', atMs: 1 },
    { id: 'x', from: 'SUBMITTED', to: 'UNKNOWN', atMs: 2 },
    { id: 'x', from: 'UNKNOWN', to: 'REISSUE_PROPOSED', atMs: 3 }];
  assert.ok(codes(verifyIndependentBundle(illegal))
    .includes('ILLEGAL_TRANSITION'));
  const failedNoProof = valid();
  failedNoProof.transitions = [
    { id: 'y', from: 'NOT_SUBMITTED', to: 'SUBMITTED', atMs: 1 },
    { id: 'y', from: 'SUBMITTED', to: 'UNKNOWN', atMs: 2 },
    { id: 'y', from: 'UNKNOWN', to: 'FAILED', atMs: 3 }];
  assert.ok(codes(verifyIndependentBundle(failedNoProof))
    .includes('FAILED_WITHOUT_PROOF'));
  const bareClaim = valid();
  bareClaim.transitions = [
    { id: 'z', from: 'NOT_SUBMITTED', to: 'SUBMITTED', atMs: 1 },
    { id: 'z', from: 'SUBMITTED', to: 'UNKNOWN', atMs: 2 },
    { id: 'z', from: 'UNKNOWN', to: 'CONFIRMED', atMs: 3,
      evidence: { ledgerProven: true } }]; // claim without bindable proof
  assert.ok(codes(verifyIndependentBundle(bareClaim))
    .includes('UNKNOWN_TO_CONFIRMED_WITHOUT_PROOF'));
  const reordered = valid();
  [reordered.chain[3], reordered.chain[4]] =
    [reordered.chain[4], reordered.chain[3]];
  assert.equal(verifyIndependentBundle(reordered).status, 'INVALID');
});

test('expired authorization, rollback anchors, incomplete inputs', () => {
  const activeExpired = valid();
  activeExpired.authorizations[0] = { ...activeExpired.authorizations[0],
    status: 'ACTIVE', consumedAtMs: undefined };
  delete activeExpired.authorizations[0].consumedAtMs;
  const r1 = verifyIndependentBundle(activeExpired,
    { nowMs: activeExpired.authorizations[0].expiresAtMs + 1 });
  assert.ok(codes(r1).includes('EXPIRED_AUTHORIZATION_CLAIMED_ACTIVE'));
  const twice = valid();
  twice.authorizations.push(clone(twice.authorizations[0]));
  assert.ok(codes(verifyIndependentBundle(twice))
    .includes('AUTHORIZATION_CONSUMED_TWICE'));
  const bundle = valid();
  assert.ok(codes(verifyIndependentBundle(bundle,
    { priorHead: bundle.chainHead, priorCount: bundle.chainLength + 5 }))
    .includes('ROLLBACK_HEAD_REGRESSION'));
  assert.ok(codes(verifyIndependentBundle(bundle,
    { expectedHead: 'f'.repeat(64) })).includes('EXPECTED_HEAD_MISMATCH'));
  assert.equal(verifyIndependentBundle(bundle,
    { expectedHead: bundle.chainHead,
      priorHead: bundle.chain[2].hash, priorCount: 3 }).status, 'VALID');
  assert.equal(verifyIndependentBundle('not json').status, 'INCOMPLETE');
  assert.equal(verifyIndependentBundle({}).status, 'INCOMPLETE');
  assert.equal(verifyIndependentBundle({ chain: [] }).ok, false);
  const incomplete = clone(examples['invalid-incomplete-recovery']);
  incomplete.recovery.complete = false;
  assert.equal(verifyIndependentBundle(incomplete).ok, true,
    'in-progress recovery is legitimate when not claimed complete');
  assert.equal(verifyIndependentBundle(incomplete,
    { requireRecoveryComplete: true }).status, 'INCOMPLETE');
});

// --- mutation-killing regressions for production gates ----------------
const PAYOUT = { sender: 'G' + 'S'.repeat(55),
  destination: 'G' + 'D'.repeat(55), asset: 'XLM', amount: '5.0000000',
  memo: 'm', idempotencyKey: 'key-1' };

test('mutation regressions: guard duplicate, zero amount, expiry boundary', () => {
  const guard = new DuplicateGuard(null);
  assert.equal(guard.reserve(PAYOUT, 'op').reserved, true);
  // check() itself must report the duplicate (not only the store's
  // unique constraint at insert time): callers gate signing on check().
  const check = guard.check(PAYOUT);
  assert.equal(check.blocked, true);
  assert.equal(check.allowed, false);
  const second = guard.reserve(PAYOUT, 'op');
  assert.equal(second.reserved, false);
  assert.equal(second.blocked, true);
  assert.equal(payoutWellFormed({ ...PAYOUT, amount: '0.0000000' }), false);
  assert.equal(payoutWellFormed({ ...PAYOUT, amount: '0.0000001' }), true);
  const expiry = Date.parse('2026-12-25T00:00:00.000Z');
  const record = { status: 'reserved',
    expiresAt: new Date(expiry).toISOString() };
  assert.equal(reservationExpired(record, expiry - 1), false);
  assert.equal(reservationExpired(record, expiry), true,
    'expired at the exact expiry instant');
});

test('mutation regressions: settlement evidence gates', () => {
  const nowMs = 1_798_000_000_000;
  const hash = 'a'.repeat(64);
  const record = { reservationId: 'r1', payout: PAYOUT,
    binding: { network: 'testnet', transactionHash: hash, operationIndex: 1 } };
  const evidence = { network: 'testnet', hash, ledger: 100,
    successful: true, sourceAccount: PAYOUT.sender, memo: 'm',
    memoType: 'text', fetchedAtMs: nowMs - 1000,
    operationsComplete: true, operationIndex: 1,
    operations: [
      { type: 'payment', source: PAYOUT.sender, to: PAYOUT.destination,
        asset_type: 'native', amount: '9.0000000' },
      { type: 'payment', source: PAYOUT.sender, to: PAYOUT.destination,
        asset_type: 'native', amount: '5.0000000' }] };
  assert.equal(validateLedgerEvidence(record, evidence, { nowMs }).ok, true);
  const wrongAmount = clone(evidence);
  wrongAmount.operations[1].amount = '5.0000001';
  assert.equal(validateLedgerEvidence(record, wrongAmount, { nowMs }).ok, false);
  assert.equal(validateLedgerEvidence(record,
    { ...evidence, successful: false }, { nowMs }).ok, false);
  assert.equal(validateLedgerEvidence(record,
    { ...evidence, fetchedAtMs: nowMs - 3_600_000 }, { nowMs }).ok, false,
    'stale evidence rejected');
  assert.equal(validateLedgerEvidence(record,
    { ...evidence, operationsComplete: false }, { nowMs }).ok, false);
  // Bound index wins over a claimed index pointing at another operation.
  assert.equal(validateLedgerEvidence(record,
    { ...evidence, operationIndex: 0 }, { nowMs }).ok, false);
  const unbound = { ...record, binding: { network: 'testnet' } };
  const claimedWrong = validateLedgerEvidence(unbound,
    { ...evidence, operationIndex: 0 }, { nowMs });
  assert.equal(claimedWrong.ok, false);
});

test('mutation regressions: UNKNOWN never confirms; recovery gates', () => {
  assert.equal(classifySubmission({ submitted: true, lookup: 'error' }).state,
    'UNKNOWN');
  const tracker = new SubmissionTracker({ payout: PAYOUT });
  tracker.markSubmitted({ hash: 'b'.repeat(64) });
  tracker.markUnknown('lookup errored');
  assert.equal(tracker.confirm({}).ok, false);
  assert.equal(tracker.state, 'UNKNOWN');
  const machine = new RecoveryMachine({ id: 'rec-mut', payout: PAYOUT,
    nowMs: 1000 });
  assert.equal(machine.transition('SUBMITTED', {}, 2000).ok, true);
  assert.equal(machine.transition('UNKNOWN', {}, 3000).ok, true);
  assert.equal(machine.transition('CONFIRMED', {}, 4000).ok, false,
    'CONFIRMED without ledger proof refused');
  assert.equal(machine.state, 'UNKNOWN');
  // One reissue proposal per payout, ever: a second cycle back to
  // REISSUE_PROPOSED must be refused (duplicate prevention).
  const m2 = new RecoveryMachine({ id: 'rec-reissue', payout: PAYOUT,
    nowMs: 1000 });
  const step = (to, evidence = {}) =>
    assert.equal(m2.transition(to, evidence, 2000).ok, true, `-> ${to}`);
  step('SUBMITTED'); step('FAILED'); step('DIAGNOSED');
  step('REISSUE_ELIGIBLE', { freshEvidence: true }); step('REISSUE_PROPOSED');
  step('SUBMITTED'); step('FAILED'); step('DIAGNOSED');
  step('REISSUE_ELIGIBLE', { freshEvidence: true });
  assert.equal(m2.transition('REISSUE_PROPOSED', {}, 3000).ok, false,
    'second reissue proposal refused');
  assert.equal(m2.reissueCount, 1);
});

test('mutation regressions: chain, receipt and bundle-head tamper', () => {
  let chain = [];
  chain = appendEntry(chain, { type: 'a', payload: { n: 1 }, atMs: 1000 });
  chain = appendEntry(chain, { type: 'b', payload: { n: 2 }, atMs: 2000 });
  assert.equal(verifyChain(chain).ok, true);
  const tamperedPayload = clone(chain);
  tamperedPayload[0].payload.n = 99;
  assert.equal(verifyChain(tamperedPayload).ok, false);
  const forked = clone(chain);
  forked[1].prevHash = 'f'.repeat(64);
  forked[1].hash = recomputeChainEntryHash(forked[1]); // rehashed fork
  assert.equal(verifyChain(forked).ok, false);
  const receipt = sealReceipt({ paymentId: 'p2', sender: 'GS',
    destination: 'GD', asset: 'XLM', amount: '1.0000000', memo: '',
    idempotencyKey: 'k2', preflightVerdict: 'GO',
    finalGateResult: 'READY FOR HUMAN SIGNING', status: 'VERIFIED',
    transactionHash: 'c'.repeat(64), operationIndex: 0, ledger: 100,
    ledgerVerificationResult: 'proven', recoveryActions: [],
    reconciliationResult: 'matched', issuedAtMs: 2000,
    evidenceFetchedAtMs: 1000, evidenceFreshnessMs: 600000 });
  assert.equal(verifyReceipt(receipt).ok, true);
  assert.equal(verifyReceipt({ ...receipt, amount: '2.0000000' }).ok, false,
    'modified receipt amount breaks the digest');
  const unproven = sealReceipt({ ...receipt,
    ledgerVerificationResult: 'unproven', integrityDigest: undefined });
  assert.equal(verifyReceipt(unproven).ok, false,
    'VERIFIED without proven ledger verification refused');
  const sample = JSON.parse(readFileSync(
    new URL('../docs/sample-evidence-bundle.json', import.meta.url), 'utf8'));
  sample.headDigest = 'e'.repeat(64);
  assert.equal(verifyEvidence(sample,
    { nowMs: sample.exportedAtMs + 1000 }).ok, false,
    'headDigest mismatch rejected');
});

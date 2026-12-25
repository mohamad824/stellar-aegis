// Distributed 2.0 sweep, Sentinel outcomes, Proof stages, and the
// fail-closed fixes they exposed (fencing restore resurrection,
// duplicate-voter quorum inflation, ambiguous ledger evidence,
// regular-payroll false HOLD). Deterministic, offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FencingAuthority, assessFailoverSafety, reconcileAfterFailover,
} from '../src/recovery-intelligence.mjs';
import {
  runDistributed2Sweep, classifyDistributedOutcome,
  formatDistributed2Markdown,
} from '../src/distributed2.mjs';
import { runSentinelOutcomes, formatSentinelOutcomesMarkdown }
  from '../src/sentinel-outcomes.mjs';
import {
  buildProofBatch, exportPublicVerificationPackage,
  verifyPublicVerificationPackage, verifyPublicVerificationPackageStaged,
  verifyPublicVerificationPackageStagedAsync, PROOF_STAGES,
  publicVerificationSigningMessage,
} from '../src/proof-network.mjs';
import { checkClaimConsistency, CLAIM_DOCS }
  from '../src/claim-consistency.mjs';
import * as api from '../src/index.mjs';

const NOW = 1_000_000;

// --- fencing restore: equal-token resurrection is refused -------------------

test('fencing restore: equal-token unfence/holder-swap refused, merge never unfences', () => {
  const f = new FencingAuthority();
  f.issue('n0'); f.fence('n0'); const t = f.issue('n1');
  const resurrect = { highestToken: t, fenced: {},
    holder: { nodeId: 'n0', token: t } };
  assert.equal(f.restore(resurrect).ok, false);
  assert.equal(f.validateWrite({ nodeId: 'n0', token: t }).ok, false);
  assert.equal(f.validateWrite({ nodeId: 'n1', token: t }).ok, true);
  // Same holder, equal token, but fenced facts dropped: the
  // unfence guard alone must refuse (mutation survivor
  // fencing-restore-resurrection-allowed, 25 Dec 2026 — the
  // holder-swap guard above masked its removal).
  assert.equal(f.restore({ highestToken: t, fenced: {},
    holder: { nodeId: 'n1', token: t } }).ok, false);
  assert.equal(f.isFenced('n0', 1), true);
  // Identical equal-token restore is a no-op success.
  assert.equal(f.restore(f.snapshot()).ok, true);
  // Newer snapshot merges fencing facts instead of dropping them.
  const g = new FencingAuthority();
  g.issue('n0'); g.fence('n0');
  const newer = { highestToken: 99, fenced: {}, holder: { nodeId: 'n9', token: 99 } };
  assert.equal(g.restore(newer).ok, true);
  assert.equal(g.isFenced('n0', 1), true);
  // Malformed snapshots fail closed.
  for (const bad of [null, {}, { highestToken: -1 },
    { highestToken: 5, fenced: { n0: 'x' } },
    { highestToken: 5, holder: { nodeId: 'n0', token: 4 } }])
    assert.equal(f.restore(bad).ok, false, JSON.stringify(bad));
  assert.throws(() => new FencingAuthority({ fenced: { n0: 0 } }), /fenced/);
});

// --- quorum identity --------------------------------------------------------

function cluster(over = {}) {
  const node = (id, role, extra = {}) => ({ id, role, epoch: 3, voter: true,
    appliedLsn: 100, reachable: role !== 'primary',
    lastHeartbeatMs: role === 'primary' ? NOW - 60000 : NOW,
    clockOffsetMs: 0, ...extra });
  return { fetchedAtMs: NOW, committedLsn: 100, highestSeenEpoch: 3,
    nodes: [node('n0', 'primary', { fenced: true }), node('n1', 'standby'),
      node('n2', 'standby'), node('n3', 'standby'), node('n4', 'standby')],
    fencing: { primaryId: 'n0', token: 4,
      acknowledgedBy: ['n1', 'n2', 'n3'], issuedAtMs: NOW },
    reservations: [], ledgerEvidence: null, ...over };
}
const assess = c => assessFailoverSafety(c, { nowMs: NOW });

test('duplicate node ids cannot inflate quorum or acks', () => {
  const c = cluster();
  c.nodes = [c.nodes[0], c.nodes[1], { ...c.nodes[1] }, { ...c.nodes[1] },
    { ...c.nodes[4], reachable: false, lastHeartbeatMs: NOW - 60000 }];
  c.fencing.acknowledgedBy = ['n1', 'n0', 'n4'];
  const a = assess(c);
  assert.equal(a.promotable, false);
  assert.ok(a.blockers.some(b => b.code === 'DUPLICATE_NODE_ID'));
  assert.equal(a.quorum.voters, 3); // distinct: n0, n1, n4
  assert.equal(a.quorum.ok, false);
});

test('fencing acks from unreachable/ghost voters do not count', () => {
  const c = cluster();
  c.nodes[3].reachable = false; c.nodes[3].lastHeartbeatMs = NOW - 60000;
  c.nodes[4].reachable = false; c.nodes[4].lastHeartbeatMs = NOW - 60000;
  c.fencing.acknowledgedBy = ['n1', 'n3', 'ghost'];
  const a = assess(c);
  assert.equal(a.promotable, false);
  assert.ok(a.blockers.some(b => b.code === 'FENCING_UNPROVEN'));
});

test('ahead-of-committed replica and future primary heartbeat block', () => {
  const c = cluster();
  c.nodes[1].appliedLsn = 101;
  const a = assess(c);
  assert.equal(a.promoteNodeId, 'n2');
  assert.ok(a.candidates.find(x => x.nodeId === 'n1')
    .blockers.some(b => b.code === 'AHEAD_OF_COMMITTED'));
  const c2 = cluster();
  c2.nodes[0] = { ...c2.nodes[0], reachable: true, fenced: false,
    lastHeartbeatMs: NOW + 60000 };
  const a2 = assess(c2);
  assert.equal(a2.primaryAlive, false);
  assert.ok(a2.blockers.some(b => b.code === 'PRIMARY_HEARTBEAT_FUTURE'));
  assert.equal(a2.promotable, false);
});

test('reconcile: ambiguous success flag is neither settled nor missing', () => {
  for (const payment of [
    { idempotencyKey: 'k', hash: 'h' },
    { idempotencyKey: 'k', hash: 'h', successful: 'yes' },
    { idempotencyKey: 'k', hash: 'h', successful: null },
  ]) {
    const r = reconcileAfterFailover([{ idempotencyKey: 'k' }], [payment],
      { nowMs: NOW, ledgerCheckedAtMs: NOW, reservations: [] });
    assert.equal(r.rows[0].status, 'unknown', JSON.stringify(payment));
    assert.deepEqual(r.reissueEligibleKeys, []);
  }
  const failed = reconcileAfterFailover([{ idempotencyKey: 'k' }],
    [{ idempotencyKey: 'k', hash: 'h', successful: false }],
    { nowMs: NOW, ledgerCheckedAtMs: NOW, reservations: [] });
  assert.equal(failed.rows[0].status, 'missing_proven');
  const malformed = reconcileAfterFailover('nope', [], { nowMs: NOW });
  assert.deepEqual(malformed.reissueEligibleKeys, []);
  assert.equal(malformed.violations.length, 1);
});

// --- Distributed 2.0 --------------------------------------------------------

test('distributed2 sweep: invariant gate passes, deterministic, labelled', () => {
  const r = runDistributed2Sweep({ seeds: ['s1', 's2'],
    nodeCounts: [3, 5], payoutCounts: [20] });
  assert.equal(r.ok, true);
  assert.equal(r.totalRuns, 24);
  assert.equal(r.outcomes.VIOLATION, 0);
  assert.equal(r.outcomes.HELD_SAFE, 4); // stale_replica every time
  assert.equal(r.aggregate.duplicateSettlements, 0);
  assert.equal(r.aggregate.lostCount, 0);
  assert.equal(r.aggregate.consistencyViolations, 0);
  assert.equal(r.reconciliation.dangerousFalseReissues, 0);
  assert.equal(r.simulated, true);
  assert.match(r.scope, /not a multi-host/);
  const again = runDistributed2Sweep({ seeds: ['s1', 's2'],
    nodeCounts: [3, 5], payoutCounts: [20] });
  assert.equal(r.digest, again.digest);
  assert.match(formatDistributed2Markdown(r), /HELD_SAFE/);
});

test('distributed2 sweep inputs fail closed; outcome classifier catches violations', () => {
  assert.throws(() => runDistributed2Sweep({ seeds: ['a', 'a'] }), /distinct/);
  assert.throws(() => runDistributed2Sweep({ nodeCounts: [4] }), /odd/);
  assert.throws(() => runDistributed2Sweep({ scenarios: ['meteor'] }), /scenarios/);
  assert.equal(classifyDistributedOutcome(null).outcome, 'VIOLATION');
  assert.equal(classifyDistributedOutcome({ events: [],
    metrics: { duplicateSettlements: 1, lostCount: 0,
      consistencyViolations: 0, recovered: true } }).outcome, 'VIOLATION');
  assert.equal(classifyDistributedOutcome({ events: [],
    scenario: 'stale_replica', verdict: 'NO_SAFE_STANDBY',
    metrics: { duplicateSettlements: 0, lostCount: 0,
      consistencyViolations: 0, recovered: false } }).outcome, 'HELD_SAFE');
});

// --- Sentinel outcomes ------------------------------------------------------

test('sentinel outcomes: zero false ALLOW, zero false HOLD', () => {
  const r = runSentinelOutcomes();
  assert.equal(r.total, 180);
  assert.equal(r.correct, 180);
  assert.equal(r.falseAllow, 0);
  assert.equal(r.attack.holdRate, 1);
  assert.equal(r.unassessable.heldRate, 1);
  assert.equal(r.benign.allow, 50);
  assert.equal(r.falseHold, 0);
  // Payroll burst after a quiet baseline ALLOWs via the dispersed-
  // payroll shape exemption; the concentrated large-amount velocity
  // burst on the same timing/baseline still HOLDs.
  const byClass = Object.fromEntries(r.perClass.map(c => [c.name, c]));
  assert.equal(
    byClass.benign_payroll_burst_after_quiet_baseline.correct, 10);
  assert.equal(byClass.attack_velocity_burst.correct, 10);
  // Regular identical payroll to many recipients ALLOWs (destination-keyed
  // metronome rule); metronome to one destination still HOLDs.
  const byName = Object.fromEntries(r.perClass.map(c => [c.name, c]));
  assert.equal(byName.benign_regular_payroll_many_recipients.correct, 10);
  assert.equal(byName.attack_metronome_same_destination.correct, 10);
  assert.equal(runSentinelOutcomes().digest, r.digest);
  assert.match(formatSentinelOutcomesMarkdown(r), /False ALLOW/);
  assert.throws(() => runSentinelOutcomes({ variantsPerClass: 0 }), /variants/);
});

// --- Proof stages -----------------------------------------------------------

function samplePackage(opts = {}) {
  const batch = buildProofBatch(
    Array.from({ length: 8 }, (_, i) =>
      ({ subjectId: `s-${i}`, payload: { n: i, kind: 'receipt' } })),
    { batchId: 'stages-1', network: 'testnet', createdAtMs: NOW });
  assert.equal(batch.ok, true, JSON.stringify(batch.errors));
  const pkg = exportPublicVerificationPackage(batch,
    { exportedAtMs: NOW,
      receipts: Array.from({ length: 8 }, (_, i) =>
        ({ n: i, kind: 'receipt' })), ...opts });
  assert.equal(pkg.ok, true, JSON.stringify(pkg.errors));
  return pkg;
}

test('proof stages: unanchored is internally-consistent only, never upgraded', () => {
  const pkg = samplePackage();
  const staged = verifyPublicVerificationPackageStaged(pkg.json);
  assert.equal(staged.status, 'VERIFIED');
  assert.equal(staged.anchored, false);
  assert.equal(staged.trustLevel, 'internally-consistent-only-unanchored');
  assert.deepEqual(staged.stages.map(s => s.stage), [...PROOF_STAGES]);
  assert.equal(staged.stages.at(-1).status, 'UNANCHORED');
  assert.equal(staged.stages.find(s => s.stage === 'anchor-relation').detail,
    'reference-only-not-this-bundle');
  const anchored = verifyPublicVerificationPackageStaged(pkg.json,
    { expectedBatchRoot: pkg.batchRoot });
  assert.equal(anchored.anchored, true);
  assert.equal(anchored.trustLevel, 'anchored-to-expected-root-or-digest');
  // Staged overall agrees with the plain verifier.
  assert.equal(verifyPublicVerificationPackage(pkg.json).ok, staged.ok);
});

test('proof stages: tamper fails its stage and overall; garbage skips rest', () => {
  const pkg = samplePackage();
  const doc = JSON.parse(pkg.json);
  doc.receipts[0].receipt.n = 999;
  const staged = verifyPublicVerificationPackageStaged(JSON.stringify(doc));
  assert.equal(staged.status, 'INVALID');
  assert.equal(staged.stages.find(s => s.stage === 'digest-seal').status, 'FAIL');
  assert.equal(staged.stages.find(s => s.stage === 'receipts').status, 'FAIL');
  const garbage = verifyPublicVerificationPackageStaged('not json');
  assert.equal(garbage.status, 'INVALID');
  assert.equal(garbage.stages[0].status, 'FAIL');
  assert.ok(garbage.stages.slice(1).every(s => s.status === 'SKIPPED'));
  const wrongRoot = verifyPublicVerificationPackageStaged(pkg.json,
    { expectedBatchRoot: '0'.repeat(64) });
  assert.equal(wrongRoot.status, 'INVALID');
  assert.equal(wrongRoot.stages.find(s => s.stage === 'batch-commitment').status, 'FAIL');
});

test('proof stages async: real Ed25519 signature passes stage 7, forged fails', async () => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const rawPub = publicKey.export({ type: 'spki', format: 'der' })
    .subarray(-32).toString('hex');
  const unsigned = samplePackage();
  const signature = sign(null,
    Buffer.from(publicVerificationSigningMessage(unsigned.bundleDigest)),
    privateKey).toString('hex');
  const signed = samplePackage({ signatures: [{ signer: 'test-signer',
    algorithm: 'Ed25519', publicKeyHex: rawPub, signatureHex: signature,
    signedDigest: unsigned.bundleDigest }] });
  assert.equal(signed.bundleDigest, unsigned.bundleDigest);
  const sync = verifyPublicVerificationPackageStaged(signed.json);
  assert.equal(sync.status, 'UNKNOWN'); // sync never assumes signatures
  assert.equal(sync.stages.find(s => s.stage === 'signatures').status, 'UNKNOWN');
  const asyncOk = await verifyPublicVerificationPackageStagedAsync(signed.json);
  assert.equal(asyncOk.status, 'VERIFIED');
  assert.equal(asyncOk.stages.find(s => s.stage === 'signatures').status, 'PASS');
  const forgedDoc = JSON.parse(signed.json);
  forgedDoc.signatures[0].signatureHex = 'ab'.repeat(64);
  const forged = await verifyPublicVerificationPackageStagedAsync(
    JSON.stringify(forgedDoc));
  assert.equal(forged.status, 'INVALID');
  assert.equal(forged.stages.find(s => s.stage === 'signatures').status, 'FAIL');
  const required = verifyPublicVerificationPackageStaged(unsigned.json,
    { requireSignatures: true });
  assert.equal(required.status, 'INVALID');
});

// --- claim consistency + public API -----------------------------------------

test('claim consistency: real docs pass, drift and upgrades fail', () => {
  const docs = Object.fromEntries(CLAIM_DOCS.map(p =>
    [p, readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')]));
  const verdict = checkClaimConsistency(docs);
  assert.deepEqual(verdict.errors, []);
  assert.equal(verdict.ok, true);
  const drift = { ...docs,
    'README.md': docs['README.md'].replace(/JS suite: \d+ pass/, 'JS suite: 1 pass') };
  assert.equal(checkClaimConsistency(drift).ok, false);
  const upgrade = { ...docs,
    'CLAIMS.md': `${docs['CLAIMS.md']}\nNow production-ready with pilot 3.\n` };
  const up = checkClaimConsistency(upgrade);
  assert.equal(up.ok, false);
  assert.ok(up.errors.length >= 2);
  assert.equal(checkClaimConsistency(null).ok, false);
  assert.equal(checkClaimConsistency({}).ok, false);
});

test('public API exports the V2 surfaces', () => {
  for (const name of ['evaluateSentinel2', 'runSentinelOutcomes',
    'verifyPublicVerificationPackageStaged',
    'verifyPublicVerificationPackageStagedAsync', 'runDistributed2Sweep',
    'measureRecoveryMetrics', 'verifyIndependentBundle',
    'checkClaimConsistency', 'validateApiKey', 'PROOF_STAGES'])
    assert.equal(typeof api[name], name === 'PROOF_STAGES' ? 'object' : 'function', name);
});

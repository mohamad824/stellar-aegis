// Feature B — Recovery Intelligence + distributed fault injection.
// Core invariant under test: an unsafe standby is NEVER promoted, a
// stale primary can never write again, unknown reservations are never
// blind-reissued, and every fault scenario is deterministic with
// audited (not assumed) zero duplicate/lost/violation metrics.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FencingAuthority, assessFailoverSafety, planFailover,
  analyzeStaleReservations, reconcileAfterFailover,
  buildRecoveryEvidence, verifyRecoveryEvidence,
} from '../src/recovery-intelligence.mjs';
import {
  FAULT_SCENARIO_NAMES, createSeededRandom, auditTrace,
  runFaultScenario, runFaultSuite,
} from '../src/fault-injection.mjs';

const NOW = 1_000_000;
// A promotable 5-node cluster: primary down+fenced, quorum reachable,
// standbys complete. Tests mutate one fact at a time to break safety.
function safeCluster(over = {}) {
  const node = (id, role, extra = {}) => ({ id, role, epoch: 3, voter: true,
    appliedLsn: 100, reachable: role !== 'primary',
    lastHeartbeatMs: role === 'primary' ? NOW - 60000 : NOW,
    clockOffsetMs: 0, ...extra });
  return {
    fetchedAtMs: NOW, committedLsn: 100, highestSeenEpoch: 3,
    nodes: [node('n0', 'primary', { fenced: true }),
      node('n1', 'standby'), node('n2', 'standby'),
      node('n3', 'standby'), node('n4', 'standby')],
    fencing: { primaryId: 'n0', token: 4,
      acknowledgedBy: ['n1', 'n2', 'n3'], issuedAtMs: NOW },
    reservations: [], ledgerEvidence: null, ...over,
  };
}
const assess = (c, opts = {}) => assessFailoverSafety(c, { nowMs: NOW, ...opts });
const codes = a => a.blockers.map(b => b.code);

// --- failover safety: the happy path and every unsafe variant -------------

test('safe cluster: PROMOTE exactly one complete standby at fencing epoch', () => {
  const a = assess(safeCluster());
  assert.equal(a.verdict, 'PROMOTE');
  assert.equal(a.promoteNodeId, 'n1');
  assert.equal(a.newEpoch, 4);
  assert.deepEqual(a.blockers, []);
  assert.equal(a.quorum.ok, true);
});

test('never promote from a minority partition (no quorum)', () => {
  const c = safeCluster();
  c.nodes.forEach(n => { if (['n3', 'n4'].includes(n.id)) n.reachable = false; });
  c.fencing.acknowledgedBy = ['n1', 'n2'];
  const a = assess(c);
  assert.equal(a.verdict, 'HOLD');
  assert.equal(a.promoteNodeId, null);
  assert.ok(codes(a).includes('NO_QUORUM'));
});

test('never promote while primary is alive and unfenced (split-brain)', () => {
  const c = safeCluster({ fencing: null });
  c.nodes[0] = { ...c.nodes[0], reachable: true, fenced: false, lastHeartbeatMs: NOW };
  const a = assess(c);
  assert.equal(a.verdict, 'HOLD');
  assert.ok(codes(a).includes('PRIMARY_ALIVE_UNFENCED'));
  assert.ok(codes(a).includes('FENCING_UNPROVEN'));
});

test('fencing token must exceed primary AND highest seen epoch, quorum-acked', () => {
  for (const fencing of [
    { primaryId: 'n0', token: 3, acknowledgedBy: ['n1', 'n2', 'n3'] }, // == epoch
    { primaryId: 'n0', token: 4, acknowledgedBy: ['n1'] },             // no quorum ack
    { primaryId: 'other', token: 9, acknowledgedBy: ['n1', 'n2', 'n3'] },
  ]) {
    const a = assess(safeCluster({ fencing }));
    assert.equal(a.promotable, false, JSON.stringify(fencing));
    assert.ok(codes(a).includes('FENCING_UNPROVEN'));
  }
});

test('stale replica is never promoted; complete standby wins over stale one', () => {
  const c = safeCluster();
  c.nodes[1].appliedLsn = 97; // n1 behind committedLsn=100
  const a = assess(c);
  assert.equal(a.verdict, 'PROMOTE');
  assert.equal(a.promoteNodeId, 'n2');
  const n1 = a.candidates.find(x => x.nodeId === 'n1');
  assert.equal(n1.safe, false);
  assert.ok(n1.blockers.some(b => b.code === 'STALE_REPLICA'));
});

test('all standbys stale/divergent => NO_SAFE_STANDBY, promote nobody', () => {
  const c = safeCluster();
  c.nodes.forEach(n => { if (n.role === 'standby') n.appliedLsn = 90; });
  c.nodes[4].divergent = true;
  const a = assess(c);
  assert.equal(a.verdict, 'NO_SAFE_STANDBY');
  assert.equal(a.promoteNodeId, null);
  assert.ok(a.candidates.every(x => !x.safe));
});

test('divergent log / digest mismatch / unproven digest block a candidate', () => {
  const c = safeCluster({ committedLogDigest: 'abc' });
  c.nodes[1].logDigestAtCommittedLsn = 'abc';
  c.nodes[2].logDigestAtCommittedLsn = 'fork';
  c.nodes[3].divergent = true; c.nodes[3].logDigestAtCommittedLsn = 'abc';
  // n4 proves nothing
  const a = assess(c);
  assert.equal(a.promoteNodeId, 'n1');
  const by = id => a.candidates.find(x => x.nodeId === id);
  assert.ok(by('n2').blockers.some(b => b.code === 'LOG_DIGEST_MISMATCH'));
  assert.ok(by('n3').blockers.some(b => b.code === 'DIVERGENT_LOG'));
  assert.ok(by('n4').blockers.some(b => b.code === 'LOG_DIGEST_UNPROVEN'));
});

test('stale snapshot, unknown committedLsn, multiple primaries all HOLD', () => {
  assert.ok(codes(assess(safeCluster({ fetchedAtMs: NOW - 999999 })))
    .includes('SNAPSHOT_STALE'));
  assert.ok(codes(assess(safeCluster({ committedLsn: null })))
    .includes('COMMITTED_LSN_UNKNOWN'));
  const c = safeCluster(); c.nodes[1].role = 'primary';
  const a = assess(c);
  assert.equal(a.promotable, false);
  assert.ok(codes(a).includes('MULTIPLE_PRIMARIES'));
});

test('clock skew / stale heartbeat / fenced standby are unsafe candidates', () => {
  const c = safeCluster();
  c.nodes[1].clockOffsetMs = 60000;
  c.nodes[2].lastHeartbeatMs = NOW - 60000;
  c.nodes[3].fenced = true;
  const a = assess(c);
  assert.equal(a.promoteNodeId, 'n4');
  const by = id => a.candidates.find(x => x.nodeId === id);
  assert.ok(by('n1').blockers.some(b => b.code === 'CLOCK_SKEW'));
  assert.ok(by('n2').blockers.some(b => b.code === 'HEARTBEAT_STALE'));
  assert.ok(by('n3').blockers.some(b => b.code === 'FENCED'));
});

test('unresolved unknown reservation blocks promotion until reconciled', () => {
  const c = safeCluster({ reservations: [{ id: 'r1', idempotencyKey: 'k1',
    status: 'unknown', submitted: true, ownerNodeId: 'n0',
    expiresAtMs: NOW - 1000 }] });
  const a = assess(c);
  assert.equal(a.verdict, 'HOLD');
  assert.ok(codes(a).includes('UNRESOLVED_RESERVATIONS'));
  // Same reservation proven settled on the ledger no longer blocks.
  c.ledgerEvidence = { checkedAtMs: NOW, settledKeys: ['k1'], settledHashes: [] };
  assert.equal(assess(c).verdict, 'PROMOTE');
});

test('planFailover: unsafe plan contains NO promote step; safe plan is ordered', () => {
  const bad = safeCluster({ fencing: null });
  const p1 = planFailover(bad, { nowMs: NOW });
  assert.equal(p1.promotable, false);
  assert.ok(!p1.steps.some(s => s.step === 'promote'));
  assert.ok(p1.steps.some(s => s.step === 'fence_old_primary'));
  assert.equal(p1.steps.at(-1).step, 'hold_and_escalate');
  const p2 = planFailover(safeCluster(), { nowMs: NOW });
  assert.deepEqual(p2.steps.map(s => s.step),
    ['promote', 'verify_single_writer', 'reconcile_after_promotion']);
  assert.equal(p2.steps[0].nodeId, 'n1');
});

// --- fencing authority ------------------------------------------------------

test('fencing: stale primary writes rejected forever, tokens monotonic', () => {
  const f = new FencingAuthority();
  const t1 = f.issue('n0');
  assert.equal(f.validateWrite({ nodeId: 'n0', token: t1 }).ok, true);
  f.fence('n0');
  const t2 = f.issue('n1');
  assert.ok(t2 > t1);
  assert.equal(f.validateWrite({ nodeId: 'n0', token: t1 }).ok, false);
  assert.equal(f.validateWrite({ nodeId: 'n1', token: t1 }).ok, false);
  assert.equal(f.validateWrite({ nodeId: 'n1', token: t2 }).ok, true);
  assert.equal(f.validateWrite({ nodeId: 'n0', token: t2 }).ok, false);
});

test('fencing restore never goes backwards (dead token stays dead)', () => {
  const f = new FencingAuthority();
  f.issue('n0'); const snap = f.snapshot();
  f.fence('n0'); f.issue('n1');
  assert.equal(f.restore(snap).ok, false);
  assert.equal(f.validateWrite({ nodeId: 'n0', token: snap.highestToken }).ok, false);
  const g = new FencingAuthority();
  assert.equal(g.restore(f.snapshot()).ok, true);
  assert.equal(g.highestToken, f.highestToken);
});

// --- stale reservations -----------------------------------------------------

test('stale reservations: expiry reclaims only never-submitted leases', () => {
  const out = analyzeStaleReservations([
    { id: 'a', idempotencyKey: 'ka', status: 'reserved', submitted: false, expiresAtMs: NOW - 1 },
    { id: 'b', idempotencyKey: 'kb', status: 'unknown', submitted: true, expiresAtMs: NOW - 1 },
    { id: 'c', idempotencyKey: 'kc', status: 'reserved', submitted: false, expiresAtMs: NOW + 9999 },
    { id: 'd', idempotencyKey: 'kd', status: 'settled', expiresAtMs: NOW - 1 },
    { id: 'e', idempotencyKey: 'ke', status: 'released', expiresAtMs: NOW - 1 },
    { id: 'f', idempotencyKey: 'kf', status: 'reserved', expiresAtMs: NOW + 9999 },
    { id: 'g', idempotencyKey: 'kf', status: 'reserved', expiresAtMs: NOW + 9999 },
    { status: 'reserved' },
  ], { nowMs: NOW });
  const by = id => out.rows.find(r => r.id === id);
  assert.equal(by('a').class, 'expired_reclaimable');
  assert.equal(by('b').class, 'expired_unknown_may_settle');
  assert.equal(by('b').reclaimable, false);
  assert.equal(by('c').class, 'active');
  assert.equal(by('d').class, 'settled');
  assert.equal(by('e').class, 'released');
  assert.equal(by('f').class, 'duplicate_conflict');
  assert.deepEqual(out.reclaimableIds, ['a']);
  assert.ok(out.blockingIds.includes('b'));
  assert.ok(out.rows.some(r => r.class === 'malformed' && r.blocksFailover));
});

// --- reconciliation ---------------------------------------------------------

test('reconcile: settled / duplicate / unknown / proven-missing, one-to-one', () => {
  const expected = ['k1', 'k2', 'k3', 'k4', 'k5'].map(k => ({ idempotencyKey: k }));
  const ledger = [
    { idempotencyKey: 'k1', hash: 'h1', successful: true },
    { idempotencyKey: 'k2', hash: 'h2', successful: true },
    { idempotencyKey: 'k2', hash: 'h2b', successful: true }, // double-pay
  ];
  const reservations = [
    { idempotencyKey: 'k3', status: 'unknown', submitted: true, expiresAtMs: NOW - 1 },
    { idempotencyKey: 'k4', status: 'reserved', submitted: false, expiresAtMs: NOW - 1 },
  ];
  const r = reconcileAfterFailover(expected, ledger,
    { nowMs: NOW, ledgerCheckedAtMs: NOW, reservations });
  const by = k => r.rows.find(x => x.idempotencyKey === k);
  assert.equal(by('k1').status, 'settled');
  assert.equal(by('k2').status, 'duplicate');
  assert.equal(by('k2').action, 'escalate_never_reissue');
  assert.equal(by('k3').status, 'unknown'); // expired+submitted: never blind-reissue
  assert.equal(by('k4').status, 'missing_proven');
  assert.deepEqual(r.reissueEligibleKeys, ['k4', 'k5']);
  assert.equal(r.violations.length, 1);
});

test('reconcile with stale ledger evidence: missing is unknown, never reissued', () => {
  const r = reconcileAfterFailover([{ idempotencyKey: 'k1' }], [],
    { nowMs: NOW, ledgerCheckedAtMs: NOW - 3600000 });
  assert.equal(r.rows[0].status, 'unknown');
  assert.deepEqual(r.reissueEligibleKeys, []);
});

// --- evidence ---------------------------------------------------------------

test('recovery evidence verifies; tampered verdict/digest/chain rejected', () => {
  const bundle = buildRecoveryEvidence(assess(safeCluster()),
    { nowMs: NOW, context: { drill: true } });
  assert.equal(verifyRecoveryEvidence(bundle).ok, true);
  assert.equal(verifyRecoveryEvidence({ ...bundle, verdict: 'HOLD' }).ok, false);
  assert.equal(verifyRecoveryEvidence({ ...bundle, promoteNodeId: 'n4' }).ok, false);
  const tampered = structuredClone(bundle);
  tampered.chain[0].payload.verdict = 'HOLD';
  assert.equal(verifyRecoveryEvidence(tampered).ok, false);
  assert.equal(verifyRecoveryEvidence(null).ok, false);
});

// --- fault injection --------------------------------------------------------

test('fault suite: all 6 scenarios, zero duplicates/lost/violations', () => {
  const suite = runFaultSuite({ seed: 'test-1' });
  assert.deepEqual(suite.results.map(r => r.scenario), FAULT_SCENARIO_NAMES);
  assert.equal(suite.totals.duplicateSettlements, 0);
  assert.equal(suite.totals.lostCount, 0);
  assert.equal(suite.totals.consistencyViolations, 0);
  assert.equal(suite.totals.duplicateRate, 0);
  assert.equal(suite.totals.lostRate, 0);
  assert.ok(suite.totals.duplicateAttempts > 0); // duplicates happened, were rejected
  assert.ok(suite.results.every(r => r.simulated === true));
  for (const r of suite.results) {
    assert.equal(r.metrics.consistencyViolations, 0, r.scenario);
    if (r.metrics.recovered) assert.ok(r.metrics.recoveryTimeMs >= 0, r.scenario);
  }
});

test('fault injection is deterministic per seed, varies across seeds', () => {
  const a = runFaultSuite({ seed: 's1' });
  const b = runFaultSuite({ seed: 's1' });
  assert.equal(a.digest, b.digest);
  assert.deepEqual(a.results.map(r => r.events), b.results.map(r => r.events));
  const c = runFaultSuite({ seed: 's2' });
  assert.notEqual(a.digest, c.digest);
  assert.equal(c.totals.consistencyViolations, 0);
  const rng = createSeededRandom('x');
  assert.deepEqual([rng(), rng()], (() => { const r = createSeededRandom('x'); return [r(), r()]; })());
});

test('primary_crash: unknown reconciled before promotion, all settle once', () => {
  const r = runFaultScenario('primary_crash', { seed: 'pc' });
  assert.equal(r.verdict, 'PROMOTE');
  assert.equal(r.metrics.settledCount, r.metrics.payoutCount);
  const types = r.events.map(e => e.type);
  assert.ok(types.indexOf('reconciled') < types.indexOf('promotion'));
  // Pre-fencing assessment held (unknown unresolved / unfenced).
  const first = r.events.find(e => e.type === 'failover_assessed');
  assert.equal(first.verdict, 'HOLD');
  assert.equal(verifyRecoveryEvidence(r.evidence).ok, true);
});

test('network_partition: minority writes commit nothing, healed primary fenced out', () => {
  const r = runFaultScenario('network_partition', { seed: 'np' });
  assert.equal(r.metrics.settledCount, r.metrics.payoutCount);
  assert.equal(r.metrics.duplicateSettlements, 0);
  assert.ok(r.events.some(e => e.type === 'write_rejected'
    && e.reason === 'no_quorum_minority_partition'));
  assert.ok(r.events.some(e => e.type === 'partition_healed'));
  const healIdx = r.events.findIndex(e => e.type === 'partition_healed');
  assert.ok(r.events.slice(healIdx).some(e => e.type === 'write_rejected'));
  assert.ok(!r.events.slice(healIdx).some(e => e.type === 'settlement'
    && e.nodeId === 'node-0'));
});

test('duplicate_delivery: many attempts, exactly one settlement per intent', () => {
  const r = runFaultScenario('duplicate_delivery', { seed: 'dd', payoutCount: 30 });
  assert.equal(r.metrics.settledCount, 30);
  assert.ok(r.metrics.duplicateAttempts >= 30);
  assert.equal(r.metrics.duplicateRate, 0);
});

test('delayed_delivery: expired-unknown held, resolved by ledger, no reissue', () => {
  const r = runFaultScenario('delayed_delivery', { seed: 'dl' });
  assert.equal(r.metrics.settledCount, r.metrics.payoutCount);
  assert.equal(r.metrics.duplicateSettlements, 0);
  assert.ok(r.events.some(e => e.type === 'reissue_held'));
  const stale = r.events.find(e => e.type === 'stale_reservations_analyzed');
  assert.ok(stale.summary.expired_unknown_may_settle >= 1);
  assert.ok(r.metrics.recoveryTimeMs > 1000); // delay is visible in the metric
});

test('partial_failure: bare quorum promotes, proven-missing reissued once', () => {
  const r = runFaultScenario('partial_failure', { seed: 'pf' });
  assert.equal(r.verdict, 'PROMOTE');
  assert.equal(r.metrics.settledCount, r.metrics.payoutCount);
  const rec = r.events.find(e => e.type === 'reconciled');
  assert.equal(rec.reissueEligibleKeys.length, 1);
});

test('stale_replica: HOLD, nobody promoted, intents held not lost', () => {
  const r = runFaultScenario('stale_replica', { seed: 'sr' });
  assert.equal(r.verdict, 'NO_SAFE_STANDBY');
  assert.equal(r.promotedNodeId, null);
  assert.equal(r.metrics.recovered, false);
  assert.equal(r.metrics.recoveryTimeMs, null);
  assert.equal(r.metrics.lostCount, 0);
  assert.ok(r.metrics.heldCount > 0);
  assert.ok(!r.events.some(e => e.type === 'promotion'));
  assert.equal(verifyRecoveryEvidence(r.evidence).ok, true);
});

test('auditTrace actually detects violations in a foreign trace', () => {
  const bad = [
    { type: 'reservation_created', idempotencyKey: 'k1' },
    { type: 'intent_committed', idempotencyKey: 'k1' },
    { type: 'intent_committed', idempotencyKey: 'k2' },
    { type: 'write_accepted', nodeId: 'n0', epoch: 2 },
    { type: 'write_accepted', nodeId: 'n1', epoch: 2 },
    { type: 'settlement', idempotencyKey: 'k1' },
    { type: 'settlement', idempotencyKey: 'k1' },
    { type: 'settlement', idempotencyKey: 'ghost' },
    { type: 'promotion', nodeId: 'n1', verdict: 'HOLD' },
  ];
  const types = auditTrace(bad).map(v => v.type);
  for (const t of ['duplicate_settlement', 'split_brain_writers',
    'unsafe_promotion', 'settled_without_reservation', 'lost_committed_intent'])
    assert.ok(types.includes(t), t);
  assert.deepEqual(auditTrace([]), []);
});

test('fault injection rejects unknown scenarios and bad shapes', () => {
  assert.throws(() => runFaultScenario('meteor_strike'), /unknown fault scenario/);
  assert.throws(() => runFaultScenario('primary_crash', { nodeCount: 4 }), /odd/);
  assert.throws(() => runFaultScenario('primary_crash', { payoutCount: 2 }), /payoutCount/);
});

test('invariants hold across many seeds and sizes', () => {
  for (const seed of ['a', 'b', 'c', 'd', 'e']) {
    const suite = runFaultSuite({ seed, payoutCount: 17, nodeCount: 3 });
    assert.equal(suite.totals.consistencyViolations, 0, seed);
    assert.equal(suite.totals.duplicateSettlements, 0, seed);
    assert.equal(suite.totals.lostCount, 0, seed);
    const stale = suite.results.find(r => r.scenario === 'stale_replica');
    assert.equal(stale.promotedNodeId, null, seed);
  }
});

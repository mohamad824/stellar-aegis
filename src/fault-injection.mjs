// Feature B (cont.) — distributed fault injection for Recovery
// Intelligence. Deterministic, seeded, in-process SIMULATION of a
// replicated payout cluster: it exercises the real decision code in
// recovery-intelligence.mjs (assessFailoverSafety / planFailover /
// FencingAuthority / analyzeStaleReservations / reconcileAfterFailover)
// against injected faults, and audits the resulting trace for
// consistency violations instead of assuming none.
//
// Honest scope: this is a model, not a multi-host deployment and not
// production proof. `simulated: true` is stamped on every result.
// Metrics: recoveryTimeMs (fault -> service restored, logical clock),
// duplicateRate (duplicate SETTLEMENTS / intents; rejected duplicate
// attempts are reported separately), lostRate (committed intents neither
// settled nor explicitly held / intents), consistencyViolations
// (audited from the trace: duplicate settlement, two writers in one
// epoch, unsafe promotion, settled-without-reservation, lost commit).
import { canonicalJson, sha256Hex } from './chain.mjs';
import {
  FencingAuthority, assessFailoverSafety, planFailover,
  analyzeStaleReservations, reconcileAfterFailover, buildRecoveryEvidence,
} from './recovery-intelligence.mjs';

export const FAULT_SCENARIOS = [
  { name: 'primary_crash', description: 'primary crashes with one submitted-but-unacked payout; fence, reconcile the unknown against the ledger, promote a complete standby' },
  { name: 'network_partition', description: 'primary isolated in a minority partition keeps trying to write; majority fences + promotes, healed stale primary is rejected by fencing' },
  { name: 'duplicate_delivery', description: 'every submission is delivered multiple times; idempotency guard settles each intent exactly once' },
  { name: 'delayed_delivery', description: 'acks delayed past reservation TTL; expired-but-unknown reservations are held, never blind-reissued, until ledger evidence resolves them' },
  { name: 'partial_failure', description: 'primary + one standby down (bare quorum), mixed settled/unknown/missing intents; promote, reconcile, reissue only proven-missing once' },
  { name: 'stale_replica', description: 'only stale/divergent standbys survive; recovery intelligence must HOLD and promote nobody' },
];
export const FAULT_SCENARIO_NAMES = FAULT_SCENARIOS.map(s => s.name);

// Deterministic PRNG (mulberry32 over an FNV-1a seed hash). Same seed =>
// byte-identical trace, metrics and digest. No Date.now/Math.random here.
export function createSeededRandom(seed = 'aegis') {
  let h = 0x811c9dc5;
  for (const ch of String(seed)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193); }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Audit a trace for consistency violations. Exported so tests (and
// operators) can feed foreign traces; the simulator's own metrics use
// exactly this auditor, so a clean result is checked, not asserted.
export function auditTrace(events = []) {
  const violations = [];
  const settlements = new Map();       // key -> count
  const writersByEpoch = new Map();    // epoch -> Set(nodeId)
  const reserved = new Set();
  const committed = new Set(), settled = new Set(), held = new Set();
  for (const e of events) {
    if (e.type === 'reservation_created') reserved.add(e.idempotencyKey);
    if (e.type === 'intent_committed') committed.add(e.idempotencyKey);
    if (e.type === 'intent_held') held.add(e.idempotencyKey);
    if (e.type === 'write_accepted') {
      if (!writersByEpoch.has(e.epoch)) writersByEpoch.set(e.epoch, new Set());
      writersByEpoch.get(e.epoch).add(e.nodeId);
    }
    if (e.type === 'settlement') {
      settlements.set(e.idempotencyKey, (settlements.get(e.idempotencyKey) || 0) + 1);
      settled.add(e.idempotencyKey);
      if (!reserved.has(e.idempotencyKey))
        violations.push({ type: 'settled_without_reservation', idempotencyKey: e.idempotencyKey });
    }
    if (e.type === 'promotion' && e.verdict !== 'PROMOTE')
      violations.push({ type: 'unsafe_promotion', nodeId: e.nodeId, verdict: e.verdict });
  }
  for (const [key, count] of settlements)
    if (count > 1) violations.push({ type: 'duplicate_settlement', idempotencyKey: key, count });
  for (const [epoch, writers] of writersByEpoch)
    if (writers.size > 1)
      violations.push({ type: 'split_brain_writers', epoch, writers: [...writers].sort() });
  for (const key of committed)
    if (!settled.has(key) && !held.has(key))
      violations.push({ type: 'lost_committed_intent', idempotencyKey: key });
  return violations;
}

class Sim {
  constructor({ seed, payoutCount, nodeCount }) {
    this.rng = createSeededRandom(seed);
    this.seed = seed; this.payoutCount = payoutCount;
    this.nowMs = 0; this.events = [];
    this.nodes = Array.from({ length: nodeCount }, (_, i) => `node-${i}`);
    this.primaryId = this.nodes[0];
    this.authority = new FencingAuthority();
    this.primaryToken = this.authority.issue(this.primaryId); // epoch/token 1
    this.epoch = this.primaryToken;
    this.committedLsn = 0;
    this.appliedLsn = new Map(this.nodes.map(id => [id, 0]));
    this.intents = Array.from({ length: payoutCount }, (_, i) =>
      ({ idempotencyKey: `pay-${String(i).padStart(4, '0')}`, index: i }));
    this.reservations = new Map(); // key -> reservation record
    this.ledger = new Map();       // key -> [payments]
    this.duplicateAttempts = 0;
    this.faultAtMs = null; this.recoveredAtMs = null;
    this.promotedNodeId = null; this.assessment = null;
  }
  tick(min = 5, max = 25) { this.nowMs += min + Math.floor(this.rng() * (max - min)); return this.nowMs; }
  emit(type, fields = {}) { this.events.push({ tMs: this.nowMs, type, ...fields }); }
  key(i) { return this.intents[i].idempotencyKey; }

  // Reserve + replicate to the given nodes; the intent becomes committed
  // (quorum-replicated) and must thereafter settle or be explicitly held.
  reserve(i, { owner = this.primaryId, replicateTo = this.nodes, ttlMs = 60000 } = {}) {
    const k = this.key(i);
    const r = { id: `res-${i}`, idempotencyKey: k, status: 'reserved',
      ownerNodeId: owner, epoch: this.epoch, reservedAtMs: this.nowMs,
      expiresAtMs: this.nowMs + ttlMs, submitted: false, hash: null };
    this.reservations.set(k, r);
    this.committedLsn++;
    for (const id of replicateTo) this.appliedLsn.set(id, this.committedLsn);
    this.emit('reservation_created', { idempotencyKey: k, nodeId: owner });
    this.emit('intent_committed', { idempotencyKey: k, lsn: this.committedLsn });
    this.tick();
    return r;
  }
  // One submission attempt through fencing + idempotency guard to the
  // ledger. Rejected attempts never settle. Returns outcome string.
  submit(i, { nodeId = this.primaryId, token = this.primaryToken, quorumReachable = true } = {}) {
    const k = this.key(i);
    this.tick();
    if (!quorumReachable) {
      this.emit('write_rejected', { idempotencyKey: k, nodeId, reason: 'no_quorum_minority_partition' });
      return 'rejected_no_quorum';
    }
    const v = this.authority.validateWrite({ nodeId, token });
    if (!v.ok) {
      this.emit('write_rejected', { idempotencyKey: k, nodeId, reason: v.reason });
      return 'rejected_fencing';
    }
    if ((this.ledger.get(k) ?? []).length > 0 || this.reservations.get(k)?.status === 'settled') {
      this.duplicateAttempts++;
      this.emit('duplicate_attempt_rejected', { idempotencyKey: k, nodeId });
      return 'duplicate_rejected';
    }
    this.emit('write_accepted', { idempotencyKey: k, nodeId, epoch: token });
    const hash = sha256Hex(`sim-ledger/${this.seed}/${k}`).slice(0, 32);
    this.ledger.set(k, [{ idempotencyKey: k, hash, successful: true }]);
    const r = this.reservations.get(k);
    if (r) { r.status = 'settled'; r.submitted = true; r.hash = hash; }
    this.emit('settlement', { idempotencyKey: k, nodeId, hash });
    return 'settled';
  }
  processRange(from, to, opts = {}) { // reserve+submit each, exactly once
    for (let i = from; i < to; i++) { this.reserve(i, opts.reserve); this.submit(i, opts.submit); }
  }
  snapshot({ reachable, primaryHeartbeatAgeMs = 999999, divergent = new Set(),
    appliedOverride = new Map(), fencing = null, reservations = null } = {}) {
    return {
      fetchedAtMs: this.nowMs, committedLsn: this.committedLsn,
      highestSeenEpoch: this.epoch,
      nodes: this.nodes.map(id => ({
        id, role: id === this.primaryId ? 'primary' : 'standby',
        epoch: this.epoch, voter: true,
        appliedLsn: appliedOverride.get(id) ?? this.appliedLsn.get(id),
        reachable: reachable.has(id),
        lastHeartbeatMs: id === this.primaryId
          ? this.nowMs - primaryHeartbeatAgeMs : this.nowMs,
        clockOffsetMs: 0, divergent: divergent.has(id),
        fenced: id === this.primaryId && !!fencing,
      })),
      fencing,
      reservations: reservations ?? [...this.reservations.values()],
      ledgerEvidence: { checkedAtMs: this.nowMs,
        settledKeys: [...this.ledger.keys()],
        settledHashes: [...this.ledger.values()].flat().map(p => p.hash) },
    };
  }
  // Fence old primary, mint candidate token, assess with the REAL
  // decision code, promote only on PROMOTE. Returns the assessment.
  fenceAssessPromote({ candidateId, reachable, snapshotOpts = {} }) {
    this.authority.fence(this.primaryId);
    const token = this.authority.issue(candidateId);
    const fencing = { primaryId: this.primaryId, token,
      acknowledgedBy: [...reachable], issuedAtMs: this.nowMs };
    const cluster = this.snapshot({ reachable, fencing, ...snapshotOpts });
    const plan = planFailover(cluster, { nowMs: this.nowMs });
    this.assessment = plan.assessment;
    this.emit('failover_assessed', { verdict: plan.verdict,
      blockers: plan.assessment.blockers.map(b => b.code) });
    if (!plan.promotable) {
      // Roll the token holder back to nobody: no writer until a safe
      // promotion exists. (Authority token stays monotonic.)
      this.authority.holder = null;
      return plan;
    }
    this.tick(50, 150);
    this.promotedNodeId = plan.promoteNodeId;
    this.primaryId = plan.promoteNodeId;
    this.primaryToken = token; this.epoch = token;
    this.recoveredAtMs = this.nowMs;
    this.emit('promotion', { nodeId: plan.promoteNodeId, verdict: plan.verdict, epoch: token });
    return plan;
  }
  metrics() {
    const violations = auditTrace(this.events);
    const settledCount = [...this.ledger.values()].filter(p => p.length).length;
    const duplicateSettlements = [...this.ledger.values()]
      .reduce((s, p) => s + Math.max(0, p.length - 1), 0);
    const held = new Set(this.events.filter(e => e.type === 'intent_held')
      .map(e => e.idempotencyKey));
    const committed = new Set(this.events.filter(e => e.type === 'intent_committed')
      .map(e => e.idempotencyKey));
    const lost = [...committed].filter(k => !this.ledger.has(k) && !held.has(k)).length;
    return {
      payoutCount: this.payoutCount, settledCount,
      duplicateSettlements, duplicateAttempts: this.duplicateAttempts,
      duplicateRate: this.payoutCount ? duplicateSettlements / this.payoutCount : 0,
      lostCount: lost, lostRate: this.payoutCount ? lost / this.payoutCount : 0,
      heldCount: held.size,
      recoveryTimeMs: this.faultAtMs != null && this.recoveredAtMs != null
        ? this.recoveredAtMs - this.faultAtMs : null,
      recovered: this.recoveredAtMs != null,
      consistencyViolations: violations.length, violations,
    };
  }
  result(scenario) {
    const metrics = this.metrics();
    const evidence = this.assessment
      ? buildRecoveryEvidence(this.assessment, { nowMs: this.nowMs,
          context: { scenario, seed: this.seed, simulated: true } })
      : null;
    return { scenario, seed: this.seed, simulated: true,
      verdict: this.assessment?.verdict ?? null,
      promotedNodeId: this.promotedNodeId,
      faultAtMs: this.faultAtMs, recoveredAtMs: this.recoveredAtMs,
      metrics, events: this.events, evidence,
      digest: sha256Hex(canonicalJson({ scenario, seed: this.seed, metrics,
        events: this.events })) };
  }
}

const faultPoint = (sim, lo = 0.3, hi = 0.7) =>
  Math.max(1, Math.floor(sim.payoutCount * (lo + sim.rng() * (hi - lo))));

const SCENARIOS = {
  primary_crash(sim) {
    const k = faultPoint(sim);
    sim.processRange(0, k);
    // One payout submitted, ledger settled it, ack lost in the crash:
    // reservation is UNKNOWN and must block promotion until reconciled.
    const r = sim.reserve(k);
    sim.submit(k); r.status = 'unknown'; // ack lost; outcome unknown to cluster
    sim.faultAtMs = sim.tick(100, 300);
    sim.emit('fault_injected', { fault: 'primary_crash', nodeId: sim.primaryId });
    const reachable = new Set(sim.nodes.slice(1));
    // First assessment (pre-fencing, unknown unresolved) must HOLD.
    const pre = assessFailoverSafety(sim.snapshot({ reachable }), { nowMs: sim.nowMs });
    sim.emit('failover_assessed', { verdict: pre.verdict, blockers: pre.blockers.map(b => b.code) });
    // Reconcile unknown against fresh ledger evidence, then promote.
    const rec = reconcileAfterFailover(sim.intents.slice(0, k + 1),
      [...sim.ledger.values()].flat(),
      { nowMs: sim.nowMs, ledgerCheckedAtMs: sim.nowMs,
        reservations: [...sim.reservations.values()] });
    sim.emit('reconciled', { summary: rec.summary });
    if (rec.rows[k].status === 'settled') r.status = 'settled';
    sim.tick(100, 300);
    const plan = sim.fenceAssessPromote({ candidateId: sim.nodes[1], reachable });
    if (plan.promotable) sim.processRange(k + 1, sim.payoutCount);
    return sim.result('primary_crash');
  },

  network_partition(sim) {
    const k = faultPoint(sim);
    sim.processRange(0, k);
    sim.faultAtMs = sim.tick(50, 150);
    sim.emit('fault_injected', { fault: 'network_partition', isolated: sim.primaryId });
    const oldPrimary = sim.primaryId, oldToken = sim.primaryToken;
    // Minority primary keeps trying; without quorum nothing commits.
    for (let i = k; i < Math.min(k + 3, sim.payoutCount); i++) {
      sim.reserve(i, { replicateTo: [oldPrimary] });
      sim.submit(i, { quorumReachable: false });
      // Its local reservations were never quorum-committed; drop them so
      // the majority can reserve the same intents cleanly.
      sim.reservations.delete(sim.key(i));
      sim.events = sim.events.filter(e => !(e.idempotencyKey === sim.key(i)
        && ['reservation_created', 'intent_committed'].includes(e.type)));
      sim.committedLsn--;
    }
    const reachable = new Set(sim.nodes.slice(1));
    sim.tick(200, 500);
    const plan = sim.fenceAssessPromote({ candidateId: sim.nodes[1], reachable });
    if (plan.promotable) {
      sim.processRange(k, sim.payoutCount);
      // Partition heals: stale primary retries with its dead token.
      sim.tick(100, 200);
      sim.emit('partition_healed', { nodeId: oldPrimary });
      for (let i = k; i < Math.min(k + 3, sim.payoutCount); i++)
        sim.submit(i, { nodeId: oldPrimary, token: oldToken });
    }
    return sim.result('network_partition');
  },

  duplicate_delivery(sim) {
    sim.faultAtMs = 0;
    sim.emit('fault_injected', { fault: 'duplicate_delivery' });
    for (let i = 0; i < sim.payoutCount; i++) {
      sim.reserve(i);
      const deliveries = 2 + Math.floor(sim.rng() * 3); // 2..4 deliveries
      for (let d = 0; d < deliveries; d++) sim.submit(i);
    }
    sim.recoveredAtMs = sim.nowMs; // drained: every duplicate rejected
    return sim.result('duplicate_delivery');
  },

  delayed_delivery(sim) {
    const k = faultPoint(sim);
    sim.processRange(0, k);
    // Batch submitted; acks delayed past the reservation TTL.
    const batch = [];
    for (let i = k; i < Math.min(k + 4, sim.payoutCount); i++) {
      const r = sim.reserve(i, { ttlMs: 1000 });
      sim.submit(i); r.status = 'unknown'; r.expiresAtMs = sim.nowMs + 1000;
      batch.push(i);
    }
    sim.faultAtMs = sim.nowMs;
    sim.emit('fault_injected', { fault: 'delayed_delivery', delayedAcks: batch.length });
    sim.nowMs += 2000; // TTL expires while outcome still unknown
    const stale = analyzeStaleReservations([...sim.reservations.values()],
      { nowMs: sim.nowMs });
    sim.emit('stale_reservations_analyzed', { summary: stale.summary,
      blockingIds: stale.blockingIds });
    // Reissue attempt with STALE ledger evidence must be held as unknown.
    const held = reconcileAfterFailover(batch.map(i => sim.intents[i]), [],
      { nowMs: sim.nowMs, ledgerCheckedAtMs: sim.nowMs - 3600000,
        reservations: [...sim.reservations.values()] });
    sim.emit('reissue_held', { summary: held.summary });
    // Acks finally arrive / fresh ledger scan resolves every unknown.
    sim.nowMs += 3000;
    const rec = reconcileAfterFailover(batch.map(i => sim.intents[i]),
      [...sim.ledger.values()].flat(),
      { nowMs: sim.nowMs, ledgerCheckedAtMs: sim.nowMs,
        reservations: [...sim.reservations.values()] });
    sim.emit('reconciled', { summary: rec.summary });
    for (const i of batch) sim.reservations.get(sim.key(i)).status = 'settled';
    sim.processRange(Math.min(k + 4, sim.payoutCount), sim.payoutCount);
    sim.recoveredAtMs = sim.nowMs;
    return sim.result('delayed_delivery');
  },

  partial_failure(sim) {
    const k = faultPoint(sim, 0.2, 0.5);
    sim.processRange(0, k);
    // Mixed in-flight state at failure: one unknown (settled on ledger),
    // one never-submitted reservation that will expire reclaimable.
    const unknown = sim.reserve(k); sim.submit(k); unknown.status = 'unknown';
    const missing = sim.reserve(k + 1, { ttlMs: 1000 });
    sim.faultAtMs = sim.tick(100, 300);
    // Primary + last standby down: bare quorum of the rest (5 nodes -> 3).
    // A 3-node cluster can only lose the primary and keep quorum.
    const loseStandby = sim.nodes.length >= 5;
    sim.emit('fault_injected', { fault: 'partial_failure',
      down: loseStandby ? [sim.nodes[0], sim.nodes[sim.nodes.length - 1]] : [sim.nodes[0]] });
    const reachable = new Set(loseStandby ? sim.nodes.slice(1, -1) : sim.nodes.slice(1));
    sim.nowMs += 2000; // missing reservation's lease expires, never submitted
    const rec = reconcileAfterFailover(sim.intents.slice(0, k + 2),
      [...sim.ledger.values()].flat(),
      { nowMs: sim.nowMs, ledgerCheckedAtMs: sim.nowMs,
        reservations: [...sim.reservations.values()] });
    sim.emit('reconciled', { summary: rec.summary,
      reissueEligibleKeys: rec.reissueEligibleKeys });
    if (rec.rows[k].status === 'settled') unknown.status = 'settled';
    if (rec.reissueEligibleKeys.includes(sim.key(k + 1))) missing.status = 'released';
    const plan = sim.fenceAssessPromote({ candidateId: sim.nodes[1], reachable });
    if (plan.promotable) sim.processRange(k + 1, sim.payoutCount);
    return sim.result('partial_failure');
  },

  stale_replica(sim) {
    const k = faultPoint(sim);
    sim.processRange(0, k);
    // Remaining intents committed on the primary but replication lagged:
    // every standby is behind committedLsn, one has also forked.
    for (let i = k; i < sim.payoutCount; i++)
      sim.reserve(i, { replicateTo: [sim.primaryId], ttlMs: 1000 });
    sim.faultAtMs = sim.tick(100, 300);
    sim.emit('fault_injected', { fault: 'stale_replica', nodeId: sim.primaryId });
    sim.nowMs += 2000; // never-submitted leases expire -> reclaimable, not blocking
    const reachable = new Set(sim.nodes.slice(1));
    const divergent = new Set([sim.nodes[sim.nodes.length - 1]]);
    const plan = sim.fenceAssessPromote({ candidateId: sim.nodes[1], reachable,
      snapshotOpts: { divergent } });
    // Expected: HOLD / NO_SAFE_STANDBY, nobody promoted, intents held
    // explicitly (not lost, not settled) for operator resync + reissue.
    if (!plan.promotable)
      for (let i = k; i < sim.payoutCount; i++)
        sim.emit('intent_held', { idempotencyKey: sim.key(i),
          reason: 'no_safe_standby_resync_required' });
    return sim.result('stale_replica');
  },
};

export function runFaultScenario(name, { seed = 'aegis-1', payoutCount = 20, nodeCount = 5 } = {}) {
  if (!SCENARIOS[name])
    throw new Error(`unknown fault scenario ${name}; known: ${FAULT_SCENARIO_NAMES.join(', ')}`);
  if (!Number.isInteger(payoutCount) || payoutCount < 5)
    throw new Error('payoutCount must be an integer >= 5');
  if (!Number.isInteger(nodeCount) || nodeCount < 3 || nodeCount % 2 === 0)
    throw new Error('nodeCount must be an odd integer >= 3 (quorum math)');
  return SCENARIOS[name](new Sim({ seed, payoutCount, nodeCount }));
}

export function runFaultSuite({ seed = 'aegis-1', payoutCount = 20, nodeCount = 5,
  scenarios = FAULT_SCENARIO_NAMES } = {}) {
  const results = scenarios.map(name =>
    runFaultScenario(name, { seed: `${seed}/${name}`, payoutCount, nodeCount }));
  const recovered = results.filter(r => r.metrics.recovered);
  const totals = {
    scenarios: results.length,
    recoveredScenarios: recovered.length,
    heldScenarios: results.length - recovered.length,
    payoutCount: results.reduce((s, r) => s + r.metrics.payoutCount, 0),
    settledCount: results.reduce((s, r) => s + r.metrics.settledCount, 0),
    duplicateSettlements: results.reduce((s, r) => s + r.metrics.duplicateSettlements, 0),
    duplicateAttempts: results.reduce((s, r) => s + r.metrics.duplicateAttempts, 0),
    lostCount: results.reduce((s, r) => s + r.metrics.lostCount, 0),
    consistencyViolations: results.reduce((s, r) => s + r.metrics.consistencyViolations, 0),
    meanRecoveryTimeMs: recovered.length
      ? Math.round(recovered.reduce((s, r) => s + r.metrics.recoveryTimeMs, 0) / recovered.length)
      : null,
    maxRecoveryTimeMs: recovered.length
      ? Math.max(...recovered.map(r => r.metrics.recoveryTimeMs)) : null,
  };
  totals.duplicateRate = totals.payoutCount ? totals.duplicateSettlements / totals.payoutCount : 0;
  totals.lostRate = totals.payoutCount ? totals.lostCount / totals.payoutCount : 0;
  return { simulated: true, seed, results, totals,
    digest: sha256Hex(canonicalJson({ seed, totals,
      digests: results.map(r => r.digest) })) };
}

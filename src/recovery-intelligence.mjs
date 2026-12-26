// Feature B — Recovery Intelligence: failover safety for a replicated
// payout/reservation cluster (one primary, N standbys).
//
// Design rules, in the same fail-closed spirit as recovery-machine.mjs:
//  * NEVER promote an unsafe standby. Every doubt — no quorum, primary
//    not provably fenced, stale/divergent replica, stale evidence,
//    unresolved unknown reservations, a second live primary — is a
//    HOLD with named blockers, never a best-effort promotion.
//  * Split-brain prevention is fencing, not hope: promotion requires a
//    monotonic fencing token strictly above the old primary's epoch,
//    acknowledged by a quorum. Writes carrying a stale token are
//    rejected by FencingAuthority even if the old primary is alive.
//  * A reservation that may still settle (submitted / UNKNOWN) is never
//    reclaimed or reissued on lease expiry alone; only ledger
//    reconciliation can resolve it. Expiry only reclaims reservations
//    proven never-submitted.
//  * Every decision carries hash-chained evidence (chain.mjs) that a
//    standalone verifier can re-check without trusting this process.
//
// Pure and deterministic: all time is injected (nowMs), no I/O, no
// randomness, no custody, no signing, no submission. This module only
// DECIDES and EXPLAINS; an operator/orchestrator executes the plan.
import { appendEntry, verifyChain, canonicalJson, sha256Hex } from './chain.mjs';

export const FAILOVER_VERDICTS = ['PROMOTE', 'HOLD', 'NO_SAFE_STANDBY'];
export const RESERVATION_CLASSES = [
  'active', 'expired_reclaimable', 'expired_unknown_may_settle',
  'settled', 'released', 'duplicate_conflict', 'malformed',
];

const isInt = v => Number.isInteger(v);
const isFiniteNum = v => typeof v === 'number' && Number.isFinite(v);
const quorumSize = voters => Math.floor(voters / 2) + 1;

// ---------------------------------------------------------------------------
// Fencing: monotonic tokens. The authority is the single source of truth a
// writer must present; once a higher token exists, every older token is
// dead forever, including after snapshot/restore (restore never goes back).
// ---------------------------------------------------------------------------
function validFencedMap(fenced) {
  return fenced !== null && typeof fenced === 'object' && !Array.isArray(fenced)
    && Object.entries(fenced).every(([id, token]) =>
      typeof id === 'string' && id.length > 0 && isInt(token) && token > 0);
}
function validHolder(holder, highestToken, fenced) {
  if (holder === null || holder === undefined) return true;
  return typeof holder === 'object' && !Array.isArray(holder)
    && typeof holder.nodeId === 'string' && holder.nodeId.length > 0
    && holder.token === highestToken
    && !(fenced[holder.nodeId] !== undefined
      && holder.token < fenced[holder.nodeId]);
}

export class FencingAuthority {
  constructor({ highestToken = 0, fenced = {}, holder = null } = {}) {
    if (!isInt(highestToken) || highestToken < 0)
      throw new Error('FencingAuthority: highestToken must be a non-negative integer');
    if (!validFencedMap(fenced))
      throw new Error('FencingAuthority: fenced must map nodeId -> positive integer token');
    if (!validHolder(holder, highestToken, fenced))
      throw new Error('FencingAuthority: holder must carry highestToken and not be fenced out');
    this.highestToken = highestToken;
    this.fenced = { ...fenced }; // nodeId -> token at/above which it is fenced out
    this.holder = holder ? { nodeId: holder.nodeId, token: holder.token } : null;
  }
  // Issue the next token to a (candidate) primary. Strictly increasing.
  issue(nodeId) {
    if (!nodeId || typeof nodeId !== 'string') throw new Error('issue: nodeId required');
    const token = ++this.highestToken;
    this.holder = { nodeId, token };
    return token;
  }
  // Fence a node out at a fresh token: it can never write again with any
  // token it currently holds. Returns the fencing token.
  fence(nodeId) {
    if (!nodeId || typeof nodeId !== 'string') throw new Error('fence: nodeId required');
    const token = ++this.highestToken;
    this.fenced[nodeId] = token;
    if (this.holder?.nodeId === nodeId) this.holder = null;
    return token;
  }
  // Adopt a promoted standby as holder at the CURRENT highest token
  // (the fencing epoch it was promoted at). Refuses stale tokens,
  // fenced nodes, and replacing a live different holder.
  adoptHolder(nodeId, token) {
    if (!nodeId || typeof nodeId !== 'string' || !isInt(token))
      return { ok: false, reason: 'adoptHolder requires nodeId + integer token' };
    if (token !== this.highestToken)
      return { ok: false, reason: `token ${token} is not the current epoch ${this.highestToken}` };
    if (this.isFenced(nodeId, token))
      return { ok: false, reason: `node ${nodeId} is fenced at ${this.fenced[nodeId]}` };
    if (this.holder && this.holder.nodeId !== nodeId && this.holder.token === token)
      return { ok: false, reason: `holder is already ${this.holder.nodeId} at this epoch` };
    this.holder = { nodeId, token };
    return { ok: true, nodeId, token };
  }
  // Advance the epoch without fencing a named node (no primary to
  // fence): the next holder's token is strictly above all prior.
  advanceEpoch() { return ++this.highestToken; }
  async currentToken() { return this.highestToken; }
  isFenced(nodeId, token) {
    const at = this.fenced[nodeId];
    return at != null && (!isInt(token) || token < at);
  }
  // A write is accepted only from the current holder carrying the current
  // highest token. Stale-primary writes (old token, fenced node, wrong
  // holder) are rejected — this is what makes split-brain writes harmless.
  validateWrite({ nodeId, token } = {}) {
    if (!nodeId || !isInt(token))
      return { ok: false, reason: 'write requires nodeId + integer fencing token' };
    if (this.isFenced(nodeId, token))
      return { ok: false, reason: `node ${nodeId} fenced at token ${this.fenced[nodeId]}; token ${token} is dead` };
    if (!this.holder) return { ok: false, reason: 'no current token holder; failover not completed' };
    if (this.holder.nodeId !== nodeId)
      return { ok: false, reason: `token holder is ${this.holder.nodeId}, not ${nodeId} (stale primary?)` };
    if (token !== this.highestToken)
      return { ok: false, reason: `stale fencing token ${token} < highest ${this.highestToken}` };
    return { ok: true, nodeId, token };
  }
  snapshot() {
    return { highestToken: this.highestToken, fenced: { ...this.fenced },
      holder: this.holder ? { ...this.holder } : null };
  }
  // Restore is monotonic in STATE, not only in token: a snapshot older
  // than live state is refused, an equal-token snapshot that would
  // unfence a node or change the holder is refused (that was a real
  // resurrection path: same highestToken, fenced={} , holder=old
  // primary), and a newer snapshot is merged so fencing facts are
  // never lost (per-node max). A restarted authority can therefore
  // never resurrect a dead token or a fenced writer.
  restore(snap) {
    if (!snap || typeof snap !== 'object' || Array.isArray(snap)
        || !isInt(snap.highestToken) || snap.highestToken < 0
        || !validFencedMap(snap.fenced ?? {})
        || !validHolder(snap.holder ?? null, snap.highestToken, snap.fenced ?? {}))
      return { ok: false, reason: 'malformed fencing snapshot' };
    if (snap.highestToken < this.highestToken)
      return { ok: false, reason: `snapshot token ${snap.highestToken} < live ${this.highestToken}; refusing to go backwards` };
    const snapFenced = snap.fenced ?? {};
    for (const [id, token] of Object.entries(this.fenced))
      if ((snapFenced[id] ?? 0) < token && snap.highestToken === this.highestToken)
        return { ok: false,
          reason: `equal-token snapshot would unfence ${id} (live fenced at ${token}); refusing resurrection` };
    if (snap.highestToken === this.highestToken) {
      const liveHolder = this.holder?.nodeId ?? null;
      const snapHolder = snap.holder?.nodeId ?? null;
      if (liveHolder !== snapHolder)
        return { ok: false,
          reason: `equal-token snapshot changes holder ${liveHolder} -> ${snapHolder}; refusing ambiguous restore` };
    }
    const merged = { ...snapFenced };
    for (const [id, token] of Object.entries(this.fenced))
      merged[id] = Math.max(merged[id] ?? 0, token);
    this.highestToken = snap.highestToken;
    this.fenced = merged;
    this.holder = snap.holder
      ? { nodeId: snap.holder.nodeId, token: snap.holder.token } : null;
    if (this.holder && this.isFenced(this.holder.nodeId, this.holder.token))
      this.holder = null;
    return { ok: true, highestToken: this.highestToken };
  }
}

// ---------------------------------------------------------------------------
// Stale reservations. Input records (guard.mjs-shaped, all optional but id):
// { id|reservationId, idempotencyKey, status, ownerNodeId, epoch,
//   reservedAtMs, expiresAtMs, submitted, hash }
// Ledger evidence: { checkedAtMs, settledKeys:Set|array, settledHashes }
// A submitted/unknown reservation is NEVER reclaimable on expiry alone.
// ---------------------------------------------------------------------------
export function analyzeStaleReservations(reservations = [], {
  nowMs = Date.now(), fencedNodeIds = [], ledgerEvidence = null,
} = {}) {
  if (!Array.isArray(reservations))
    return { rows: [{ id: null, idempotencyKey: null, ownerNodeId: null,
        status: null, class: 'malformed', reclaimable: false,
        blocksFailover: true,
        detail: 'reservations is not an array; fail-closed, manual review' }],
      summary: { malformed: 1 }, reclaimableIds: [], blockingIds: [null] };
  const fenced = new Set(Array.isArray(fencedNodeIds) ? fencedNodeIds : []);
  const settledKeys = new Set(ledgerEvidence?.settledKeys ?? []);
  const settledHashes = new Set(ledgerEvidence?.settledHashes ?? []);
  const byKey = new Map();
  for (const r of reservations) {
    const k = r?.idempotencyKey;
    if (k) { if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(r); }
  }
  const rows = reservations.map(r => {
    const id = r?.id ?? r?.reservationId ?? null;
    const base = { id, idempotencyKey: r?.idempotencyKey ?? null,
      ownerNodeId: r?.ownerNodeId ?? null, status: r?.status ?? null };
    if (!id || !isFiniteNum(r.expiresAtMs))
      return { ...base, class: 'malformed', reclaimable: false, blocksFailover: true,
        detail: 'reservation missing id or expiresAtMs; fail-closed, manual review' };
    if (r.status === 'settled' || settledKeys.has(r.idempotencyKey) || (r.hash && settledHashes.has(r.hash)))
      return { ...base, class: 'settled', reclaimable: false, blocksFailover: false,
        detail: 'settled on ledger; never reissue' };
    if (r.status === 'released')
      return { ...base, class: 'released', reclaimable: false, blocksFailover: false,
        detail: 'released by owner; key is free under a fresh reservation' };
    const dupes = (byKey.get(r.idempotencyKey) ?? [])
      .filter(o => o !== r && !['released', 'settled'].includes(o.status));
    if (r.idempotencyKey && dupes.length)
      return { ...base, class: 'duplicate_conflict', reclaimable: false, blocksFailover: true,
        detail: `idempotency key ${r.idempotencyKey} held by ${dupes.length + 1} live reservations; resolve one-to-one before failover` };
    const expired = r.expiresAtMs <= nowMs;
    const maySettle = r.submitted === true || r.status === 'unknown' || r.status === 'submitted';
    if (!expired)
      return { ...base, class: 'active', reclaimable: false,
        // An active lease owned by a fenced/dead primary still blocks until
        // it expires or is reconciled — the owner may have submitted.
        blocksFailover: maySettle || fenced.has(r.ownerNodeId),
        detail: maySettle ? 'active and submitted/unknown; may still settle'
          : 'active lease; wait for expiry or owner release' };
    if (maySettle)
      return { ...base, class: 'expired_unknown_may_settle', reclaimable: false, blocksFailover: true,
        detail: 'lease expired but submission outcome unknown; expiry does NOT prove non-settlement — reconcile against ledger, never blind-reissue' };
    return { ...base, class: 'expired_reclaimable', reclaimable: true, blocksFailover: false,
      detail: fenced.has(r.ownerNodeId)
        ? 'expired, never submitted, owner fenced; safe to reclaim'
        : 'expired and never submitted; safe to reclaim' };
  });
  const summary = {};
  for (const r of rows) summary[r.class] = (summary[r.class] || 0) + 1;
  return { rows, summary,
    reclaimableIds: rows.filter(r => r.reclaimable).map(r => r.id),
    blockingIds: rows.filter(r => r.blocksFailover).map(r => r.id) };
}

// ---------------------------------------------------------------------------
// Post-failover reconciliation: one-to-one matching of reservations/intents
// against ledger payments. Unknown is never reissued; only PROVEN-missing
// (fresh ledger scan, no payment, reservation expired/released) is eligible.
// expected: [{ idempotencyKey, destination, asset, amount, hash? }]
// ledgerPayments: [{ idempotencyKey?, hash, destination, asset, amount, successful }]
// ---------------------------------------------------------------------------
export function reconcileAfterFailover(expected = [], ledgerPayments = [], {
  nowMs = Date.now(), ledgerCheckedAtMs = null, maxLedgerAgeMs = 60000,
  reservations = [],
} = {}) {
  const ledgerFresh = isFiniteNum(ledgerCheckedAtMs)
    && ledgerCheckedAtMs <= nowMs && nowMs - ledgerCheckedAtMs <= maxLedgerAgeMs;
  if (!Array.isArray(expected) || !Array.isArray(ledgerPayments)
      || !Array.isArray(reservations))
    return { rows: [], summary: { unknown: 1 }, ledgerFresh: false,
      reissueEligibleKeys: [],
      violations: [{ type: 'malformed_reconciliation_input',
        detail: 'expected/ledgerPayments/reservations must be arrays; refusing to classify or reissue' }] };
  // Only an explicit successful===true is settlement evidence. A
  // payment record with a missing/unknown success flag is ambiguous:
  // it must neither prove settlement nor prove absence (reissue).
  const successful = ledgerPayments.filter(p => p?.successful === true);
  const ambiguous = ledgerPayments.filter(p => p
    && p.successful !== true && p.successful !== false);
  const ambiguousKeys = new Set(ambiguous.map(p => p.idempotencyKey).filter(Boolean));
  const ambiguousHashes = new Set(ambiguous.map(p => p.hash).filter(Boolean));
  const byKey = new Map(), byHash = new Map();
  for (const p of successful) {
    if (p.idempotencyKey) { if (!byKey.has(p.idempotencyKey)) byKey.set(p.idempotencyKey, []); byKey.get(p.idempotencyKey).push(p); }
    if (p.hash) byHash.set(p.hash, p);
  }
  const resByKey = new Map(reservations.map(r => [r.idempotencyKey, r]));
  const consumed = new Set();
  const rows = expected.map(e => {
    const matches = (byKey.get(e.idempotencyKey) ?? [])
      .concat(e.hash && byHash.has(e.hash) && byHash.get(e.hash).idempotencyKey !== e.idempotencyKey
        ? [byHash.get(e.hash)] : []);
    const fresh = matches.filter(p => !consumed.has(p));
    if (matches.length > 1)
      return { idempotencyKey: e.idempotencyKey, status: 'duplicate', action: 'escalate_never_reissue',
        hashes: matches.map(p => p.hash ?? null),
        detail: `${matches.length} successful ledger payments for one intent; possible double-pay, manual review` };
    if (fresh.length === 1) {
      consumed.add(fresh[0]);
      return { idempotencyKey: e.idempotencyKey, status: 'settled', action: 'none',
        hash: fresh[0].hash ?? null, detail: 'exactly one ledger payment; settled, never reissue' };
    }
    if (matches.length === 1) // the one payment was consumed by an earlier identical intent
      return { idempotencyKey: e.idempotencyKey, status: 'duplicate', action: 'escalate_never_reissue',
        hashes: matches.map(p => p.hash ?? null),
        detail: 'ledger payment already consumed one-to-one by an earlier identical intent' };
    if (ambiguousKeys.has(e.idempotencyKey)
        || (e.hash && ambiguousHashes.has(e.hash)))
      return { idempotencyKey: e.idempotencyKey, status: 'unknown',
        action: 'hold_ambiguous_ledger_evidence',
        detail: 'a ledger payment matches but its success flag is missing/unknown; neither settled nor proven-missing — never reissue on ambiguous evidence' };
    const res = resByKey.get(e.idempotencyKey);
    const maySettle = res?.submitted === true || ['unknown', 'submitted'].includes(res?.status);
    if (!ledgerFresh)
      return { idempotencyKey: e.idempotencyKey, status: 'unknown', action: 'hold_recheck_ledger',
        detail: 'no ledger payment seen but ledger evidence is stale/missing; unknown is not missing' };
    if (maySettle && !(res.expiresAtMs <= nowMs))
      return { idempotencyKey: e.idempotencyKey, status: 'unknown', action: 'hold_until_lease_expiry_and_recheck',
        detail: 'submitted/unknown and lease still active; may still settle' };
    if (maySettle)
      return { idempotencyKey: e.idempotencyKey, status: 'unknown', action: 'escalate_never_blind_reissue',
        detail: 'submitted/unknown, lease expired, no payment in fresh ledger scan; escalate — reissue only on operator decision with this evidence' };
    return { idempotencyKey: e.idempotencyKey, status: 'missing_proven', action: 'reissue_eligible_once',
      detail: 'fresh ledger scan shows no payment and reservation was never submitted; eligible for exactly one reissue under a fresh reservation + fencing token' };
  });
  const summary = {};
  for (const r of rows) summary[r.status] = (summary[r.status] || 0) + 1;
  return { rows, summary, ledgerFresh,
    reissueEligibleKeys: rows.filter(r => r.action === 'reissue_eligible_once').map(r => r.idempotencyKey),
    violations: rows.filter(r => r.status === 'duplicate')
      .map(r => ({ type: 'duplicate_settlement', idempotencyKey: r.idempotencyKey, hashes: r.hashes })) };
}

// ---------------------------------------------------------------------------
// Failover safety assessment.
// cluster: {
//   fetchedAtMs,                       // when this snapshot was observed
//   committedLsn,                      // highest LSN known committed (quorum)
//   committedLogDigest?,               // digest of log prefix at committedLsn
//   highestSeenEpoch,                  // highest epoch any node has observed
//   nodes: [{ id, role:'primary'|'standby', epoch, appliedLsn,
//             reachable, voter=true, lastHeartbeatMs, clockOffsetMs,
//             fenced?, divergent?, logDigestAtCommittedLsn?,
//             leaseExpiresAtMs? }],
//   fencing: { primaryId, token, acknowledgedBy:[nodeIds], issuedAtMs } | null,
//   reservations: [...],               // as analyzeStaleReservations
//   ledgerEvidence: { checkedAtMs, settledKeys, settledHashes } | null,
// }
// opts: { nowMs, maxSnapshotAgeMs, maxHeartbeatAgeMs, maxClockSkewMs,
//         maxLagLsn=0, requireFencing=true }
// ---------------------------------------------------------------------------
export function assessFailoverSafety(cluster = {}, {
  nowMs = Date.now(), maxSnapshotAgeMs = 30000, maxHeartbeatAgeMs = 15000,
  maxClockSkewMs = 5000, maxLagLsn = 0,
} = {}) {
  const blockers = [];   // cluster-level: block ANY promotion
  const warnings = [];
  const nodes = Array.isArray(cluster.nodes) ? cluster.nodes : [];
  // Identity first: duplicated node records must not inflate the voter
  // count, the reachable count, or fencing acks. Quorum is over
  // DISTINCT node ids; duplicates/missing ids block promotion outright.
  const idCounts = new Map();
  for (const n of nodes)
    if (typeof n?.id === 'string' && n.id)
      idCounts.set(n.id, (idCounts.get(n.id) || 0) + 1);
  const duplicateIds = [...idCounts].filter(([, c]) => c > 1).map(([id]) => id);
  const missingIdCount = nodes.filter(n => typeof n?.id !== 'string' || !n.id).length;
  const voters = nodes.filter(n => n.voter !== false);
  const distinctVoterIds = new Set(voters.map(n => n.id).filter(Boolean));
  const reachableVoterIds = new Set(
    voters.filter(n => n.reachable === true).map(n => n.id).filter(Boolean));
  const reachableVoters = [...reachableVoterIds];
  const quorum = quorumSize(Math.max(distinctVoterIds.size, 1));
  const primaries = nodes.filter(n => n.role === 'primary');
  const primary = primaries[0] ?? null;
  const committedLsn = cluster.committedLsn;
  const highestSeenEpoch = isInt(cluster.highestSeenEpoch)
    ? cluster.highestSeenEpoch
    : Math.max(0, ...nodes.map(n => (isInt(n.epoch) ? n.epoch : 0)));

  if (!nodes.length) blockers.push({ code: 'EMPTY_CLUSTER', detail: 'no nodes in snapshot' });
  if (duplicateIds.length)
    blockers.push({ code: 'DUPLICATE_NODE_ID',
      detail: `node id(s) appear more than once (${duplicateIds.join(', ')}); quorum/ack counting over duplicated records is unsafe — re-observe with distinct identities` });
  if (missingIdCount)
    blockers.push({ code: 'NODE_ID_MISSING',
      detail: `${missingIdCount} node record(s) carry no id; identity cannot be proven` });
  if (!isFiniteNum(cluster.fetchedAtMs) || cluster.fetchedAtMs > nowMs
      || nowMs - cluster.fetchedAtMs > maxSnapshotAgeMs)
    blockers.push({ code: 'SNAPSHOT_STALE', detail: 'cluster snapshot missing, future-dated, or stale; re-observe before deciding' });
  if (!isInt(committedLsn) || committedLsn < 0)
    blockers.push({ code: 'COMMITTED_LSN_UNKNOWN', detail: 'committedLsn unknown; cannot prove a standby holds every committed entry' });
  if (reachableVoters.length < quorum)
    blockers.push({ code: 'NO_QUORUM', detail: `reachable distinct voters ${reachableVoters.length}/${distinctVoterIds.size} < quorum ${quorum}; promoting from a minority partition risks split-brain` });
  if (primaries.length > 1)
    blockers.push({ code: 'MULTIPLE_PRIMARIES', detail: `${primaries.length} nodes claim primary (${primaries.map(p => p.id).join(', ')}); split-brain already present — fence all but one first` });

  // Fencing proof: token above old primary epoch, quorum-acknowledged.
  const fencing = cluster.fencing ?? null;
  const fencingAcks = new Set(
    Array.isArray(fencing?.acknowledgedBy) ? fencing.acknowledgedBy : []);
  // Acks count only from DISTINCT, REACHABLE voters: an ack attributed
  // to an unreachable/ghost/duplicated node proves nothing now.
  const quorumAcked = [...fencingAcks]
    .filter(id => reachableVoterIds.has(id)).length >= quorum;
  const primaryEpoch = isInt(primary?.epoch) ? primary.epoch : highestSeenEpoch;
  const fencingValid = !!fencing && isInt(fencing.token)
    && fencing.token > primaryEpoch && fencing.token > highestSeenEpoch
    && quorumAcked
    && (!primary || fencing.primaryId === primary.id);
  const primaryHeartbeatFuture = !!primary
    && isFiniteNum(primary.lastHeartbeatMs) && primary.lastHeartbeatMs > nowMs;
  if (primaryHeartbeatFuture)
    blockers.push({ code: 'PRIMARY_HEARTBEAT_FUTURE',
      detail: 'primary heartbeat is future-dated; clock/evidence cannot be trusted for lease or liveness math' });
  const primaryAlive = !!primary && primary.reachable === true
    && isFiniteNum(primary.lastHeartbeatMs)
    && primary.lastHeartbeatMs <= nowMs
    && nowMs - primary.lastHeartbeatMs <= maxHeartbeatAgeMs
    && primary.fenced !== true;
  if (primaryAlive && !fencingValid)
    blockers.push({ code: 'PRIMARY_ALIVE_UNFENCED', detail: `primary ${primary.id} heartbeat fresh and not provably fenced; promoting now creates two writers` });
  if (!fencingValid)
    blockers.push({ code: 'FENCING_UNPROVEN', detail: fencing
      ? `fencing token/acks insufficient (token=${fencing.token}, primaryEpoch=${primaryEpoch}, highestSeenEpoch=${highestSeenEpoch}, quorumAcked=${quorumAcked}); need token > both epochs, quorum-acknowledged`
      : 'no fencing proof; fence the old primary and collect quorum acks before promotion' });
  if (primary && isFiniteNum(primary.leaseExpiresAtMs) && primary.leaseExpiresAtMs > nowMs && !fencingValid)
    blockers.push({ code: 'PRIMARY_LEASE_ACTIVE', detail: `primary lease runs until ${primary.leaseExpiresAtMs}; wait for expiry AND fencing` });

  // Reservations that may still settle block promotion unless reconciled.
  const stale = analyzeStaleReservations(cluster.reservations ?? [], {
    nowMs,
    fencedNodeIds: nodes.filter(n => n.fenced === true).map(n => n.id),
    ledgerEvidence: cluster.ledgerEvidence ?? null,
  });
  if (stale.blockingIds.length)
    blockers.push({ code: 'UNRESOLVED_RESERVATIONS',
      detail: `${stale.blockingIds.length} reservation(s) may still settle or conflict (${stale.blockingIds.join(', ')}); reconcile against ledger first`,
      reservationIds: stale.blockingIds });

  // Per-candidate safety. A candidate is promotable only with ZERO blockers.
  const candidates = nodes.filter(n => n.role !== 'primary').map(n => {
    const b = [];
    if (n.reachable !== true) b.push({ code: 'UNREACHABLE', detail: 'standby not reachable' });
    if (n.fenced === true) b.push({ code: 'FENCED', detail: 'standby is fenced out' });
    if (!isFiniteNum(n.lastHeartbeatMs) || nowMs - n.lastHeartbeatMs > maxHeartbeatAgeMs || n.lastHeartbeatMs > nowMs)
      b.push({ code: 'HEARTBEAT_STALE', detail: 'standby heartbeat missing/stale/future-dated' });
    if (!isFiniteNum(n.clockOffsetMs) || Math.abs(n.clockOffsetMs) > maxClockSkewMs)
      b.push({ code: 'CLOCK_SKEW', detail: `clock offset ${n.clockOffsetMs} unknown or beyond ±${maxClockSkewMs}ms; lease math unsafe` });
    if (!isInt(n.appliedLsn))
      b.push({ code: 'APPLIED_LSN_UNKNOWN', detail: 'appliedLsn unknown; cannot prove replica completeness' });
    else if (isInt(committedLsn) && n.appliedLsn < committedLsn - maxLagLsn)
      b.push({ code: 'STALE_REPLICA', detail: `appliedLsn ${n.appliedLsn} < committedLsn ${committedLsn} (allowed lag ${maxLagLsn}); promoting loses committed entries` });
    else if (isInt(committedLsn) && n.appliedLsn > committedLsn)
      b.push({ code: 'AHEAD_OF_COMMITTED', detail: `appliedLsn ${n.appliedLsn} > committedLsn ${committedLsn}; uncommitted/divergent tail is unproven — never promote an unproven history` });
    if (n.divergent === true)
      b.push({ code: 'DIVERGENT_LOG', detail: 'standby log diverged from committed history (fork); never promote a fork' });
    if (cluster.committedLogDigest && n.logDigestAtCommittedLsn
        && n.logDigestAtCommittedLsn !== cluster.committedLogDigest)
      b.push({ code: 'LOG_DIGEST_MISMATCH', detail: 'log digest at committedLsn != committed digest; replica history differs' });
    if (cluster.committedLogDigest && !n.logDigestAtCommittedLsn)
      b.push({ code: 'LOG_DIGEST_UNPROVEN', detail: 'committed digest known but standby did not prove its prefix digest' });
    if (isInt(n.epoch) && n.epoch < highestSeenEpoch)
      warnings.push({ code: 'CANDIDATE_EPOCH_BEHIND', nodeId: n.id,
        detail: `standby epoch ${n.epoch} < highest seen ${highestSeenEpoch}; promotion must jump to fencing token epoch` });
    const lagLsn = isInt(n.appliedLsn) && isInt(committedLsn) ? committedLsn - n.appliedLsn : null;
    return { nodeId: n.id, safe: b.length === 0, blockers: b,
      appliedLsn: n.appliedLsn ?? null, lagLsn,
      heartbeatAgeMs: isFiniteNum(n.lastHeartbeatMs) ? nowMs - n.lastHeartbeatMs : null };
  });
  // Deterministic ranking: safest first, then most applied, freshest, id.
  const ranked = [...candidates].sort((a, b2) =>
    (a.blockers.length - b2.blockers.length)
    || ((b2.appliedLsn ?? -1) - (a.appliedLsn ?? -1))
    || ((a.heartbeatAgeMs ?? Infinity) - (b2.heartbeatAgeMs ?? Infinity))
    || String(a.nodeId).localeCompare(String(b2.nodeId)));
  const safe = ranked.filter(c => c.safe);
  const promotable = blockers.length === 0 && safe.length > 0;
  const verdict = promotable ? 'PROMOTE'
    : (candidates.length && safe.length === 0 && blockers.length === 0 ? 'NO_SAFE_STANDBY' : 'HOLD');
  return {
    verdict, promotable,
    // The ONLY node that may be promoted, and only when verdict=PROMOTE.
    promoteNodeId: promotable ? safe[0].nodeId : null,
    newEpoch: promotable ? fencing.token : null,
    fencingToken: fencingValid ? fencing.token : null,
    quorum: { voters: distinctVoterIds.size, reachable: reachableVoters.length, needed: quorum,
      ok: reachableVoters.length >= quorum && duplicateIds.length === 0
        && missingIdCount === 0 },
    primaryId: primary?.id ?? null, primaryAlive, fencingValid,
    committedLsn: committedLsn ?? null, highestSeenEpoch,
    blockers, warnings, candidates: ranked,
    reservations: stale, assessedAtMs: nowMs,
    detail: promotable
      ? `promote ${safe[0].nodeId} at epoch ${fencing.token}: quorum held, old primary fenced, replica complete, no unresolved reservations`
      : 'HOLD: do not promote any standby until every blocker clears; an unsafe promotion is worse than downtime',
  };
}

// Ordered execution plan. When unsafe, the plan contains NO promote step —
// only hold/fence/reconcile/escalate steps, so executing it top-to-bottom
// can never create a second writer.
export function planFailover(cluster = {}, opts = {}) {
  const a = assessFailoverSafety(cluster, opts);
  const steps = [];
  const codes = new Set(a.blockers.map(b => b.code));
  if (codes.has('SNAPSHOT_STALE') || codes.has('COMMITTED_LSN_UNKNOWN'))
    steps.push({ step: 'reobserve_cluster', detail: 'fresh snapshot + committedLsn from quorum before any decision' });
  if (codes.has('NO_QUORUM'))
    steps.push({ step: 'restore_quorum', detail: 'heal partition / restore voters; never promote from a minority' });
  if (codes.has('MULTIPLE_PRIMARIES') || codes.has('PRIMARY_ALIVE_UNFENCED')
      || codes.has('FENCING_UNPROVEN') || codes.has('PRIMARY_LEASE_ACTIVE'))
    steps.push({ step: 'fence_old_primary', detail: 'issue fencing token above highest epoch, collect quorum acks, confirm old primary rejects writes' });
  if (codes.has('UNRESOLVED_RESERVATIONS'))
    steps.push({ step: 'reconcile_reservations', detail: 'resolve unknown/submitted reservations against fresh ledger evidence; reclaim only expired never-submitted leases',
      reclaimableIds: a.reservations.reclaimableIds });
  if (a.verdict === 'NO_SAFE_STANDBY')
    steps.push({ step: 'repair_or_replace_standby', detail: 'no standby is complete/non-divergent; resync a replica to committedLsn, then re-assess' });
  if (a.promotable) {
    steps.push({ step: 'promote', nodeId: a.promoteNodeId, epoch: a.newEpoch,
      fencingToken: a.fencingToken, detail: 'promote only this node, only at this epoch/token' });
    steps.push({ step: 'verify_single_writer', detail: 'probe old primary: its writes must be rejected by fencing; confirm exactly one holder' });
    steps.push({ step: 'reconcile_after_promotion', detail: 'one-to-one ledger reconciliation before any reissue; unknown stays held' });
  } else {
    steps.push({ step: 'hold_and_escalate', detail: 'keep serving read-only / paused; escalate with this evidence instead of promoting unsafely' });
  }
  return { verdict: a.verdict, promotable: a.promotable,
    promoteNodeId: a.promoteNodeId, newEpoch: a.newEpoch, steps, assessment: a };
}

// ---------------------------------------------------------------------------
// Evidence bundle: hash-chained decision record, standalone-verifiable.
// ---------------------------------------------------------------------------
export function buildRecoveryEvidence(assessment, { nowMs = Date.now(), context = {} } = {}) {
  let chain = [];
  chain = appendEntry(chain, { type: 'failover_assessment', atMs: nowMs, payload: {
    verdict: assessment.verdict, promoteNodeId: assessment.promoteNodeId,
    newEpoch: assessment.newEpoch, primaryId: assessment.primaryId,
    committedLsn: assessment.committedLsn, quorum: assessment.quorum,
    blockerCodes: assessment.blockers.map(b => b.code),
    candidates: assessment.candidates.map(c => ({ nodeId: c.nodeId, safe: c.safe,
      blockerCodes: c.blockers.map(b => b.code), appliedLsn: c.appliedLsn })),
    reservationSummary: assessment.reservations.summary,
    contextDigest: sha256Hex(canonicalJson(context)),
  } });
  const head = chain[chain.length - 1].hash;
  return { format: 'stellar-aegis/recovery-evidence/v1', createdAtMs: nowMs,
    verdict: assessment.verdict, promoteNodeId: assessment.promoteNodeId,
    chain, head, digest: sha256Hex(canonicalJson({ head, verdict: assessment.verdict,
      promoteNodeId: assessment.promoteNodeId, createdAtMs: nowMs })) };
}
export function verifyRecoveryEvidence(bundle) {
  if (!bundle || bundle.format !== 'stellar-aegis/recovery-evidence/v1')
    return { ok: false, errors: ['not a recovery-evidence/v1 bundle'] };
  const v = verifyChain(bundle.chain ?? [], { nowMs: Number.MAX_SAFE_INTEGER,
    expectedHead: bundle.head ?? null });
  const errors = [...v.errors];
  const entry = bundle.chain?.[0];
  if (entry && (entry.payload.verdict !== bundle.verdict
      || entry.payload.promoteNodeId !== bundle.promoteNodeId))
    errors.push('bundle verdict/promoteNodeId != chained assessment (tampered summary)');
  const wantDigest = sha256Hex(canonicalJson({ head: bundle.head,
    verdict: bundle.verdict, promoteNodeId: bundle.promoteNodeId,
    createdAtMs: bundle.createdAtMs }));
  if (bundle.digest !== wantDigest) errors.push('bundle digest mismatch (tampered)');
  return { ok: errors.length === 0, errors, head: v.head };
}

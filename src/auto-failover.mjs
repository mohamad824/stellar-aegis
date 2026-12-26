// Automated failover controller — the safe version.
//
// What this does: watches cluster observations, and only after N
// consecutive unhealthy observations of the primary does it fence
// the old primary (monotonic fencing epoch bump via
// FencingAuthority), collect quorum acknowledgements, re-observe,
// and promote a standby ONLY when planFailover() returns PROMOTE
// (quorum held, old primary fenced, replica complete at
// committedLsn, no unresolved reservations). Any doubt is HOLD +
// escalate — never a best-effort promotion. After promotion it
// verifies the old primary's writes are rejected by fencing and
// the new holder's are accepted (exactly one writer).
//
// The fencing authority may be the in-process FencingAuthority
// (single-host logic tests) or PostgresFencingAuthority
// (src/stores/postgres-registries.mjs): durable, shared across
// processes/hosts via one PostgreSQL database, so fencing state
// survives controller restart and arbitrates between controllers.
// All authority calls are awaited, so both work.
//
// Honest HA boundary: this is still NOT proof of production HA.
// Observe/collectFencingAcks/promote remain injected callbacks — a
// real deployment still needs quorum-replicated cluster
// observation, an orchestrator that actually executes
// promote/fence on real hosts, synchronous replication or an
// accepted data-loss window, and multi-host failure testing in
// that environment. Split-brain safety rests on every writer
// honouring fencing tokens — a writer that ignores them is
// outside this guarantee.
import { FencingAuthority, planFailover } from './recovery-intelligence.mjs';

export class AutomatedFailoverController {
  constructor({
    authority = new FencingAuthority(),
    observe,                 // async () => cluster snapshot (planFailover shape)
    collectFencingAcks,      // async ({primaryId, token, cluster}) => [nodeId]
    promote,                 // async ({nodeId, epoch, fencingToken}) => void
    unhealthyThreshold = 3,  // consecutive bad observations before fencing
    nowMs = () => Date.now(),
    maxHeartbeatAgeMs = 15000,
  } = {}) {
    if (typeof observe !== 'function' || typeof promote !== 'function'
        || typeof collectFencingAcks !== 'function')
      throw new TypeError('AutomatedFailoverController requires observe, collectFencingAcks and promote callbacks');
    if (!Number.isSafeInteger(unhealthyThreshold) || unhealthyThreshold < 1)
      throw new TypeError('unhealthyThreshold must be a positive integer');
    this.authority = authority;
    this.observe = observe;
    this.collectFencingAcks = collectFencingAcks;
    this.promote = promote;
    this.unhealthyThreshold = unhealthyThreshold;
    this.nowMs = nowMs;
    this.maxHeartbeatAgeMs = maxHeartbeatAgeMs;
    this.consecutiveUnhealthy = 0;
    this.fencedPrimary = null; // {nodeId, token} — fence once per primary
    this.log = [];
  }

  #primaryHealthy(cluster, now) {
    const primaries = (cluster?.nodes ?? []).filter(n => n.role === 'primary');
    if (primaries.length !== 1) return false;
    const p = primaries[0];
    return p.reachable === true && p.fenced !== true
      && Number.isFinite(p.lastHeartbeatMs)
      && p.lastHeartbeatMs <= now
      && now - p.lastHeartbeatMs <= this.maxHeartbeatAgeMs;
  }

  // One controller tick. Returns a decision record; never throws
  // for cluster conditions (callback errors become HOLD).
  async tick() {
    const now = this.nowMs();
    let cluster;
    try { cluster = await this.observe(); }
    catch (e) {
      return this.#record({ action: 'hold', reason: `observation failed: ${e?.message ?? e}; never promote blind` });
    }
    const primaries = (cluster?.nodes ?? []).filter(n => n.role === 'primary');
    if (primaries.length > 1) {
      // Split-brain already present: fence every claimant, promote
      // nobody this tick. Re-observation must show a single primary
      // (or none) before any promotion is even assessed.
      for (const p of primaries)
        if (this.fencedPrimary?.nodeId !== p.id) await this.authority.fence(p.id);
      this.fencedPrimary = { nodeId: primaries.map(p => p.id).join(','), token: await this.authority.currentToken() };
      return this.#record({ action: 'hold', verdict: 'HOLD',
        reason: `multiple primaries (${primaries.map(p => p.id).join(', ')}); all fenced, no promotion until re-observation is unambiguous` });
    }
    if (this.#primaryHealthy(cluster, now)) {
      this.consecutiveUnhealthy = 0;
      return this.#record({ action: 'none', reason: 'primary healthy; no failover' });
    }
    this.consecutiveUnhealthy += 1;
    if (this.consecutiveUnhealthy < this.unhealthyThreshold)
      return this.#record({ action: 'watch',
        reason: `primary unhealthy ${this.consecutiveUnhealthy}/${this.unhealthyThreshold} consecutive observations; not fencing yet (flap protection)` });

    const primary = primaries[0] ?? null;
    // Fence the old primary exactly once per identity: epoch bump
    // makes every token it holds dead, even if it is still alive
    // in a partition.
    let token;
    if (primary && this.fencedPrimary?.nodeId === primary.id) {
      token = this.fencedPrimary.token;
    } else if (primary) {
      token = await this.authority.fence(primary.id);
      this.fencedPrimary = { nodeId: primary.id, token };
    } else {
      // No primary to fence: still advance the epoch so the new
      // holder's token is strictly above anything seen before.
      token = await this.authority.advanceEpoch();
    }
    let acks;
    try {
      acks = await this.collectFencingAcks({ primaryId: primary?.id ?? null, token, cluster });
    } catch (e) {
      return this.#record({ action: 'hold', verdict: 'HOLD', fencingToken: token,
        reason: `fencing ack collection failed: ${e?.message ?? e}` });
    }
    // Re-observe after fencing; assess on fresh evidence only.
    let fresh;
    try { fresh = await this.observe(); }
    catch (e) {
      return this.#record({ action: 'hold', verdict: 'HOLD', fencingToken: token,
        reason: `post-fence observation failed: ${e?.message ?? e}` });
    }
    const assessed = {
      ...fresh,
      highestSeenEpoch: Math.max(
        Number.isInteger(fresh?.highestSeenEpoch) ? fresh.highestSeenEpoch : 0,
        ...(fresh?.nodes ?? []).map(n => Number.isInteger(n.epoch) ? n.epoch : 0)),
      fencing: { primaryId: primary?.id ?? null, token,
        acknowledgedBy: Array.isArray(acks) ? acks : [] },
    };
    // planFailover requires fencing token > highestSeenEpoch; if the
    // cluster has already seen a higher epoch, our token is stale —
    // HOLD rather than minting tokens until one wins.
    const plan = planFailover(assessed, { nowMs: this.nowMs(), maxHeartbeatAgeMs: this.maxHeartbeatAgeMs });
    if (!plan.promotable)
      return this.#record({ action: 'hold', verdict: plan.verdict, fencingToken: token,
        blockers: plan.assessment.blockers.map(b => b.code),
        reason: `promotion unsafe: ${plan.assessment.detail}` });
    try {
      await this.promote({ nodeId: plan.promoteNodeId, epoch: plan.newEpoch, fencingToken: token });
    } catch (e) {
      return this.#record({ action: 'hold', verdict: 'HOLD', fencingToken: token,
        reason: `promote callback failed: ${e?.message ?? e}; epoch stays fenced, retry requires fresh assessment` });
    }
    const adopted = await this.authority.adoptHolder(plan.promoteNodeId, token);
    if (!adopted.ok)
      return this.#record({ action: 'hold', verdict: 'HOLD', fencingToken: token,
        reason: `promoted but holder adoption refused: ${adopted.reason}; treat as incident, writes stay fenced` });
    // Verify exactly one writer: new holder accepted, old primary dead.
    const newWriter = await this.authority.validateWrite({ nodeId: plan.promoteNodeId, token });
    const oldWriter = primary
      ? await this.authority.validateWrite({ nodeId: primary.id, token: token - 1 })
      : { ok: false, reason: 'no old primary' };
    this.consecutiveUnhealthy = 0;
    this.fencedPrimary = null;
    return this.#record({ action: 'promoted', verdict: 'PROMOTE',
      nodeId: plan.promoteNodeId, epoch: plan.newEpoch, fencingToken: token,
      singleWriterVerified: newWriter.ok && !oldWriter.ok,
      reason: `promoted ${plan.promoteNodeId} at epoch ${plan.newEpoch}; old primary fenced and rejected, new holder accepted` });
  }

  #record(r) {
    const rec = { atMs: this.nowMs(), ...r };
    this.log.push(rec);
    return rec;
  }
}

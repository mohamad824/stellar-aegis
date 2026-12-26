// Persistent Recovery Autopilot (P0-3, 25 Dec 2026) + file-backed
// approval replay registry.
//
// Gap closed: RecoveryAutopilot (src/top5.mjs) kept cases in an
// in-memory Map — a process restart silently forgot every UNKNOWN
// payment, which is exactly when a blind reissue becomes tempting.
// RecoveryMachine / PostgresRecoveryRepository already persisted the
// full recovery lifecycle, but the autopilot reconciler itself was
// not wired to any durable state.
//
// This module persists autopilot cases to a JSON file:
//  * every mutation is written atomically (tmp + fsync + rename +
//    directory fsync best-effort) before the call returns;
//  * state carries a hash-chained audit log (src/chain.mjs) and the
//    snapshot is cross-checked against the chain on load — editing
//    a case state in the file to resurrect/erase a case fails closed
//    with a throw, it never silently resumes;
//  * resume after restart: non-terminal cases stay UNKNOWN with
//    action WAIT_NO_RETRY / ESCALATE. There is no reissue path here
//    at all — reconciliation only reads ledger evidence via the
//    injected lookup and records CONFIRMED/FAILED from that proof;
//  * idempotent: track() with the same id + same payment returns the
//    existing case without a duplicate audit entry; track() with the
//    same id + different payment is a conflict (fail-closed throw);
//    reconcile() on a terminal case returns the recorded outcome
//    without re-querying the ledger or appending audit entries.
//
// Honest limits: single-writer file (one process at a time). For
// multi-process/multi-host writers use PostgresRecoveryRepository,
// which serializes with row locks + CAS. This file store is the
// durable single-operator deployment shape, labelled as such.
import { existsSync, readFileSync } from 'node:fs';
import { appendEntry, canonicalJson, verifyChain } from './chain.mjs';
import { ApprovalReplayRegistry } from './operator-auth.mjs';
import { brandCapability } from './capability.mjs';
import { atomicWriteJson, withFileLockSync } from './shared-registry.mjs';

export const AUTOPILOT_STATES = ['UNKNOWN', 'CONFIRMED', 'FAILED'];
const TERMINAL = new Set(['CONFIRMED', 'FAILED']);

export class PersistentRecoveryAutopilot {
  /**
   * Open (or create) the durable autopilot state at `file`.
   * lookup(hash) -> { successful: boolean } | null (ledger evidence;
   * null/throw = evidence unavailable, case stays UNKNOWN).
   * Throws fail-closed if an existing file is corrupt or tampered.
   */
  constructor({ file, lookup, nowMs = () => Date.now() } = {}) {
    if (!file) throw new TypeError('PersistentRecoveryAutopilot requires a state file path');
    if (typeof lookup !== 'function')
      throw new TypeError('PersistentRecoveryAutopilot requires a lookup(hash) function');
    this.file = file;
    this.lookup = lookup;
    this.nowMs = nowMs;
    this.cases = new Map();
    this.chain = [];
    if (existsSync(file)) this.#load();
    else this.#persist();
  }

  #load() {
    let doc;
    try { doc = JSON.parse(readFileSync(this.file, 'utf8')); }
    catch { throw new Error(`persistent autopilot state unreadable (fail-closed): ${this.file}`); }
    if (doc?.format !== 'stellar-praesidium/persistent-autopilot/v1'
        || !Array.isArray(doc.cases) || !Array.isArray(doc.chain))
      throw new Error('persistent autopilot state malformed (fail-closed)');
    const v = verifyChain(doc.chain, { nowMs: Number.MAX_SAFE_INTEGER });
    if (!v.ok)
      throw new Error(`persistent autopilot audit chain invalid (fail-closed): ${v.errors.join('; ')}`);
    // Snapshot must agree with the audit chain: replay the chain to
    // derive every case and refuse any divergence (state edited in
    // the file, case erased, payment swapped).
    const derived = new Map();
    for (const e of doc.chain) {
      const p = e.payload ?? {};
      if (e.type === 'track') {
        if (derived.has(p.id))
          throw new Error(`persistent autopilot chain tracks ${p.id} twice (fail-closed)`);
        derived.set(p.id, { id: p.id, payment: p.payment,
          state: 'UNKNOWN', attempts: 0, outcome: null,
          trackedAtMs: e.atMs, updatedAtMs: e.atMs });
      } else if (e.type === 'reconcile') {
        const c = derived.get(p.id);
        if (!c) throw new Error(`persistent autopilot chain reconciles unknown case ${p.id} (fail-closed)`);
        c.attempts = p.attempts;
        c.state = p.state;
        c.outcome = p.outcome;
        c.updatedAtMs = e.atMs;
      } else {
        throw new Error(`persistent autopilot chain has unknown entry type ${e.type} (fail-closed)`);
      }
    }
    if (canonicalJson([...derived.values()].sort(byId))
        !== canonicalJson([...doc.cases].sort(byId)))
      throw new Error('persistent autopilot snapshot does not match audit chain (fail-closed)');
    this.chain = doc.chain;
    this.cases = derived;
  }

  #persist() {
    atomicWriteJson(this.file, {
      format: 'stellar-praesidium/persistent-autopilot/v1',
      cases: [...this.cases.values()].sort(byId),
      chain: this.chain,
    });
  }

  #audit(type, payload, atMs) {
    this.chain = appendEntry(this.chain, { type, payload, atMs });
  }

  /**
   * Track a submitted-but-uncertain payment. Idempotent for the same
   * id + same payment; conflicting re-track throws (fail-closed).
   */
  track(id, payment) {
    if (!id || !payment?.hash)
      throw new TypeError('track(id, payment) requires an id and payment.hash');
    const existing = this.cases.get(id);
    if (existing) {
      if (canonicalJson(existing.payment) !== canonicalJson(payment))
        throw new Error(`autopilot case ${id} already tracks a different payment (fail-closed conflict)`);
      return { ...existing, created: false };
    }
    const atMs = this.nowMs();
    const c = { id, payment, state: 'UNKNOWN', attempts: 0,
      outcome: null, trackedAtMs: atMs, updatedAtMs: atMs };
    this.cases.set(id, c);
    this.#audit('track', { id, payment }, atMs);
    this.#persist();
    return { ...c, created: true };
  }

  get(id) {
    const c = this.cases.get(id);
    return c ? { ...c } : null;
  }

  list() { return [...this.cases.values()].sort(byId).map(c => ({ ...c })); }

  /** Cases still needing ledger evidence after a restart. */
  pending() { return this.list().filter(c => !TERMINAL.has(c.state)); }

  /**
   * Reconcile one case against ledger evidence. Never reissues:
   * unavailable evidence keeps UNKNOWN/WAIT_NO_RETRY; terminal cases
   * return their recorded outcome idempotently (no lookup, no audit).
   */
  async reconcile(id) {
    const c = this.cases.get(id);
    if (!c) return { state: 'UNKNOWN', action: 'ESCALATE',
      reasons: ['UNKNOWN_CASE'] };
    if (TERMINAL.has(c.state))
      return { ...c.outcome, idempotentReplay: true };
    let rec = null;
    try { rec = await this.lookup(c.payment.hash); } catch { rec = null; }
    const outcome = !rec
      ? { state: 'UNKNOWN', action: 'WAIT_NO_RETRY',
          reasons: ['LEDGER_EVIDENCE_UNAVAILABLE'] }
      : rec.successful
        ? { state: 'CONFIRMED', action: 'SETTLE_VERIFIED',
            reasons: ['LEDGER_CONFIRMED'] }
        : { state: 'FAILED', action: 'DIAGNOSE_THEN_REPAIR',
            reasons: ['LEDGER_FAILED'] };
    c.attempts += 1;
    c.state = outcome.state;
    c.outcome = outcome;
    c.updatedAtMs = this.nowMs();
    this.#audit('reconcile',
      { id, attempts: c.attempts, state: c.state, outcome },
      c.updatedAtMs);
    this.#persist();
    return { ...outcome };
  }

  /** Reconcile every pending case (e.g. on process start). */
  async resumeAll() {
    const results = [];
    for (const c of this.pending())
      results.push({ id: c.id, ...(await this.reconcile(c.id)) });
    return results;
  }
}
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * File-backed approval replay registry: consumed approval nonces
 * survive process restarts, so an approval cannot be replayed after
 * a crash/restart. Atomic writes, 0600, fail-closed on corruption.
 *
 * P1-2 extension (shared registry): record()/has() re-read the file
 * under the cross-process lock (src/shared-registry.mjs), so two
 * live instances/processes over one file see each other's burns and
 * can never silently overwrite them — previously each instance kept
 * its construction-time snapshot and last-writer-won. Same file
 * format as P0; signing-envelope burns live in the separate
 * FileSigningBurnRegistry so the two burn kinds cannot be confused.
 */
export class FileApprovalReplayRegistry {
  constructor({ file, lockTimeoutMs, staleLockMs } = {}) {
    if (!file) throw new TypeError('FileApprovalReplayRegistry requires a file path');
    this.file = file;
    brandCapability(this, { persistent: true, durable: true,
      scope: 'single-host-file' });
    this.lockOpts = { lockTimeoutMs, staleLockMs };
    withFileLockSync(file, () => {
      const nonces = this.#read(false);
      if (!existsSync(file)) this.#persist(nonces);
    }, this.lockOpts);
  }
  #read(mustExist = true) {
    if (!existsSync(this.file)) {
      if (mustExist) throw new Error(
        `approval replay registry file missing (deleted after startup? fail-closed): ${this.file}`);
      return [];
    }
    let doc;
    try { doc = JSON.parse(readFileSync(this.file, 'utf8')); }
    catch { throw new Error(`approval replay registry unreadable (fail-closed): ${this.file}`); }
    if (doc?.format !== 'stellar-praesidium/approval-replay-registry/v1'
        || !Array.isArray(doc.nonces)
        || doc.nonces.some(n => typeof n !== 'string'))
      throw new Error('approval replay registry malformed (fail-closed)');
    return doc.nonces;
  }
  #persist(nonces) {
    atomicWriteJson(this.file, {
      format: 'stellar-praesidium/approval-replay-registry/v1',
      nonces,
    });
  }
  has(approval) {
    return new ApprovalReplayRegistry(this.#read()).has(approval);
  }
  /** Record a consumed approval durably, serialized across
   *  processes. False if already recorded (by anyone). */
  record(approval) {
    return withFileLockSync(this.file, () => {
      const inner = new ApprovalReplayRegistry(this.#read());
      if (!inner.record(approval)) return false;
      this.#persist(inner.export());
      return true;
    }, this.lockOpts);
  }
  export() { return this.#read(); }
}

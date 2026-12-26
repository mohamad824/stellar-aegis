// PostgreSQL-backed recovery repository (Fase 5, top5 final
// hardening). The recovery lifecycle
//   NOT_SUBMITTED -> SUBMITTED -> PENDING -> CONFIRMED/FAILED/UNKNOWN
//   FAILED -> DIAGNOSED -> ... -> REISSUE_ELIGIBLE -> REISSUE_PROPOSED
// is persisted with atomic, audited transitions:
//  * One transaction per action: SELECT ... FOR UPDATE on the case
//    row serializes two workers; version compare-and-swap makes a
//    stale writer lose instead of overwriting (no lost update).
//  * Every action appends a hash-chained audit row (UNIQUE(case_id,
//    prev_hash) + PK(case_id, seq): the per-case chain cannot fork)
//    and returns a receipt digest binding case/from/to/version/
//    evidence digest/timestamp.
//  * actionKey idempotency: UNIQUE(case_id, action_key) — a retry
//    after a lost response returns the original receipt and applies
//    nothing twice.
//  * Max one reissue proposal: reissue_count conditional increment
//    plus a partial unique index on REISSUE_PROPOSED audit rows.
//  * UNKNOWN has no path to reissue (transition table), and restart
//    resume() moves in-flight states to UNKNOWN fail-closed.
// Evidence gates mirror RecoveryMachine: CONFIRMED/SETTLEMENT_VERIFIED
// need ledger proof (hash + operation index), FAILED needs a failure
// proof kind, REISSUE_ELIGIBLE needs fresh evidence. This repository
// never signs or submits; REISSUE_PROPOSED is a proposal for the
// operator, exactly once.
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson, chainEntryHash, GENESIS_HASH } from '../chain.mjs';
import { RECOVERY_TRANSITIONS } from '../recovery-machine.mjs';
import { withTransaction, serializeOnClient } from './postgres-store.mjs';
import { brandCapability } from '../capability.mjs';
import { attachPoolErrorHandler } from '../observability.mjs';

export const RECOVERY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS aegis_recovery_cases (
  case_id TEXT PRIMARY KEY,
  payout JSONB NOT NULL,
  state TEXT NOT NULL,
  version BIGINT NOT NULL DEFAULT 0,
  reissue_count INTEGER NOT NULL DEFAULT 0,
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS aegis_recovery_audit (
  case_id TEXT NOT NULL REFERENCES aegis_recovery_cases(case_id),
  seq BIGINT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT NOT NULL,
  action_key TEXT,
  receipt_digest TEXT NOT NULL,
  payload JSONB NOT NULL,
  at_ms BIGINT NOT NULL,
  PRIMARY KEY (case_id, seq),
  UNIQUE (case_id, prev_hash)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_recovery_action_key
  ON aegis_recovery_audit (case_id, action_key) WHERE action_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_recovery_one_reissue_proposal
  ON aegis_recovery_audit (case_id)
  WHERE type = 'transition' AND to_state = 'REISSUE_PROPOSED';`;

const sha = s => createHash('sha256').update(s, 'utf8').digest('hex');
export const recoveryReceiptDigest = ({ caseId, seq, from, to, version, evidenceDigest, atMs }) =>
  sha('stellar-aegis/recovery-receipt/v1\n' +
    canonicalJson({ caseId, seq, from, to, version, evidenceDigest, atMs }));
const evidenceDigestOf = evidence => sha(canonicalJson(evidence ?? {}));

function evidenceGate(to, evidence = {}) {
  if (to === 'CONFIRMED' && !(evidence.ledgerProven === true &&
      /^[0-9a-f]{64}$/i.test(evidence.hash ?? '') &&
      Number.isInteger(evidence.operationIndex) && evidence.operationIndex >= 0))
    return 'CONFIRMED requires ledger proof (ledgerProven, 64-hex hash, operationIndex); never success without ledger';
  if (to === 'SETTLEMENT_VERIFIED' && !(evidence.ledgerProven === true &&
      /^[0-9a-f]{64}$/i.test(evidence.hash ?? '') &&
      Number.isInteger(evidence.operationIndex)))
    return 'SETTLEMENT_VERIFIED requires ledger proof (hash + operationIndex)';
  if (to === 'FAILED' && !['failed_on_chain', 'expired_never_landed'].includes(evidence.failureKind))
    return 'FAILED requires failure proof (failureKind failed_on_chain | expired_never_landed); uncertain is never FAILED';
  if (to === 'REISSUE_ELIGIBLE' && evidence.freshEvidence !== true)
    return 'REISSUE_ELIGIBLE requires fresh trustline/balance/auth evidence re-read from ledger';
  return null;
}

export class PostgresRecoveryRepository {
  constructor(client, { logger = null } = {}) {
    this.client = client;
    brandCapability(this, { persistent: true, shared: true,
      durable: true, async: true, scope: 'postgres-shared' });
    attachPoolErrorHandler(client, logger);
  }
  async init() {
    await withTransaction(this.client, async q => {
      await q("SELECT pg_advisory_xact_lock(hashtextextended('aegis_recovery_schema', 0))");
      await q(RECOVERY_SCHEMA_SQL);
    });
  }
  async createCase({ caseId = randomUUID(), payout, nowMs = Date.now(), actionKey = null } = {}) {
    if (!payout || typeof payout !== 'object')
      return { ok: false, reason: 'payout object is required' };
    return withTransaction(this.client, async q => {
      const existing = await q(
        'SELECT case_id, state, version FROM aegis_recovery_cases WHERE case_id=$1', [caseId]);
      if (existing.rows.length) {
        // Idempotent create retry (lost response): same case, no dup.
        const audit = await q(
          `SELECT receipt_digest, hash, seq, at_ms FROM aegis_recovery_audit
           WHERE case_id=$1 AND type='created'`, [caseId]);
        const a = audit.rows[0];
        return { ok: true, created: false, caseId,
          state: existing.rows[0].state, version: Number(existing.rows[0].version),
          receipt: a ? { caseId, seq: Number(a.seq), from: null, to: 'NOT_SUBMITTED',
            version: 0, digest: a.receipt_digest, hash: a.hash, atMs: Number(a.at_ms) } : null };
      }
      await q(`INSERT INTO aegis_recovery_cases
                 (case_id, payout, state, version, reissue_count, created_at_ms, updated_at_ms)
               VALUES ($1,$2,'NOT_SUBMITTED',0,0,$3,$3)`,
        [caseId, JSON.stringify(payout), nowMs]);
      const receipt = await this.#appendAudit(q, { caseId, seq: 0, prevHash: GENESIS_HASH,
        type: 'created', from: null, to: 'NOT_SUBMITTED', version: 0,
        actionKey, evidence: {}, nowMs });
      return { ok: true, created: true, caseId, state: 'NOT_SUBMITTED', version: 0, receipt };
    });
  }
  async #appendAudit(q, { caseId, seq, prevHash, type, from, to, version, actionKey, evidence, nowMs }) {
    const evDigest = evidenceDigestOf(evidence);
    const digest = recoveryReceiptDigest(
      { caseId, seq, from, to, version, evidenceDigest: evDigest, atMs: nowMs });
    const entry = { index: seq, prevHash, type,
      payload: { caseId, from, to, version, evidenceDigest: evDigest, receiptDigest: digest },
      atMs: nowMs, expiresAtMs: null };
    entry.hash = chainEntryHash(entry);
    await q(`INSERT INTO aegis_recovery_audit
               (case_id, seq, prev_hash, hash, type, from_state, to_state,
                action_key, receipt_digest, payload, at_ms)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [caseId, seq, prevHash, entry.hash, type, from, to, actionKey,
       digest, JSON.stringify(entry.payload), nowMs]);
    return { caseId, seq, from, to, version, digest, hash: entry.hash,
      prevHash, atMs: nowMs };
  }
  async getCase(caseId) {
    const { rows } = await serializeOnClient(this.client, () =>
      this.client.query(
      'SELECT * FROM aegis_recovery_cases WHERE case_id=$1', [caseId]));
    if (!rows.length) return null;
    const r = rows[0];
    return { caseId: r.case_id, payout: r.payout, state: r.state,
      version: Number(r.version), reissueCount: r.reissue_count,
      createdAtMs: Number(r.created_at_ms), updatedAtMs: Number(r.updated_at_ms) };
  }
  async auditTrail(caseId) {
    const { rows } = await serializeOnClient(this.client, () =>
      this.client.query(
      `SELECT seq, prev_hash, hash, type, from_state, to_state, action_key,
              receipt_digest, payload, at_ms
       FROM aegis_recovery_audit WHERE case_id=$1 ORDER BY seq`, [caseId]));
    return rows.map(r => ({ seq: Number(r.seq), prevHash: r.prev_hash, hash: r.hash,
      type: r.type, from: r.from_state, to: r.to_state, actionKey: r.action_key,
      receiptDigest: r.receipt_digest, payload: r.payload, atMs: Number(r.at_ms) }));
  }
  // Verify the per-case audit chain: contiguous seq, prev-hash links,
  // recomputed entry hashes and receipt digests.
  async verifyAudit(caseId) {
    const trail = await this.auditTrail(caseId);
    const errors = [];
    trail.forEach((e, i) => {
      if (e.seq !== i) errors.push(`seq gap at ${i}`);
      const wantPrev = i === 0 ? GENESIS_HASH : trail[i - 1].hash;
      if (e.prevHash !== wantPrev) errors.push(`fork/reorder at ${i}`);
      const entry = { index: e.seq, prevHash: e.prevHash, type: e.type,
        payload: e.payload, atMs: e.atMs, expiresAtMs: null };
      if (chainEntryHash(entry) !== e.hash) errors.push(`tamper at ${i}`);
      const digest = recoveryReceiptDigest({ caseId, seq: e.seq, from: e.from,
        to: e.to, version: e.payload.version,
        evidenceDigest: e.payload.evidenceDigest, atMs: e.atMs });
      if (digest !== e.receiptDigest) errors.push(`receipt mismatch at ${i}`);
    });
    return { ok: errors.length === 0, errors, length: trail.length,
      head: trail.at(-1)?.hash ?? GENESIS_HASH };
  }
  // Atomic transition. Returns {ok:true, receipt, state, version} or
  // {ok:false, reason, state, version}. expectedVersion (optional)
  // is a compare-and-swap guard for workers acting on a stale read.
  async transition(caseId, to, { evidence = {}, actionKey = null,
    expectedVersion = null, nowMs = Date.now(), actor = null } = {}) {
    try {
      return await withTransaction(this.client, async q => {
        const { rows } = await q(
          'SELECT * FROM aegis_recovery_cases WHERE case_id=$1 FOR UPDATE', [caseId]);
        if (!rows.length) return { ok: false, reason: 'unknown case', caseId };
        const cur = rows[0];
        const state = cur.state, version = Number(cur.version);
        if (actionKey) {
          const prior = await q(
            `SELECT seq, from_state, to_state, receipt_digest, hash, prev_hash, at_ms, payload
             FROM aegis_recovery_audit WHERE case_id=$1 AND action_key=$2`,
            [caseId, actionKey]);
          if (prior.rows.length) {
            const a = prior.rows[0];
            // Lost-response retry: original receipt, nothing re-applied.
            return { ok: true, replayed: true, caseId, state, version,
              receipt: { caseId, seq: Number(a.seq), from: a.from_state, to: a.to_state,
                version: a.payload.version, digest: a.receipt_digest, hash: a.hash,
                prevHash: a.prev_hash, atMs: Number(a.at_ms) } };
          }
        }
        if (expectedVersion != null && expectedVersion !== version)
          return { ok: false, caseId, state, version,
            reason: `version conflict: expected ${expectedVersion}, current ${version}; re-read before acting` };
        if (!RECOVERY_TRANSITIONS[state]?.includes(to))
          return { ok: false, caseId, state, version,
            reason: `illegal recovery transition ${state} -> ${to}` +
              (state === 'UNKNOWN' ? '; UNKNOWN never reissues — ledger proof or escalation only' : '') };
        const gate = evidenceGate(to, evidence);
        if (gate) return { ok: false, caseId, state, version, reason: gate };
        if (to === 'REISSUE_PROPOSED' && cur.reissue_count >= 1)
          return { ok: false, caseId, state, version,
            reason: 'reissue already proposed once; duplicate prevention (max 1 proposal)' };
        const head = await q(
          `SELECT hash FROM aegis_recovery_audit WHERE case_id=$1
           ORDER BY seq DESC LIMIT 1`, [caseId]);
        const nextVersion = version + 1;
        const { rowCount } = await q(
          `UPDATE aegis_recovery_cases
           SET state=$2, version=$3, updated_at_ms=$4,
               reissue_count = reissue_count + $5
           WHERE case_id=$1 AND version=$6`,
          [caseId, to, nextVersion, nowMs, to === 'REISSUE_PROPOSED' ? 1 : 0, version]);
        if (rowCount === 0)
          return { ok: false, caseId, state, version,
            reason: 'concurrent update won; re-read before acting' };
        const receipt = await this.#appendAudit(q, { caseId, seq: nextVersion,
          prevHash: head.rows[0].hash, type: 'transition', from: state, to,
          version: nextVersion, actionKey,
          evidence: { ...evidence, actor }, nowMs });
        return { ok: true, caseId, state: to, version: nextVersion, receipt };
      });
    } catch (err) {
      if (err?.code === '23505')
        return { ok: false, caseId,
          reason: 'unique constraint refused the action (duplicate proposal or action key race); re-read state' };
      throw err;
    }
  }
  // Restart resume: in-flight states are uncertain after a crash.
  // SUBMITTED/PENDING/REISSUE_PROPOSED -> UNKNOWN, atomically audited.
  // Never auto-reissues; a consumed proposal stays consumed.
  async resume(caseId, { nowMs = Date.now() } = {}) {
    const cur = await this.getCase(caseId);
    if (!cur) return { ok: false, reason: 'unknown case', caseId };
    if (!['SUBMITTED', 'PENDING', 'REISSUE_PROPOSED'].includes(cur.state))
      return { ok: true, caseId, state: cur.state, version: cur.version,
        resumed: false, nextAction: nextActionFor(cur.state) };
    // UNKNOWN is reachable from SUBMITTED/PENDING in the table; from
    // REISSUE_PROPOSED it is a restart-only fail-closed move, done
    // here under the same row lock + audit discipline.
    if (cur.state !== 'REISSUE_PROPOSED') {
      const r = await this.transition(caseId, 'UNKNOWN',
        { evidence: { restart: true }, nowMs });
      return { ...r, resumed: r.ok, nextAction: nextActionFor(r.state ?? 'UNKNOWN') };
    }
    return withTransaction(this.client, async q => {
      const { rows } = await q(
        'SELECT * FROM aegis_recovery_cases WHERE case_id=$1 FOR UPDATE', [caseId]);
      const row = rows[0];
      if (row.state !== 'REISSUE_PROPOSED')
        return { ok: true, caseId, state: row.state, version: Number(row.version),
          resumed: false, nextAction: nextActionFor(row.state) };
      const version = Number(row.version), nextVersion = version + 1;
      const head = await q(
        'SELECT hash FROM aegis_recovery_audit WHERE case_id=$1 ORDER BY seq DESC LIMIT 1',
        [caseId]);
      await q(`UPDATE aegis_recovery_cases SET state='UNKNOWN', version=$2,
                 updated_at_ms=$3 WHERE case_id=$1 AND version=$4`,
        [caseId, nextVersion, nowMs, version]);
      const receipt = await this.#appendAudit(q, { caseId, seq: nextVersion,
        prevHash: head.rows[0].hash, type: 'restart_uncertain',
        from: 'REISSUE_PROPOSED', to: 'UNKNOWN', version: nextVersion,
        actionKey: null, evidence: { restart: true }, nowMs });
      return { ok: true, caseId, state: 'UNKNOWN', version: nextVersion,
        resumed: true, receipt, nextAction: nextActionFor('UNKNOWN') };
    });
  }
}
export function nextActionFor(state) {
  return { NOT_SUBMITTED: 'operator may submit unsigned XDR',
    SUBMITTED: 'poll Horizon', PENDING: 'poll Horizon',
    UNKNOWN: 'ESCALATE: check ledger by hash/sequence; do NOT reissue',
    FAILED: 'diagnose per operation',
    DIAGNOSED: 'propose repair or check reissue eligibility',
    REPAIR_REQUIRED: 'propose unsigned repair',
    REPAIR_PROPOSED: 'operator executes repair',
    REPAIR_EXECUTED_BY_OPERATOR: 'verify repair from fresh ledger evidence',
    REPAIR_VERIFIED: 'mark reissue eligible',
    REISSUE_ELIGIBLE: 'propose reissue (once)',
    REISSUE_PROPOSED: 'operator signs/submits outside Aegis',
    CONFIRMED: 'verify settlement binding', SETTLEMENT_VERIFIED: 'done',
    ESCALATED: 'manual review', EXPIRED: 'escalate; do not auto-reissue',
  }[state] ?? 'manual review';
}

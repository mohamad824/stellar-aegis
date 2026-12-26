// P0-B: autonomous recovery state machine, persisted + restart-resumable.
// State is written atomically (tmp+rename, fsync dir best-effort) after every
// transition with a hash-chained audit log. On restart, resume() reloads and
// NEVER reissues while the original may still settle: UNKNOWN/uncertain is
// fail-closed manual/escalation, success only from ledger proof.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { appendEntry, verifyChain, canonicalJson } from './chain.mjs';

export const RECOVERY_MACHINE_STATES = ['NOT_SUBMITTED','SUBMITTED','PENDING','CONFIRMED','FAILED','UNKNOWN','DIAGNOSED','REPAIR_REQUIRED','REPAIR_PROPOSED','REPAIR_EXECUTED_BY_OPERATOR','REPAIR_VERIFIED','REISSUE_ELIGIBLE','REISSUE_PROPOSED','SETTLEMENT_VERIFIED','ESCALATED','EXPIRED'];
export const RECOVERY_TRANSITIONS = Object.freeze({
  NOT_SUBMITTED: ['SUBMITTED','EXPIRED'],
  SUBMITTED: ['PENDING','CONFIRMED','FAILED','UNKNOWN'],
  PENDING: ['CONFIRMED','FAILED','UNKNOWN','EXPIRED'],
  UNKNOWN: ['CONFIRMED','FAILED','ESCALATED'], // no reissue path from UNKNOWN
  FAILED: ['DIAGNOSED','ESCALATED'],
  DIAGNOSED: ['REPAIR_REQUIRED','REISSUE_ELIGIBLE','ESCALATED'],
  REPAIR_REQUIRED: ['REPAIR_PROPOSED','ESCALATED'],
  REPAIR_PROPOSED: ['REPAIR_EXECUTED_BY_OPERATOR','ESCALATED','EXPIRED'],
  REPAIR_EXECUTED_BY_OPERATOR: ['REPAIR_VERIFIED','ESCALATED'], // submission != verified
  REPAIR_VERIFIED: ['REISSUE_ELIGIBLE'],
  REISSUE_ELIGIBLE: ['REISSUE_PROPOSED','EXPIRED'],
  REISSUE_PROPOSED: ['SUBMITTED','EXPIRED'], // operator signs/submits outside Aegis
  CONFIRMED: ['SETTLEMENT_VERIFIED'],
  SETTLEMENT_VERIFIED: [], ESCALATED: ['DIAGNOSED','EXPIRED'], EXPIRED: ['ESCALATED'],
});
export class RecoveryMachine {
  constructor({ id, payout, file = null, nowMs = Date.now() }) {
    if (!id) throw new TypeError('RecoveryMachine requires an id');
    if (!Number.isFinite(nowMs))
      throw new TypeError('RecoveryMachine requires a finite nowMs (fail-closed)');
    // Refuse to overwrite an existing state file: constructing a
    // fresh machine over a live recovery file previously reset it
    // to NOT_SUBMITTED, resurrecting a possibly-submitted payout
    // for reissue. Resume explicitly, or use a new file.
    if (file && existsSync(file))
      throw new Error(`recovery state file already exists (refusing to overwrite; use RecoveryMachine.resume): ${file}`);
    this.id = id; this.payout = payout; this.file = file;
    this.state = 'NOT_SUBMITTED'; this.chain = [];
    this.createdAtMs = nowMs; this.updatedAtMs = nowMs; this.reissueCount = 0;
    this._audit('created', { state: this.state, payout: this.payout }, nowMs); this._persist();
  }
  _audit(type, payload, atMs) { this.chain = appendEntry(this.chain, { type, payload: { id: this.id, ...payload }, atMs }); }
  _persist() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.snapshot()));
    renameSync(tmp, this.file);
  }
  snapshot() { return { id: this.id, payout: this.payout, state: this.state,
    chain: this.chain, createdAtMs: this.createdAtMs, updatedAtMs: this.updatedAtMs, reissueCount: this.reissueCount }; }
  static resume(file) {
    if (!existsSync(file)) return null;
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    const v = verifyChain(doc.chain, { nowMs: Number.MAX_SAFE_INTEGER });
    if (!v.ok) throw new Error(`recovery state audit chain invalid (fail-closed): ${v.errors.join('; ')}`);
    // Snapshot fields must agree with the audit chain (finding D4: editing
    // state/payout/reissueCount in the file must not resurrect a reissue).
    const fail = why => { throw new Error(`recovery snapshot does not match audit chain (fail-closed): ${why}`); };
    if (!Array.isArray(doc.chain) || !doc.chain.length) fail('empty audit chain');
    const created = doc.chain[0];
    if (created.type !== 'created' || created.payload?.id !== doc.id) fail('created entry id mismatch');
    if (created.payload.payout !== undefined &&
        canonicalJson(created.payload.payout) !== canonicalJson(doc.payout)) fail('payout mismatch');
    if (created.payload.state !== 'NOT_SUBMITTED')
      fail(`created state ${created.payload.state} != NOT_SUBMITTED`);
    let chainState = created.payload.state, reissues = 0;
    for (const e of doc.chain.slice(1)) {
      if (!Number.isFinite(e.atMs)) fail('chain entry atMs malformed');
      if (e.type === 'transition') {
        if (e.payload?.from !== chainState) fail(`transition from ${e.payload?.from} != chain state ${chainState}`);
        // Every recorded transition must be LEGAL: a forged chain
        // (hashes recomputed) previously could jump NOT_SUBMITTED ->
        // REISSUE_ELIGIBLE directly and resume() honoured it.
        if (!RECOVERY_TRANSITIONS[chainState]?.includes(e.payload.to))
          fail(`illegal transition ${chainState} -> ${e.payload.to} in audit chain`);
        chainState = e.payload.to;
        if (chainState === 'REISSUE_PROPOSED') reissues++;
      } else if (e.type === 'restart_uncertain') {
        if (!['SUBMITTED', 'PENDING', 'REISSUE_PROPOSED'].includes(chainState))
          fail(`restart_uncertain from non-in-flight state ${chainState}`);
        chainState = 'UNKNOWN';
      } else fail(`unknown audit entry type ${e.type}`);
    }
    if (reissues > 1) fail(`reissueCount ${reissues} exceeds the single-reissue limit`);
    if (!RECOVERY_MACHINE_STATES.includes(doc.state))
      fail(`unknown state ${doc.state}`);
    if (doc.state !== chainState) fail(`state ${doc.state} != chain state ${chainState}`);
    if ((doc.reissueCount ?? 0) !== reissues) fail(`reissueCount ${doc.reissueCount} != chain ${reissues}`);
    const m = Object.create(RecoveryMachine.prototype);
    Object.assign(m, doc, { file });
    // Restart safety: anything in-flight at crash time is uncertain.
    if (['SUBMITTED','PENDING','REISSUE_PROPOSED'].includes(m.state)) {
      m.state = 'UNKNOWN';
      m.chain = appendEntry(m.chain, { type: 'restart_uncertain', payload: { id: m.id, note: 'in-flight at restart; fail-closed UNKNOWN, never auto-reissue' }, atMs: Date.now() });
      const tmp=m.file+'.tmp'; writeFileSync(tmp, JSON.stringify(m.snapshot())); renameSync(tmp,m.file);
    }
    return m;
  }
  transition(to, evidence = {}, nowMs = Date.now()) {
    if (!Number.isFinite(nowMs))
      return { ok: false, reason: 'finite nowMs required (fail-closed)' };
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence))
      return { ok: false, reason: 'evidence must be an object' };
    if (!RECOVERY_TRANSITIONS[this.state]?.includes(to))
      return { ok: false, reason: `illegal recovery transition ${this.state} -> ${to}` };
    if (to === 'CONFIRMED' && evidence.ledgerProven !== true)
      return { ok: false, reason: 'CONFIRMED requires ledger proof (ledgerProven:true); never success without ledger' };
    if (to === 'SETTLEMENT_VERIFIED' && !(evidence.hash && Number.isInteger(evidence.operationIndex)))
      return { ok: false, reason: 'SETTLEMENT_VERIFIED requires hash + operationIndex' };
    if (to === 'REISSUE_ELIGIBLE' && evidence.freshEvidence !== true)
      return { ok: false, reason: 'reissue requires fresh trustline/balance/auth evidence re-read from ledger' };
    if (to === 'REISSUE_PROPOSED') {
      if (this.reissueCount >= 1) return { ok: false, reason: 'reissue already proposed once; duplicate prevention' };
      this.reissueCount++;
    }
    const from = this.state; this.state = to; this.updatedAtMs = nowMs;
    this._audit('transition', { from, to, evidenceDigestKeys: Object.keys(evidence).sort() }, nowMs);
    this._persist();
    return { ok: true, from, to };
  }
  // Next safe action after (re)start — never a blind reissue.
  nextAction() {
    return { NOT_SUBMITTED: 'operator may submit unsigned XDR', SUBMITTED: 'poll Horizon',
      PENDING: 'poll Horizon', UNKNOWN: 'ESCALATE: check ledger by hash/sequence; do NOT reissue',
      FAILED: 'diagnose per operation', DIAGNOSED: 'propose repair or check reissue eligibility',
      REPAIR_REQUIRED: 'propose unsigned repair', REPAIR_PROPOSED: 'operator executes repair',
      REPAIR_EXECUTED_BY_OPERATOR: 'verify repair from fresh ledger evidence',
      REPAIR_VERIFIED: 'mark reissue eligible', REISSUE_ELIGIBLE: 'propose reissue (once)',
      REISSUE_PROPOSED: 'operator signs/submits outside Aegis', CONFIRMED: 'verify settlement binding',
      SETTLEMENT_VERIFIED: 'done', ESCALATED: 'manual review', EXPIRED: 'escalate; do not auto-reissue' }[this.state];
  }
}

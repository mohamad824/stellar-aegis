// Staged recovery repair verification — JS transport mirror of the
// Rust kernel state machine (rust/src/recovery.rs). The Rust kernel
// is the authoritative decision engine; this module collects fresh
// Horizon evidence and applies the same fail-closed transitions for
// the JS flow. It must never override a kernel decision.
//
// DIAGNOSED -> REPAIR_REQUIRED -> REPAIR_PROPOSED
//   -> REPAIR_EXECUTED_BY_OPERATOR -> REPAIR_VERIFIED
//   -> REISSUE_ELIGIBLE -> REISSUE_PROPOSED -> SETTLEMENT_VERIFIED
// A plan is not proof. A submitted repair is not proof of effect.
// Unknown/ambiguous state fails closed. Nothing signs or submits.
import { createHash } from 'node:crypto';
import { fetchAccountEvidence } from '../horizon.mjs';
import { normalizeAssetLabel } from './guard.mjs';
import { verifySettlement } from './settlement.mjs';

export const RECOVERY_STATES = [
  'DIAGNOSED', 'REPAIR_REQUIRED', 'REPAIR_PROPOSED',
  'REPAIR_EXECUTED_BY_OPERATOR', 'REPAIR_VERIFIED', 'REISSUE_ELIGIBLE',
  'REISSUE_PROPOSED', 'SETTLEMENT_VERIFIED', 'ESCALATED',
];
export const REISSUE_ALLOWLIST = ['success', 'op_no_trust', 'op_line_full', 'op_underfunded'];

const stroops = value => {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(value ?? ''));
  return m ? BigInt(m[1]) * 10000000n + BigInt((m[2] || '').padEnd(7, '0') || '0') : null;
};
const digest = parts => createHash('sha256')
  .update(parts.map(p => `${String(p).length}:${p}`).join('|')).digest('hex');

export class RecoveryCase {
  constructor(payout, failureClass, nowMs = Date.now()) {
    this.payout = payout;
    this.class = failureClass;
    this.state = 'DIAGNOSED';
    this.repairAction = null;
    this.audit = [];
    this.record(nowMs, 'DIAGNOSED', 'DIAGNOSED', true, `diagnosed class ${failureClass}`, []);
  }
  record(atMs, from, to, accepted, reason, evidence) {
    this.audit.push({ atMs, from, to, accepted, reason, evidenceDigest: digest(evidence) });
  }
  reject(atMs, reason) {
    this.record(atMs, this.state, this.state, false, reason, []);
    return { ok: false, state: this.state, detail: reason };
  }
  transition(atMs, to, reason, evidence = []) {
    const from = this.state;
    this.state = to;
    this.record(atMs, from, to, true, reason, evidence);
    return { ok: true, state: this.state };
  }
  classifyRepair(nowMs = Date.now()) {
    if (this.state !== 'DIAGNOSED') return this.reject(nowMs, 'classifyRepair only from DIAGNOSED');
    const action = {
      op_no_trust: 'recipient_adds_trustline',
      op_line_full: 'recipient_raises_trustline_limit',
      op_underfunded: 'operator_tops_up_sender',
    }[this.class];
    if (!REISSUE_ALLOWLIST.includes(this.class)) {
      return this.transition(nowMs, 'ESCALATED',
        'class has no verified automatic repair; manual review', [this.class]);
    }
    if (action) {
      this.repairAction = action;
      return this.transition(nowMs, 'REPAIR_REQUIRED', 'repair required before any reissue', [action]);
    }
    return this.transition(nowMs, 'REPAIR_VERIFIED',
      'no repair required for healthy rolled-back payment; preconditions still must be verified fresh',
      [this.class]);
  }
  proposeRepair({ operatorAuthorized, nowMs = Date.now() } = {}) {
    if (this.state !== 'REPAIR_REQUIRED') return this.reject(nowMs, 'proposeRepair only from REPAIR_REQUIRED');
    if (!operatorAuthorized) return this.reject(nowMs, 'explicit operator authorization required to propose repair');
    return this.transition(nowMs, 'REPAIR_PROPOSED',
      'repair proposed as unsigned action for operator signer', [this.repairAction]);
  }
  recordRepairExecuted({ operatorId, repairTxHash, explicitAuthorization, submittedAtMs = Date.now() } = {}) {
    if (this.state !== 'REPAIR_PROPOSED') {
      return this.reject(submittedAtMs, 'recordRepairExecuted only from REPAIR_PROPOSED');
    }
    if (!explicitAuthorization || !operatorId || !repairTxHash) {
      return this.reject(submittedAtMs,
        'repair execution requires explicit authorization, operator id and repair tx hash');
    }
    return this.transition(submittedAtMs, 'REPAIR_EXECUTED_BY_OPERATOR',
      'repair submitted by operator; effect not yet verified', [operatorId, repairTxHash]);
  }
  checkAccount(label, evidence, wantAccount, ev) {
    if (!evidence) return `${label} account evidence missing`;
    if (evidence.account !== wantAccount) return `${label} evidence is for a different account`;
    if (evidence.exists !== true) return `${label} account existence unknown or missing; fail closed`;
    if (!(evidence.sequence >= 0) || !(evidence.ledger > 0)) {
      return `${label} evidence lacks sequence/ledger binding`;
    }
    if (!(ev.maxAgeMs > 0) || evidence.fetchedAtMs > ev.nowMs
      || ev.nowMs - evidence.fetchedAtMs > ev.maxAgeMs) {
      return `${label} account evidence is stale; fail closed`;
    }
    return null;
  }
  checkPreconditions(ev) {
    if (!ev.operatorAuthorized || !ev.authorizationId) {
      return 'explicit operator authorization required';
    }
    const amount = stroops(this.payout.amount);
    if (amount === null || amount <= 0n) return 'payout amount invalid';
    const senderProblem = this.checkAccount('sender', ev.sender, this.payout.sender, ev);
    if (senderProblem) return senderProblem;
    const recipientProblem = this.checkAccount('recipient', ev.recipient, this.payout.destination, ev);
    if (recipientProblem) return recipientProblem;
    const balanceOf = (account, asset) => (account.balances || [])
      .find(b => normalizeAssetLabel(b.asset) === normalizeAssetLabel(asset));
    const senderBalance = balanceOf(ev.sender, this.payout.asset);
    if (!senderBalance || stroops(senderBalance.balance) === null) {
      return 'sender balance evidence missing for payout asset';
    }
    if (stroops(senderBalance.balance) < amount) {
      return 'sender balance insufficient after top-up; reissue refused';
    }
    if (normalizeAssetLabel(this.payout.asset) !== 'XLM') {
      const trustline = balanceOf(ev.recipient, this.payout.asset);
      if (!trustline) return 'recipient trustline not verified; reissue refused';
      if (trustline.authRequired == null) return 'issuer authorization requirement unknown; fail closed';
      if (trustline.authRequired && trustline.authorized !== true) {
        return 'trustline not authorized for auth-required asset; reissue refused';
      }
      if (stroops(trustline.limit) === null || stroops(trustline.balance) === null) {
        return 'trustline limit evidence missing; fail closed';
      }
      if (stroops(trustline.balance) + amount > stroops(trustline.limit)) {
        return 'trustline limit headroom insufficient; reissue refused';
      }
    }
    return null;
  }
  verifyPreconditions(ev) {
    if (!['REPAIR_EXECUTED_BY_OPERATOR', 'REPAIR_VERIFIED'].includes(this.state)) {
      return this.reject(ev.nowMs,
        'preconditions can only be verified after repair execution (or no-repair diagnosis); a plan alone proves nothing');
    }
    const problem = this.checkPreconditions(ev);
    if (problem) return this.reject(ev.nowMs, problem);
    const refs = [ev.authorizationId,
      `${ev.sender.account}:${ev.sender.ledger}`,
      `${ev.recipient.account}:${ev.recipient.ledger}`];
    if (this.state === 'REPAIR_EXECUTED_BY_OPERATOR') {
      this.transition(ev.nowMs, 'REPAIR_VERIFIED',
        'repair effect verified from fresh ledger evidence', refs);
    }
    return this.transition(ev.nowMs, 'REISSUE_ELIGIBLE',
      'all preconditions verified fresh; eligible for reissue proposal', refs);
  }
  proposeReissue(ev) {
    if (this.state !== 'REISSUE_ELIGIBLE') {
      return this.reject(ev.nowMs, 'reissue can only be proposed from REISSUE_ELIGIBLE');
    }
    const problem = this.checkPreconditions(ev);
    if (problem) return this.reject(ev.nowMs, `precondition revalidation failed: ${problem}`);
    return this.transition(ev.nowMs, 'REISSUE_PROPOSED',
      'reissue proposed unsigned after fresh revalidation', [ev.authorizationId]);
  }
  verifySettlement(tx, operations, nowMs = Date.now()) {
    if (this.state !== 'REISSUE_PROPOSED') {
      return this.reject(nowMs, 'settlement can only be verified after reissue proposal');
    }
    const proof = verifySettlement(this.payout, tx, operations);
    if (!proof.proven) {
      return this.reject(nowMs, `ledger does not prove settlement: ${proof.outcome}`);
    }
    return this.transition(nowMs, 'SETTLEMENT_VERIFIED',
      'settlement proven from ledger operation evidence',
      [proof.hash, String(proof.operationIndex)]);
  }
}

/// Collect fresh precondition evidence from Horizon (read-only).
export async function collectPreconditionEvidence(payout, {
  fetchFn = fetch, nowMs = Date.now(), maxAgeMs = 60000,
  operatorAuthorized = false, authorizationId = '',
} = {}) {
  const [sender, recipient] = await Promise.all([
    fetchAccountEvidence(payout.sender, fetchFn, nowMs),
    fetchAccountEvidence(payout.destination, fetchFn, nowMs),
  ]);
  return { sender, recipient, nowMs, maxAgeMs, operatorAuthorized, authorizationId };
}

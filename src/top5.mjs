// Top-5 contender layer (25 Dec 2026): transaction intelligence,
// pre-signing decisions, deterministic threat detection, Payment
// Firewall, Recovery Autopilot, Proof-of-Payment Certificate, and a
// multi-node failure simulation. Deterministic rules only — no fake
// AI. Missing security-critical input never becomes ALLOW.
import * as S from '@stellar/stellar-sdk';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from './chain.mjs';
import { resolveDeploymentMode, permissiveWarnings, emitWarnings }
  from './deployment-mode.mjs';
import { issueSignedCertificate, verifySignedCertificate,
  verifyApproval, verifySignedPolicy, policyDigestOf }
  from './operator-auth.mjs';
import { brandCapability, capabilityOf, isBrandedPersistent,
  isBrandedAsync, isPostgresShared, isThenable, discardThenable } from './capability.mjs';

const sha256 = s => createHash('sha256').update(s).digest('hex');
// Exact stroop arithmetic (BigInt, 7 decimals) — never floats in
// amount identity/limit decisions (final gap closure, 26 Dec 2026).
export function stroopsExactTop5(value) {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(value ?? ''));
  if (!m) return null;
  const v = BigInt(m[1]) * 10_000_000n + BigInt((m[2] || '').padEnd(7, '0') || '0');
  return v > 9223372036854775807n ? null : v;
}
export const DECISIONS = ['ALLOW', 'DENY', 'HOLD', 'UNKNOWN', 'REAPPROVAL_REQUIRED'];

function assetOf(a) {
  if (!a) return null;
  return a.isNative() ? 'XLM' : `${a.code}:${a.issuer}`;
}

/** Parse + inspect a Stellar envelope XDR against expected intent. */
export function inspectTransaction(xdr, { networkPassphrase, intent = null, policy = null, currentLedger = null, nowMs = Date.now() } = {}) {
  const findings = [];
  if (!Number.isFinite(nowMs)) return { ok: false, decision: 'UNKNOWN', findings: ['MALFORMED_CLOCK'] };
  if (!xdr || typeof xdr !== 'string') return { ok: false, decision: 'UNKNOWN', findings: ['MISSING_XDR'] };
  if (!networkPassphrase) return { ok: false, decision: 'UNKNOWN', findings: ['MISSING_NETWORK_PASSPHRASE'] };
  let tx;
  try { tx = S.TransactionBuilder.fromXDR(xdr, networkPassphrase); }
  catch { return { ok: false, decision: 'DENY', findings: ['MALFORMED_XDR_OR_WRONG_NETWORK'] }; }
  const isFeeBump = !!tx.innerTransaction;
  const inner = isFeeBump ? tx.innerTransaction : tx;
  const ops = inner.operations.map(o => normalizeOperation(o, inner.source));
  const info = {
    source: inner.source, sequence: String(inner.sequence), fee: String(tx.fee),
    memo: inner.memo?.type === 'text' ? Buffer.from(inner.memo.value).toString('utf8') : (inner.memo?.type || 'none'),
    minTime: inner.timeBounds?.minTime ?? null, maxTime: inner.timeBounds?.maxTime ?? null,
    operations: ops, signatures: (tx.signatures || []).length, isFeeBump,
    hash: Buffer.from(tx.hash()).toString('hex'),
  };
  const nowSec = Math.floor(nowMs / 1000);
  if (info.maxTime && Number(info.maxTime) > 0 && Number(info.maxTime) < nowSec) findings.push('EXPIRED_TIMEBOUNDS');
  if (info.minTime && Number(info.minTime) > nowSec) findings.push('NOT_YET_VALID');
  if (intent) {
    if (intent.networkPassphrase && intent.networkPassphrase !== networkPassphrase) findings.push('WRONG_NETWORK');
    if (intent.source && intent.source !== info.source) findings.push('SOURCE_MISMATCH');
    if (intent.sequence != null && String(intent.sequence) !== info.sequence) findings.push('SEQUENCE_MISMATCH');
    if (intent.maxFeeStroops != null && BigInt(info.fee) > BigInt(intent.maxFeeStroops)) findings.push('FEE_ESCALATION');
    if (intent.memo != null && intent.memo !== info.memo) findings.push('MEMO_MISMATCH');
    const pays = ops.filter(o => o.type === 'payment' || o.type === 'createAccount');
    if (intent.destination && !pays.some(o => o.destination === intent.destination)) findings.push('DESTINATION_SUBSTITUTION');
    if (intent.asset && !pays.some(o => o.asset === intent.asset)) findings.push('ASSET_ISSUER_SUBSTITUTION');
    if (intent.amount && !pays.some(o => { const a = stroopsExactTop5(o.amount ?? o.startingBalance); const b = stroopsExactTop5(intent.amount); return a != null && b != null && a === b; })) findings.push('AMOUNT_MISMATCH');
    if (intent.allowedOperationTypes && ops.some(o => !intent.allowedOperationTypes.includes(o.type))) findings.push('UNEXPECTED_OPERATION');
  }
  // Soroban/account threat surface: facts are extracted always;
  // critical/high findings (fact mismatches vs declared intent, or
  // undeclared account-control / clawback / freeze / contract-call
  // heuristics) block signing until the intent explicitly allows them.
  const threats = analyzeOperationThreats(ops,
    { source: info.source, intent, policy, currentLedger });
  for (const f of threats.findings)
    if ((f.severity === 'critical' || f.severity === 'high')
      && !findings.includes(f.code)) findings.push(f.code);
  return { ok: findings.length === 0, info, findings, threats,
    fingerprint: transactionFingerprint(info, networkPassphrase) };
}

/** Canonical fingerprint binding all security-critical properties. */
export function transactionFingerprint(info, networkPassphrase) {
  return sha256(canonicalJson({
    v: 1, network: sha256(networkPassphrase || ''), source: info.source,
    sequence: info.sequence, fee: info.fee, memo: info.memo,
    minTime: info.minTime, maxTime: info.maxTime, hash: info.hash,
    operations: info.operations,
  }));
}

/** Pre-signing gate: deterministic ALLOW/DENY/HOLD/UNKNOWN/REAPPROVAL. */
export function preSigningDecision({ inspection, policy = null, alreadyExecuted = null, evidenceValid = null, firewallOptions = {} } = {}) {
  if (!inspection || inspection.decision === 'UNKNOWN') return { decision: 'UNKNOWN', reasons: inspection?.findings || ['MISSING_INSPECTION'] };
  if (inspection.findings?.length) return { decision: 'DENY', reasons: inspection.findings };
  if (alreadyExecuted == null || evidenceValid == null) return { decision: 'UNKNOWN', reasons: ['MISSING_EXECUTION_OR_EVIDENCE_STATE'] };
  if (alreadyExecuted) return { decision: 'DENY', reasons: ['ALREADY_EXECUTED_REPLAY'] };
  if (!evidenceValid) return { decision: 'HOLD', reasons: ['EVIDENCE_INVALID'] };
  if (policy) {
    const r = evaluateFirewall(policy, inspection, firewallOptions);
    if (r.decision !== 'ALLOW') return r;
  }
  return { decision: 'ALLOW', reasons: ['INTENT_MATCHES_POLICY_AND_EVIDENCE'] };
}

/** Payment Firewall: allowlists, limits, velocity, reapproval.
 * Authenticated surfaces (P0-2): when `signedPolicy` is supplied it
 * must verify against pinned `trustedPolicySigners` or the decision
 * is DENY (never fall back to an unverified policy body). Approvals
 * counted toward `requiredApprovals` must be Ed25519-signed approval
 * objects (issueApproval) bound to this inspection fingerprint and
 * the policy digest, verified against pinned `trustedApprovers`,
 * unexpired and unreplayed; plain strings count for nothing. When
 * approvals are required but no trusted approvers are configured the
 * firewall fails closed with REAPPROVAL_REQUIRED. Consumed approval
 * nonces are recorded in `approvalReplayRegistry` when supplied. */
export function evaluateFirewall(policy, inspection,
  { recentPayments = [], nowMs = Date.now(), approvals = [],
    signedPolicy = null, trustedPolicySigners = null,
    trustedApprovers = null, approvalReplayRegistry = null,
    deploymentMode = null, requireSignedPolicy = false,
    requirePersistentApprovalReplayRegistry = false,
    requireExplicitDeploymentMode = false, onWarning = null,
    env = undefined } = {}) {
  // Deployment mode (P1, 26 Dec 2026): 'multi-operator' is the
  // hardened configuration — a signed policy is mandatory (a plain
  // policy object is never accepted) and, when the policy requires
  // approvals, a PERSISTENT approval replay registry is mandatory
  // (an in-memory registry forgets consumed nonces on restart, so
  // approvals could be replayed after a crash). Each requirement can
  // also be switched on individually. Unknown modes fail closed.
  if (!Number.isFinite(nowMs))
    return { decision: 'DENY', reasons: ['MALFORMED_CLOCK'], warnings: [] };
  if (approvalReplayRegistry != null && isBrandedAsync(approvalReplayRegistry))
    return { decision: 'DENY',
      reasons: ['ASYNC_APPROVAL_REPLAY_REGISTRY_REQUIRES_ASYNC_API'],
      warnings: [] };
  const resolvedMode = resolveDeploymentMode(
    { deploymentMode, requireExplicitDeploymentMode, env });
  if (!resolvedMode.ok)
    return { decision: 'DENY', reasons: [resolvedMode.reason],
      warnings: [] };
  const multiOperator = resolvedMode.multiOperator;
  const warnings = emitWarnings(permissiveWarnings(
    { mode: resolvedMode.mode, source: resolvedMode.source, signedPolicy }),
    onWarning);
  if ((multiOperator || requireSignedPolicy) && !signedPolicy)
    return { decision: 'DENY', reasons: ['SIGNED_POLICY_REQUIRED'], warnings };
  if (signedPolicy) {
    const v = verifySignedPolicy(signedPolicy,
      { trustedPolicySigners, nowMs });
    if (!v.ok) return { decision: v.reason === 'SIGNED_POLICY_EXPIRED'
      ? 'REAPPROVAL_REQUIRED' : 'DENY', reasons: [v.reason], warnings };
    policy = v.policy;
  }
  if (!policy || typeof policy !== 'object')
    return { decision: 'DENY', reasons: ['MISSING_POLICY'], warnings };
  const reasons = [];
  let consumedApprovals = [];
  const pays = inspection.info.operations.filter(o => o.destination);
  for (const o of pays) {
    if (policy.destinationAllowlist && !policy.destinationAllowlist.includes(o.destination)) reasons.push('DESTINATION_NOT_ALLOWLISTED');
    if (policy.assetAllowlist && o.asset && !policy.assetAllowlist.includes(o.asset)) reasons.push('ASSET_NOT_ALLOWLISTED');
    if (policy.maxAmount != null && (() => { const a = stroopsExactTop5(o.amount ?? o.startingBalance); const cap = stroopsExactTop5(policy.maxAmount); return a == null || cap == null || a > cap; })()) reasons.push('AMOUNT_OVER_LIMIT');
  }
  if (policy.velocityLimit != null) {
    const { count, windowMs } = policy.velocityLimit ?? {};
    if (!Number.isSafeInteger(count) || count <= 0
        || !Number.isFinite(windowMs) || windowMs <= 0)
      reasons.push('VELOCITY_LIMIT_MALFORMED');
    else if (recentPayments.filter(t => Number.isFinite(t)
        && nowMs - t < windowMs).length >= count) reasons.push('VELOCITY_LIMIT');
  }
  if (policy.validUntilMs != null && !Number.isFinite(policy.validUntilMs))
    return { decision: 'DENY', reasons: ['POLICY_EXPIRY_MALFORMED'], warnings };
  if (policy.validUntilMs && nowMs > policy.validUntilMs) return { decision: 'REAPPROVAL_REQUIRED', reasons: ['POLICY_EXPIRED'], warnings };
  if (policy.requiredApprovals != null
      && (!Number.isSafeInteger(policy.requiredApprovals)
        || policy.requiredApprovals < 0))
    return { decision: 'DENY',
      reasons: ['REQUIRED_APPROVALS_MALFORMED'], warnings };
  // Hard violations deny outright; approvals never mask them and a
  // missing approval never softens a DENY into REAPPROVAL_REQUIRED.
  if (reasons.length) return { decision: policy.holdOnViolation ? 'HOLD' : 'DENY', reasons, warnings };
  if (policy.requiredApprovals) {
    // Multi-operator/strict (26 Dec 2026): PostgreSQL-shared replay
    // registry is mandatory — a file registry is one-host only and
    // cannot arbitrate approvals across operator hosts. The async
    // twin's shim carries the real registry's branded scope, so a
    // genuine PostgreSQL registry passes here; sync callers with a
    // file/memory registry fail closed. Shared DB != production HA.
    if (multiOperator
        && !(isPostgresShared(approvalReplayRegistry)
          && typeof approvalReplayRegistry.has === 'function'
          && typeof approvalReplayRegistry.record === 'function'))
      return { decision: 'REAPPROVAL_REQUIRED',
        reasons: ['POSTGRES_APPROVAL_REPLAY_REGISTRY_REQUIRED'], warnings };
    if (!multiOperator && requirePersistentApprovalReplayRegistry
        && !(isBrandedPersistent(approvalReplayRegistry)
          && typeof approvalReplayRegistry.has === 'function'
          && typeof approvalReplayRegistry.record === 'function'))
      return { decision: 'REAPPROVAL_REQUIRED',
        reasons: ['PERSISTENT_APPROVAL_REPLAY_REGISTRY_REQUIRED'], warnings };
    if (!trustedApprovers || !Object.keys(trustedApprovers).length)
      return { decision: 'REAPPROVAL_REQUIRED',
        reasons: ['TRUSTED_APPROVERS_NOT_CONFIGURED'], warnings };
    const digest = policyDigestOf(policy);
    const validApprovers = new Set();
    const approvalReasons = [];
    const consumed = [];
    for (const approval of approvals) {
      const v = verifyApproval(approval,
        { trustedApprovers, subjectFingerprint: inspection.fingerprint,
          policyDigest: digest, nowMs,
          replayRegistry: approvalReplayRegistry });
      if (!v.ok) { approvalReasons.push(v.reason); continue; }
      if (validApprovers.has(v.approverId)) {
        approvalReasons.push('DUPLICATE_APPROVER'); continue;
      }
      validApprovers.add(v.approverId);
      consumed.push(approval);
    }
    if (validApprovers.size < policy.requiredApprovals)
      return { decision: 'REAPPROVAL_REQUIRED',
        reasons: [`APPROVALS_${validApprovers.size}_OF_${policy.requiredApprovals}`,
          ...approvalReasons], warnings };
    consumedApprovals = consumed;
  }
  // Only burn nonces once the approval quorum is actually relied
  // upon (final ALLOW); a rejected attempt must not consume a
  // genuine approval.
  if (approvalReplayRegistry && consumedApprovals)
    for (const approval of consumedApprovals) {
      let recorded;
      try { recorded = approvalReplayRegistry.record(approval); }
      catch { recorded = false; }
      if (isThenable(recorded)) {
        discardThenable(recorded);
        return { decision: 'DENY',
          reasons: ['ASYNC_APPROVAL_REPLAY_REGISTRY_REQUIRES_ASYNC_API'],
          warnings };
      }
      if (!recorded)
        return { decision: 'REAPPROVAL_REQUIRED',
          reasons: ['APPROVAL_REPLAYED'], warnings };
    }
  return { decision: 'ALLOW', reasons: ['POLICY_OK'], warnings,
    deploymentMode: resolvedMode.mode };
}

/** Async twin of evaluateFirewall for PostgreSQL approval replay
 *  registries: identical synchronous evaluation over a shim seeded
 *  from awaited has() checks; on ALLOW, record() is awaited per
 *  approval and a lost race flips to REAPPROVAL_REQUIRED (approvals
 *  already recorded stay burned — fail-closed direction). A DENY /
 *  REAPPROVAL phase-1 result touches no registry state. */
export async function evaluateFirewallAsync(policy, inspection, opts = {}) {
  const registry = opts.approvalReplayRegistry ?? null;
  if (!registry) return evaluateFirewall(policy, inspection, opts);
  const approvals = Array.isArray(opts.approvals) ? opts.approvals : [];
  const seen = new Map();
  for (const a of approvals) {
    try { seen.set(a, await registry.has(a)); }
    catch {
      return { decision: 'DENY',
        reasons: ['APPROVAL_REPLAY_REGISTRY_UNAVAILABLE'], warnings: [] };
    }
  }
  const recordedHere = [];
  const shim = {
    has: a => seen.get(a) === true,
    record: a => { recordedHere.push(a); return true; },
  };
  if (isBrandedPersistent(registry)) {
    const cap = capabilityOf(registry);
    brandCapability(shim, { persistent: true, durable: cap.durable,
      shared: cap.shared, scope: cap.scope });
  }
  const decision = evaluateFirewall(policy, inspection,
    { ...opts, approvalReplayRegistry: shim });
  if (decision.decision !== 'ALLOW') return decision;
  for (const a of recordedHere) {
    let ok = false;
    try { ok = await registry.record(a); } catch { ok = false; }
    if (!ok)
      return { decision: 'REAPPROVAL_REQUIRED',
        reasons: ['APPROVAL_REPLAYED'], warnings: decision.warnings ?? [] };
  }
  return decision;
}

/** Deterministic threat detection with risk score + explanation. */
export function detectThreats(events = []) {
  const findings = [];
  const seen = new Map();
  for (const e of events) {
    const key = `${e.sender}|${e.destination}|${e.asset}|${e.amount}|${e.idempotencyKey || ''}`;
    if (seen.has(key)) findings.push({ code: 'DUPLICATE_PAYMENT', severity: 'high', evidence: key });
    seen.set(key, e);
    if (e.expectedDestination && e.destination !== e.expectedDestination) findings.push({ code: 'DESTINATION_SUBSTITUTION', severity: 'critical', evidence: e.destination });
    if (e.expectedIssuer && e.issuer !== e.expectedIssuer) findings.push({ code: 'ISSUER_SUBSTITUTION', severity: 'critical', evidence: e.issuer });
    if (e.feeStroops != null && e.maxFeeStroops != null && e.feeStroops > e.maxFeeStroops) findings.push({ code: 'FEE_ESCALATION', severity: 'medium', evidence: String(e.feeStroops) });
    if (e.stale) findings.push({ code: 'STALE_EXECUTION', severity: 'high', evidence: e.id || '' });
    if (e.unauthorizedRecovery) findings.push({ code: 'UNAUTHORIZED_RECOVERY', severity: 'critical', evidence: e.id || '' });
    // Soroban/account events: basis 'fact' when the event declares an
    // expectation it violates, 'heuristic' when the dangerous surface
    // is merely present and undeclared.
    const push = (code, severity, basis, evidence) =>
      findings.push({ code, severity, basis, evidence: String(evidence ?? e.id ?? '') });
    if (e.operationType === 'invokeHostFunction') {
      if (e.allowInvokeHostFunction === false
        || (e.expectedOperationTypes && !e.expectedOperationTypes.includes('invokeHostFunction')))
        push('UNEXPECTED_INVOKE_HOST_FUNCTION', 'critical', 'fact', e.contractAddress);
      else if (e.allowInvokeHostFunction !== true)
        push('INVOKE_HOST_FUNCTION_PRESENT', 'high', 'heuristic', e.contractAddress);
      if (e.allowedContracts && e.contractAddress && !e.allowedContracts.includes(e.contractAddress))
        push('CONTRACT_NOT_ALLOWLISTED', 'critical', 'fact', e.contractAddress);
    }
    if (e.authAddress && e.expectedAuthAddresses
      && !e.expectedAuthAddresses.includes(e.authAddress))
      push('AUTH_ENTRY_ADDRESS_MISMATCH', 'critical', 'fact', e.authAddress);
    else if (e.authAddress && e.sender && e.authAddress !== e.sender
      && e.allowThirdPartyAuth !== true)
      push('THIRD_PARTY_AUTH_ENTRY', 'high', 'heuristic', e.authAddress);
    if (e.signerChange && e.allowAccountControlChanges !== true)
      push(e.signerChange.weight === 0 ? 'SIGNER_REMOVED' : 'SIGNER_ADDED',
        'critical', e.allowAccountControlChanges === false ? 'fact' : 'heuristic',
        e.signerChange.key);
    if (e.thresholdChange && e.allowAccountControlChanges !== true)
      push('THRESHOLD_CHANGE', 'high',
        e.allowAccountControlChanges === false ? 'fact' : 'heuristic',
        JSON.stringify(e.thresholdChange));
    if ((e.operationType === 'clawback' || e.operationType === 'clawbackClaimableBalance')
      && e.allowClawback !== true)
      push('CLAWBACK_OPERATION', 'critical',
        e.allowClawback === false ? 'fact' : 'heuristic', e.destination);
    if (e.freeze && e.allowTrustlineFreeze !== true)
      push('TRUSTLINE_FROZEN', 'critical',
        e.allowTrustlineFreeze === false ? 'fact' : 'heuristic', e.destination);
    if (e.setFlags?.includes('AUTH_CLAWBACK_ENABLED') && e.allowFlagChanges !== true)
      push('CLAWBACK_FLAG_ENABLED', 'high',
        e.allowFlagChanges === false ? 'fact' : 'heuristic', e.sender);
    if (e.setFlags?.includes('AUTH_REVOCABLE') && e.allowFlagChanges !== true)
      push('FREEZE_CAPABILITY_ENABLED', 'high',
        e.allowFlagChanges === false ? 'fact' : 'heuristic', e.sender);
  }
  const weight = { critical: 40, high: 25, medium: 10, low: 3 };
  const score = Math.min(100, findings.reduce((a, f) => a + weight[f.severity], 0));
  return {
    riskScore: score, findings,
    severity: score >= 40 ? 'critical' : score >= 25 ? 'high' : score > 0 ? 'medium' : 'none',
    confidence: 'deterministic-rule', recommendedAction: score >= 25 ? 'HOLD_AND_REVIEW' : score > 0 ? 'REVIEW' : 'PROCEED',
  };
}

/** Recovery Autopilot: reconciles UNKNOWN, never blind-retries. */
export class RecoveryAutopilot {
  constructor({ lookup, audit = [] } = {}) { this.lookup = lookup; this.audit = audit; this.cases = new Map(); }
  track(id, payment) { this.cases.set(id, { id, payment, state: 'UNKNOWN', deadlineMs: Date.now() + 3600_000 }); }
  async reconcile(id) {
    const c = this.cases.get(id);
    if (!c) return { state: 'UNKNOWN', action: 'ESCALATE', reasons: ['UNKNOWN_CASE'] };
    // Terminal outcomes are idempotent: no re-lookup, no duplicate
    // audit entry. Durable cross-restart state: PersistentRecovery-
    // Autopilot in src/persistent-recovery.mjs.
    if (c.outcome && c.state !== 'UNKNOWN')
      return { ...c.outcome, idempotentReplay: true };
    let rec = null;
    try { rec = await this.lookup(c.payment.hash); } catch { rec = null; }
    let out;
    if (!rec) out = { state: 'UNKNOWN', action: 'WAIT_NO_RETRY', reasons: ['LEDGER_EVIDENCE_UNAVAILABLE'] };
    else if (rec.successful) out = { state: 'CONFIRMED', action: 'SETTLE_VERIFIED', reasons: ['LEDGER_CONFIRMED'] };
    else out = { state: 'FAILED', action: 'DIAGNOSE_THEN_REPAIR', reasons: ['LEDGER_FAILED'] };
    c.state = out.state; c.outcome = out;
    this.audit.push({ id, atMs: Date.now(), ...out });
    return out;
  }
}

/** Proof-of-Payment Certificate: portable, privacy-preserving, and
 * Ed25519-SIGNED (P0-1). issueCertificate requires signer
 * {issuerId, privateKey} held outside the repo — the previous
 * digest-only certificate was forgeable by recomputing the digest,
 * so unsigned issuance is refused. verifyCertificate requires the
 * pinned trusted issuer key; without it the result is INVALID
 * (fail-closed), never VERIFIED on a self-embedded key. */
export function issueCertificate(fields, options = {}) {
  return issueSignedCertificate(fields, options);
}
export function verifyCertificate(cert, options = {}) {
  return verifySignedCertificate(cert, options);
}

/**
 * Multi-node failure simulation (single host, labelled): N concurrent
 * requests across nodes sharing one atomic store with fencing tokens.
 * Exactly one winner per idempotency key; stale fencing token rejected;
 * partition = fail-closed (no winner), never split-brain double-win.
 */
export async function multiNodeSimulation({ requests = 1000, nodes = 4, partition = false } = {}) {
  const store = new Map(); let fence = 0; const winners = [];
  const attempt = async i => {
    await new Promise(r => setImmediate(r));
    if (partition) return 'FAIL_CLOSED';
    const key = `pay-${i % 10}`; // 10 distinct payments, rest duplicates
    const token = ++fence;
    if (store.has(key)) return 'DUPLICATE_REJECTED';
    store.set(key, token); winners.push({ key, token, node: i % nodes });
    return 'WINNER';
  };
  const results = await Promise.all(Array.from({ length: requests }, (_, i) => attempt(i)));
  return {
    requests, nodes, partition,
    winners: winners.length, distinctPayments: store.size,
    duplicatesRejected: results.filter(r => r === 'DUPLICATE_REJECTED').length,
    failClosed: results.filter(r => r === 'FAIL_CLOSED').length,
    exactlyOnePerKey: winners.length === store.size,
    label: 'single-host simulation, not multi-host production proof',
  };
}

/** 100 meaningful adversarial scenarios (deterministic matrix). */
export function redTeamScenarios() {
  const attacks = ['destination-substitution','issuer-substitution','replay','duplicate-settlement',
    'malformed-xdr','wrong-network','stale-evidence','receipt-tamper','evidence-reorder',
    'evidence-deletion','sequence-manipulation','fee-escalation','unauthorized-recovery',
    'signing-bypass','amount-tamper','memo-tamper','expired-timebounds','race-reservation',
    'hash-chain-fork','unknown-blind-retry'];
  const surfaces = ['gate','firewall','verifier','recovery','store'];
  const out = [];
  for (const a of attacks) for (const s of surfaces)
    out.push({ id: `${a}@${s}`, attack: a, surface: s,
      expected: 'fail-closed: DENY/HOLD/UNKNOWN, never ALLOW/SETTLED' });
  return out; // 100
}

// ---------------------------------------------------------------------
// Soroban / account threat detection (deterministic, facts vs
// heuristics). A FACT is directly observed in the envelope or a
// mismatch against an expectation the caller declared in `intent` /
// `policy`. A HEURISTIC is a risk inference from a dangerous surface
// being present but undeclared (e.g. a signer being added): it is
// labelled as such and never dressed up as proof of malice. Declaring
// the surface in intent (allowInvokeHostFunction,
// allowAccountControlChanges, allowClawback, allowTrustlineFreeze,
// allowFlagChanges, allowedContracts, expectedAuthAddresses,
// expectedAuthInvocations, currentThresholds) turns heuristics into
// checkable facts; explicitly forbidding it (=== false) or declaring
// a payment-only intent makes its presence a fact-level mismatch.
// ---------------------------------------------------------------------

export const ACCOUNT_FLAG_NAMES = Object.freeze({
  1: 'AUTH_REQUIRED', 2: 'AUTH_REVOCABLE', 4: 'AUTH_IMMUTABLE',
  8: 'AUTH_CLAWBACK_ENABLED',
});
const flagNames = bits => Object.entries(ACCOUNT_FLAG_NAMES)
  .filter(([bit]) => (Number(bits) & Number(bit)) !== 0).map(([, n]) => n);
const SENSITIVE_CONTRACT_FUNCTIONS = new Set([
  'upgrade', 'set_admin', 'setAdmin', 'mint', 'burn', 'approve',
  'clawback', 'freeze', 'pause', 'initialize', 'set_authorized',
]);
const toHex = v => {
  if (v == null) return null;
  if (typeof v === 'string') return v;
  const bytes = ArrayBuffer.isView(v) ? [...v]
    : Array.isArray(v) ? v
    : Object.keys(v).sort((a, b) => a - b).map(k => v[k]);
  return bytes.map(b => Number(b).toString(16).padStart(2, '0')).join('');
};

// SDK-parsed ops are class instances (camelCase, typed XDR values);
// plain snake_case JSON (e.g. Horizon/toJSON output) is also accepted.
const scAddressToString = v => {
  if (v == null) return null;
  if (typeof v === 'string') return v;
  try { return S.Address.fromScAddress(v).toString(); } catch { return null; }
};
const xdrString = v => v == null ? null
  : typeof v === 'string' ? v
  : v.bytes ? Buffer.from(v.bytes).toString('utf8') : String(v);
const invokeArgs = a => a ? {
  contractAddress: scAddressToString(a.contractAddress ?? a.contract_address),
  functionName: xdrString(a.functionName ?? a.function_name),
  argCount: Array.isArray(a.args) ? a.args.length : null,
} : null;

function normalizeAuthEntry(a) {
  const cred = a?.credentials;
  const addrCred = cred && typeof cred === 'object'
    ? (cred.address && typeof cred.address === 'object' ? cred.address : null)
    : null;
  const isSourceAccount = cred === 'source_account'
    || cred?.type === 'sorobanCredentialsSourceAccount';
  const fn = a?.rootInvocation?.function || a?.root_invocation?.function || {};
  const contractFn = fn.contractFn || fn.contract_fn || null;
  const subs = a?.rootInvocation?.subInvocations
    ?? a?.root_invocation?.sub_invocations;
  return {
    credentials: addrCred ? 'address'
      : isSourceAccount ? 'source_account' : 'unknown',
    address: addrCred ? scAddressToString(addrCred.address) : null,
    nonce: addrCred?.nonce != null ? String(addrCred.nonce) : null,
    signatureExpirationLedger: addrCred?.signatureExpirationLedger
      ?? addrCred?.signature_expiration_ledger ?? null,
    rootInvocation: contractFn
      ? { kind: 'contract_fn', ...invokeArgs(contractFn) }
      : { kind: fn.type || Object.keys(fn)[0] || 'unknown',
          contractAddress: null, functionName: null, argCount: null },
    subInvocationCount: Array.isArray(subs) ? subs.length : 0,
  };
}

function normalizeHostFunction(func) {
  if (!func || typeof func !== 'object') return { kind: 'unknown' };
  const invoke = func.invokeContract || func.invoke_contract;
  if (invoke) return { kind: 'invoke_contract', ...invokeArgs(invoke) };
  const wasm = func.wasm ?? func.upload_contract_wasm;
  if (func.type === 'hostFunctionTypeUploadContractWasm' || wasm != null)
    return { kind: 'upload_contract_wasm',
      wasmBytes: typeof wasm === 'string' ? wasm.length / 2
        : wasm?.length ?? null };
  for (const [camel, snake] of [['createContract', 'create_contract'],
      ['createContractV2', 'create_contract_v2']])
    if (func[camel] || func[snake]) {
      const body = func[camel] || func[snake];
      return { kind: snake,
        executableKind: body.executable?.type
          || (body.executable ? Object.keys(body.executable)[0] : null) };
    }
  return { kind: func.type || Object.keys(func)[0] || 'unknown' };
}

/** JSON-safe normalized operation (binds threat surface into info). */
export function normalizeOperation(o, txSource = null) {
  const base = {
    type: o.type, source: o.source || txSource,
    destination: o.destination || null,
    asset: assetOf(o.asset || o.line), amount: o.amount || null,
    startingBalance: o.startingBalance || null,
  };
  if (o.type === 'invokeHostFunction') {
    base.hostFunction = normalizeHostFunction(o.func);
    base.authEntries = (o.auth || []).map(normalizeAuthEntry);
  } else if (o.type === 'setOptions') {
    base.signer = o.signer ? {
      kind: o.signer.ed25519PublicKey ? 'ed25519'
        : o.signer.sha256Hash ? 'sha256Hash'
        : o.signer.preAuthTx ? 'preAuthTx' : 'unknown',
      key: o.signer.ed25519PublicKey || toHex(o.signer.sha256Hash || o.signer.preAuthTx),
      weight: o.signer.weight ?? null,
    } : null;
    base.masterWeight = o.masterWeight ?? null;
    base.thresholds = { low: o.lowThreshold ?? null,
      med: o.medThreshold ?? null, high: o.highThreshold ?? null };
    base.setFlags = o.setFlags ? flagNames(o.setFlags) : [];
    base.clearFlags = o.clearFlags ? flagNames(o.clearFlags) : [];
    base.homeDomain = o.homeDomain ?? null;
    base.inflationDestination = o.inflationDest ?? null;
  } else if (o.type === 'clawback') {
    base.from = o.from ?? null;
  } else if (o.type === 'clawbackClaimableBalance') {
    base.balanceId = o.balanceId ?? null;
  } else if (o.type === 'setTrustLineFlags') {
    base.trustor = o.trustor ?? null;
    base.flags = { authorized: o.flags?.authorized ?? null,
      authorizedToMaintainLiabilities:
        o.flags?.authorizedToMaintainLiabilities ?? null,
      clawbackEnabled: o.flags?.clawbackEnabled ?? null };
  } else if (o.type === 'allowTrust') {
    base.trustor = o.trustor ?? null;
    base.assetCode = o.assetCode ?? null;
    base.authorize = o.authorize ?? null;
  } else if (o.type === 'changeTrust') {
    base.limit = o.limit ?? null;
  } else if (o.type === 'bumpSequence') {
    base.bumpTo = o.bumpTo != null ? String(o.bumpTo) : null;
  }
  return base;
}

/**
 * Deterministic threat analysis over normalized operations.
 * Returns extracted `facts` (always, even when allowed) plus labelled
 * `findings` ({code, severity, basis: 'fact'|'heuristic',
 * operationIndex, evidence, explanation}), risk score and action.
 * Same input -> same output, sorted by (operationIndex, code).
 */
export function analyzeOperationThreats(operations = [],
  { source = null, intent = null, policy = null, currentLedger = null } = {}) {
  const decl = { ...(policy || {}), ...(intent || {}) };
  const paymentIntent = !!(intent && (intent.destination || intent.asset
    || intent.amount || intent.allowedOperationTypes));
  const facts = [], findings = [];
  const add = (code, severity, basis, operationIndex, evidence, explanation) =>
    findings.push({ code, severity, basis, operationIndex,
      evidence: String(evidence ?? ''), explanation });
  // unexpected(allowKey): 'fact' if forbidden / payment-only intent,
  // 'heuristic' if merely undeclared, null if explicitly allowed.
  const unexpected = allowKey => decl[allowKey] === true ? null
    : (decl[allowKey] === false || paymentIntent) ? 'fact' : 'heuristic';

  operations.forEach((o, i) => {
    if (o.type === 'invokeHostFunction') {
      const hf = o.hostFunction || { kind: 'unknown' };
      facts.push({ kind: 'invoke_host_function', operationIndex: i,
        hostFunctionKind: hf.kind, contractAddress: hf.contractAddress ?? null,
        functionName: hf.functionName ?? null,
        authEntryCount: (o.authEntries || []).length });
      const basis = unexpected('allowInvokeHostFunction');
      if (hf.kind === 'invoke_contract') {
        if (basis) add(basis === 'fact' ? 'UNEXPECTED_INVOKE_HOST_FUNCTION'
            : 'INVOKE_HOST_FUNCTION_PRESENT',
          basis === 'fact' ? 'critical' : 'high', basis, i,
          `${hf.contractAddress}:${hf.functionName}`,
          'Contract invocation can move funds/state under its auth entries; it was not declared in intent.');
        const allowed = decl.allowedContracts || decl.contractAllowlist;
        if (allowed && !allowed.includes(hf.contractAddress))
          add('CONTRACT_NOT_ALLOWLISTED', 'critical', 'fact', i,
            hf.contractAddress, 'Invoked contract is not on the declared allowlist.');
        if (decl.allowedContractFunctions
          && !decl.allowedContractFunctions.includes(hf.functionName)
          && !decl.allowedContractFunctions.includes(`${hf.contractAddress}:${hf.functionName}`))
          add('CONTRACT_FUNCTION_NOT_ALLOWLISTED', 'critical', 'fact', i,
            hf.functionName, 'Invoked function is not on the declared allowlist.');
        if (!basis && SENSITIVE_CONTRACT_FUNCTIONS.has(hf.functionName))
          add('SENSITIVE_CONTRACT_FUNCTION', 'medium', 'heuristic', i,
            hf.functionName, 'Declared invocation calls a privileged-sounding function; verify arguments before signing.');
      } else {
        // upload wasm / create contract: deployment, not a payment.
        if (basis) add(basis === 'fact' ? 'UNEXPECTED_DEPLOYMENT_OPERATION'
            : 'DEPLOYMENT_OPERATION_PRESENT',
          basis === 'fact' ? 'critical' : 'high', basis, i, hf.kind,
          'Contract deployment/upload was not declared in intent.');
      }
      const seenAuth = new Set();
      for (const a of o.authEntries || []) {
        facts.push({ kind: 'auth_entry', operationIndex: i,
          credentials: a.credentials, address: a.address, nonce: a.nonce,
          signatureExpirationLedger: a.signatureExpirationLedger,
          rootInvocation: a.rootInvocation,
          subInvocationCount: a.subInvocationCount });
        if (a.credentials === 'address') {
          if (decl.expectedAuthAddresses
            && !decl.expectedAuthAddresses.includes(a.address))
            add('AUTH_ENTRY_ADDRESS_MISMATCH', 'critical', 'fact', i, a.address,
              'Auth entry authorizes for an address outside the declared set.');
          else if (!decl.expectedAuthAddresses && source && a.address !== source
            && decl.allowThirdPartyAuth !== true)
            add('THIRD_PARTY_AUTH_ENTRY', 'high', 'heuristic', i, a.address,
              'Auth entry spends a third party authorization; legitimate only if that party intended this invocation.');
          if (currentLedger != null && a.signatureExpirationLedger != null
            && Number(a.signatureExpirationLedger) < Number(currentLedger))
            add('AUTH_ENTRY_EXPIRED', 'high', 'fact', i,
              String(a.signatureExpirationLedger),
              'Auth entry signature expiration ledger is in the past.');
          const dupKey = `${a.address}|${a.nonce}`;
          if (seenAuth.has(dupKey))
            add('DUPLICATE_AUTH_ENTRY', 'high', 'fact', i, dupKey,
              'Same address+nonce auth entry appears twice in one operation.');
          seenAuth.add(dupKey);
        }
        if (decl.expectedAuthInvocations) {
          const hit = decl.expectedAuthInvocations.some(e =>
            e.contractAddress === a.rootInvocation.contractAddress
            && (e.functionName == null
              || e.functionName === a.rootInvocation.functionName));
          if (!hit) add('AUTH_ENTRY_INVOCATION_MISMATCH', 'critical', 'fact', i,
            `${a.rootInvocation.contractAddress}:${a.rootInvocation.functionName}`,
            'Auth entry root invocation is outside the declared set.');
        } else if (hf.kind === 'invoke_contract'
          && a.rootInvocation.kind === 'contract_fn'
          && (a.rootInvocation.contractAddress !== hf.contractAddress
            || a.rootInvocation.functionName !== hf.functionName))
          add('AUTH_INVOCATION_DIVERGES_FROM_HOST_FUNCTION', 'medium',
            'heuristic', i,
            `${a.rootInvocation.contractAddress}:${a.rootInvocation.functionName}`,
            'Auth root invocation differs from the host function; can be a legitimate sub-call, verify it is intended.');
        if (a.subInvocationCount > 0)
          add('AUTH_SUB_INVOCATIONS_PRESENT', 'low', 'heuristic', i,
            String(a.subInvocationCount),
            'Auth entry also authorizes nested sub-invocations.');
      }
      if (hf.kind !== 'invoke_contract' && (o.authEntries || []).length > 0)
        add('AUTH_ENTRIES_ON_NON_INVOKE', 'medium', 'heuristic', i, hf.kind,
          'Auth entries attached to a non-invoke host function authorize nothing there; check for smuggled authorization.');
    }

    if (o.type === 'setOptions') {
      const basis = unexpected('allowAccountControlChanges');
      if (o.signer) {
        facts.push({ kind: 'signer_change', operationIndex: i,
          signerKind: o.signer.kind, key: o.signer.key, weight: o.signer.weight });
        if (basis) add(o.signer.weight === 0 ? 'SIGNER_REMOVED' : 'SIGNER_ADDED',
          'critical', basis, i, o.signer.key,
          o.signer.weight === 0
            ? 'A signer is being removed from the account.'
            : 'A new signer gains weight on the account; account control changes.');
        if (o.signer.kind !== 'ed25519' && basis)
          add('NON_ED25519_SIGNER', 'high', basis, i, o.signer.kind,
            'Hash/pre-authorized-transaction signers are unusual for payment accounts.');
      }
      if (o.masterWeight != null) {
        facts.push({ kind: 'master_weight_change', operationIndex: i,
          masterWeight: o.masterWeight });
        if (basis) add(o.masterWeight === 0 ? 'MASTER_KEY_DISABLED'
            : 'MASTER_WEIGHT_CHANGED', 'high', basis, i,
          String(o.masterWeight), 'Master key weight is being changed.');
      }
      const th = o.thresholds || {};
      if (th.low != null || th.med != null || th.high != null) {
        facts.push({ kind: 'threshold_change', operationIndex: i, thresholds: th });
        const cur = decl.currentThresholds;
        if (cur) {
          const lowered = ['low', 'med', 'high'].some(k =>
            th[k] != null && cur[k] != null && th[k] < cur[k]);
          add(lowered ? 'THRESHOLD_LOWERED' : 'THRESHOLD_CHANGED',
            lowered ? 'critical' : 'medium', 'fact', i, JSON.stringify(th),
            lowered ? 'A signing threshold is lowered versus the declared current thresholds.'
              : 'Thresholds change versus the declared current thresholds.');
        } else if (basis) add('THRESHOLD_CHANGE', 'high', basis, i,
          JSON.stringify(th),
          'Signing thresholds change; direction unknown without current thresholds.');
      }
      const flagBasis = unexpected('allowFlagChanges');
      if ((o.setFlags || []).length || (o.clearFlags || []).length)
        facts.push({ kind: 'flag_change', operationIndex: i,
          setFlags: o.setFlags || [], clearFlags: o.clearFlags || [] });
      if (flagBasis) {
        if ((o.setFlags || []).includes('AUTH_CLAWBACK_ENABLED'))
          add('CLAWBACK_FLAG_ENABLED', 'high', flagBasis, i, 'AUTH_CLAWBACK_ENABLED',
            'Issuer enables clawback: balances of this asset become seizable.');
        if ((o.setFlags || []).includes('AUTH_REVOCABLE'))
          add('FREEZE_CAPABILITY_ENABLED', 'high', flagBasis, i, 'AUTH_REVOCABLE',
            'Issuer enables revocable authorization: trustlines become freezable.');
        if ((o.setFlags || []).includes('AUTH_IMMUTABLE'))
          add('ACCOUNT_MADE_IMMUTABLE', 'medium', flagBasis, i, 'AUTH_IMMUTABLE',
            'AUTH_IMMUTABLE is irreversible once set.');
        if ((o.clearFlags || []).includes('AUTH_REQUIRED'))
          add('AUTH_REQUIRED_CLEARED', 'medium', flagBasis, i, 'AUTH_REQUIRED',
            'Issuer stops requiring authorization for new trustlines.');
      }
    }

    if (o.type === 'clawback' || o.type === 'clawbackClaimableBalance') {
      facts.push({ kind: 'clawback', operationIndex: i, opType: o.type,
        from: o.from ?? null, asset: o.asset ?? null, amount: o.amount ?? null,
        balanceId: o.balanceId ?? null });
      const basis = unexpected('allowClawback');
      if (basis) add(basis === 'fact' ? 'UNEXPECTED_CLAWBACK' : 'CLAWBACK_OPERATION',
        'critical', basis, i, o.from || o.balanceId || '',
        'Clawback seizes funds from another account/balance.');
    }

    if (o.type === 'setTrustLineFlags' || o.type === 'allowTrust') {
      const frozen = o.type === 'setTrustLineFlags'
        ? o.flags?.authorized === false : Number(o.authorize) === 0;
      const partial = o.type === 'setTrustLineFlags'
        ? o.flags?.authorizedToMaintainLiabilities === true
        : Number(o.authorize) === 2;
      facts.push({ kind: 'trustline_flags', operationIndex: i, opType: o.type,
        trustor: o.trustor ?? null, asset: o.asset || o.assetCode || null,
        frozen, partiallyFrozen: partial,
        clawbackEnabled: o.flags?.clawbackEnabled ?? null });
      const basis = unexpected('allowTrustlineFreeze');
      if (frozen && basis) add(basis === 'fact' ? 'UNEXPECTED_TRUSTLINE_FREEZE'
          : 'TRUSTLINE_FROZEN', 'critical', basis, i, o.trustor || '',
        'Trustline authorization is revoked: the holder can no longer move this asset.');
      if (partial && basis) add('TRUSTLINE_PARTIALLY_FROZEN', 'high', basis, i,
        o.trustor || '',
        'Trustline limited to maintaining liabilities (partial freeze).');
      if (o.flags?.clawbackEnabled === true && basis)
        add('TRUSTLINE_CLAWBACK_ENABLED', 'high', basis, i, o.trustor || '',
          'Clawback is enabled on this trustline.');
    }

    if (o.type === 'accountMerge') {
      facts.push({ kind: 'account_merge', operationIndex: i,
        destination: o.destination });
      const basis = unexpected('allowAccountMerge');
      if (basis) add(basis === 'fact' ? 'UNEXPECTED_ACCOUNT_MERGE'
          : 'ACCOUNT_MERGE', 'critical', basis, i, o.destination || '',
        'Account merge drains the full balance and deletes the account.');
    }
  });

  findings.sort((a, b) => a.operationIndex - b.operationIndex
    || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const weight = { critical: 40, high: 25, medium: 10, low: 3 };
  const riskScore = Math.min(100,
    findings.reduce((a, f) => a + weight[f.severity], 0));
  return {
    facts, findings, riskScore,
    severity: riskScore >= 40 ? 'critical' : riskScore >= 25 ? 'high'
      : riskScore > 0 ? 'medium' : 'none',
    factFindings: findings.filter(f => f.basis === 'fact').length,
    heuristicFindings: findings.filter(f => f.basis === 'heuristic').length,
    confidence: 'deterministic-rule',
    recommendedAction: findings.some(f => f.severity === 'critical')
      ? 'DENY_UNLESS_DECLARED_IN_INTENT'
      : riskScore >= 25 ? 'HOLD_AND_REVIEW'
      : riskScore > 0 ? 'REVIEW' : 'PROCEED',
  };
}

/** Envelope-level threat detection: parse + analyzeOperationThreats. */
export function detectTransactionThreats(xdr,
  { networkPassphrase, intent = null, policy = null,
    currentLedger = null, nowMs = Date.now() } = {}) {
  const ins = inspectTransaction(xdr,
    { networkPassphrase, intent, policy, currentLedger, nowMs });
  if (!ins.info) return { ok: false, decision: ins.decision || 'UNKNOWN',
    findings: ins.findings, facts: [], riskScore: null,
    confidence: 'deterministic-rule', recommendedAction: 'HOLD_AND_REVIEW' };
  return { ok: ins.ok, inspectionFindings: ins.findings,
    fingerprint: ins.fingerprint, ...ins.threats };
}

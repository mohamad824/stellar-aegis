// Ecosystem-native assurance layer (25 Dec 2026).
//
// Praesidium complements Stellar infrastructure; it does not replace
// the Stellar Disbursement Platform (SDP), Stellar RPC/Horizon, the
// Stellar SDK, wallets, signers, or submission services. This module
// adds the differentiating layer around an existing payment system:
// policy-as-code, cross-system idempotency, independent reconciliation,
// verifiable receipts, an execution authorization gate, and external
// infrastructure adapters (SDP-shaped events included).
//
// Honest boundary: the SDP adapter maps real SDP payment JSON into
// Praesidium engines and was exercised against an operator-run local
// SDP 7.2.0 testnet deployment (docs/SDP-LIVE-DEPLOYMENT-20261225.md);
// that is not a third-party tenant or production integration claim.
// Comparative results are labelled simulation of a submission-only
// baseline model, not measurements of SDP itself.
import { canonicalJson } from './chain.mjs';
import { sha256Hex } from './sha256.mjs';
import { DuplicateGuard, payoutDigest } from './engines/guard.mjs';
import { assertNoSecret } from './integrations.mjs';
import { resolveDeploymentMode, permissiveWarnings, emitWarnings }
  from './deployment-mode.mjs';
import { verifyApproval, verifySignedPolicy, policyDigestOf } from './operator-auth.mjs';
import { brandCapability, capabilityOf, isBrandedPersistent, isBrandedAsync, isPostgresShared, isThenable, discardThenable }
  from './capability.mjs';
import { randomBytes } from 'node:crypto';

export const ECOSYSTEM_POSITIONING = Object.freeze({
  category: 'Independent Payment Assurance for the Stellar Ecosystem',
  tagline: 'Works with Stellar. Protects what happens around every payment.',
  complements: ['Stellar Disbursement Platform', 'Stellar RPC', 'Horizon',
    'Stellar SDK', 'wallets and signers', 'x402/MPP facilitators'],
  doesNotReplace: ['bulk payment processing', 'Stellar RPC',
    'wallet infrastructure', 'transaction submission',
    'SDP retry and channel-account management'],
});

const digest = (domain, value) =>
  sha256Hex(`stellar-praesidium/${domain}/v1\n` + canonicalJson(value));
const isStr = v => typeof v === 'string' && v.length > 0;
// Stellar amounts are int64 stroops; anything above the int64 max
// can never settle and must fail closed here, not only under a
// policy cap (differential-verification finding, 26 Dec 2026).
export const MAX_STROOPS = 9223372036854775807n;
export function stroopsOf(amount) {
  const s = String(amount ?? '');
  if (!/^\d+(\.\d{1,7})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  const stroops = BigInt(whole) * 10_000_000n
    + BigInt((frac + '0000000').slice(0, 7));
  return stroops > MAX_STROOPS ? null : stroops;
}
const amountOk = v => { const s = stroopsOf(v); return s != null && s > 0n; };

// ---------------------------------------------------------------------
// Payment instruction identity. A duplicate *business instruction*
// (same sender + idempotency key, or same external instruction id from
// another system) is a different thing from a duplicate *Stellar
// transaction hash* (the same envelope seen twice); both are tracked,
// never conflated.
export function normalizePaymentInstruction(input = {}) {
  const destination = input.destination || input.receiver || input.payTo;
  const sender = input.sender || input.source || input.from || '';
  const asset = input.asset || (input.assetCode
    ? (input.assetIssuer ? `${input.assetCode}:${input.assetIssuer}` : input.assetCode)
    : 'XLM');
  const instruction = {
    externalSystem: input.externalSystem || input.system || 'operator',
    externalId: input.externalId || input.external_id || input.id || null,
    tenant: input.tenant || 'default',
    sender, destination: destination || '',
    asset, amount: String(input.amount ?? ''),
    memo: input.memo || '',
    network: input.network || 'testnet',
    idempotencyKey: input.idempotencyKey || input.idempotency_key
      || input.externalId || input.external_id || input.id || null,
    initiatedBy: input.initiatedBy || input.initiator || null,
  };
  for (const [k, v] of Object.entries(instruction))
    if (typeof v === 'string') assertNoSecret(v, `instruction ${k}`);
  const fingerprint = payoutDigest(instruction);
  const paymentIdentity = digest('payment-identity', {
    tenant: instruction.tenant, sender: instruction.sender,
    idempotencyKey: instruction.idempotencyKey, fingerprint,
  });
  return Object.freeze({ ...instruction, fingerprint, paymentIdentity });
}

export const instructionWellFormed = i =>
  !!i && isStr(i.destination) && amountOk(i.amount) && isStr(i.asset)
  && isStr(i.idempotencyKey) && isStr(i.network);

// ---------------------------------------------------------------------
// 1. Policy-as-Code Engine. Declarative, versioned, fail-closed.
// Every decision is an immutable record bound to the exact instruction
// fingerprint and policy version; approvals must be bound to that same
// fingerprint (see ExecutionAuthorizationGate).
export function evaluatePolicy(policy, instruction, context = {}) {
  const reasons = [];
  const deny = (rule, detail) => reasons.push({ rule, effect: 'DENY', detail });
  if (!policy || typeof policy !== 'object' || !isStr(policy.version))
    deny('policy.version', 'Policy missing or unversioned; failing closed.');
  if (!instructionWellFormed(instruction))
    deny('instruction.shape', 'Instruction malformed or missing idempotency key; failing closed.');
  const p = policy || {};
  const stroops = stroopsOf(instruction?.amount);
  if (p.maxPerTransaction != null) {
    const cap = stroopsOf(p.maxPerTransaction);
    if (cap == null || stroops == null || stroops > cap)
      deny('policy.maxPerTransaction',
        `Amount ${instruction?.amount} exceeds per-transaction limit ${p.maxPerTransaction}.`);
  }
  if (Array.isArray(p.recipientAllowlist) && p.recipientAllowlist.length
      && !p.recipientAllowlist.includes(instruction?.destination))
    deny('policy.recipientAllowlist', 'Recipient is not on the allowlist.');
  if (Array.isArray(p.assetAllowlist) && p.assetAllowlist.length
      && !p.assetAllowlist.includes(instruction?.asset))
    deny('policy.assetAllowlist', `Asset ${instruction?.asset} is not allowed.`);
  if (Array.isArray(p.networkAllowlist) && p.networkAllowlist.length
      && !p.networkAllowlist.includes(instruction?.network))
    deny('policy.networkAllowlist', `Network ${instruction?.network} is not allowed.`);
  // Signed policy (optional, fail-closed): never fall back to an
  // unverified policy body when a signed policy is supplied.
  let effectivePolicy = p;
  // Deployment mode (P1, 26 Dec 2026), same contract as
  // evaluateFirewall: 'multi-operator' requires a signed policy and,
  // when approvals are required, a persistent approval replay
  // registry. Each requirement is also individually switchable via
  // context. Unknown modes fail closed.
  const resolvedMode = resolveDeploymentMode({
    deploymentMode: context.deploymentMode ?? null,
    requireExplicitDeploymentMode:
      context.requireExplicitDeploymentMode === true,
    env: context.env });
  if (!resolvedMode.ok)
    deny('policy.deploymentMode',
      `Deployment mode not safely configured (${resolvedMode.reason}); failing closed. Set deploymentMode explicitly ('multi-operator'/'strict' for shared operation).`);
  const multiOperator = resolvedMode.multiOperator;
  const warnings = emitWarnings(permissiveWarnings({
    mode: resolvedMode.mode ?? 'single-operator',
    source: resolvedMode.source,
    signedPolicy: context.signedPolicy ?? null }), context.onWarning);
  if ((multiOperator || context.requireSignedPolicy === true)
      && !context.signedPolicy)
    deny('policy.signedPolicyRequired',
      'This deployment requires a signed policy; a plain policy object is not accepted.');
  if (context.signedPolicy) {
    const v = verifySignedPolicy(context.signedPolicy,
      { trustedPolicySigners: context.trustedPolicySigners ?? null,
        nowMs: context.nowMs ?? Date.now() });
    if (!v.ok) deny('policy.signedPolicy', `Signed policy rejected: ${v.reason}.`);
    else effectivePolicy = v.policy;
  }
  const nowMs = context.nowMs ?? Date.now();
  if (!Number.isFinite(nowMs))
    deny('policy.clock', 'A finite nowMs is required; expiry cannot be checked against NaN (fail-closed).');
  const approvals = Array.isArray(context.approvals) ? context.approvals : [];
  const requiredRaw = effectivePolicy.requiredApprovals ?? p.requiredApprovals ?? 0;
  // NaN/non-integer requiredApprovals previously compared false
  // everywhere (approvers.size < NaN === false) and ALLOWed with no
  // approvals. Malformed policy numbers fail closed.
  const required = Number.isSafeInteger(requiredRaw) && requiredRaw >= 0
    ? requiredRaw : null;
  if (required === null)
    deny('policy.requiredApprovals',
      `requiredApprovals must be a non-negative integer, got ${String(requiredRaw)}; failing closed.`);
  // Authenticated approvals: Ed25519-signed objects verified against
  // pinned approver keys, bound to fingerprint + policy digest, expiry
  // and replay registry. Legacy {approver} objects are caller-asserted
  // and labelled as such; policy.requireAuthenticatedApprovals (or a
  // signed policy) makes them count for nothing.
  const requireAuth = effectivePolicy.requireAuthenticatedApprovals === true
    || !!context.signedPolicy;
  const approvers = new Set(); let authenticatedApprovals = 0;
  const authenticatedApprovalObjects = [];
  for (const a of approvals) {
    if (a && a.kind === 'praesidium-approval') {
      const v = verifyApproval(a, {
        trustedApprovers: context.trustedApprovers ?? null,
        subjectFingerprint: instruction?.fingerprint ?? null,
        policyDigest: policyDigestOf(effectivePolicy),
        nowMs,
        replayRegistry: context.approvalReplayRegistry ?? null });
      if (v.ok) { approvers.add(v.approverId); authenticatedApprovals++;
        authenticatedApprovalObjects.push(a); }
      else deny('policy.approvalAuthentication',
        `Authenticated approval rejected: ${v.reason}.`);
    } else if (!requireAuth && a && isStr(a.approver)
        && a.instructionFingerprint === instruction?.fingerprint) {
      approvers.add(a.approver);
    }
  }
  if (approvals.some(a => a && a.kind !== 'praesidium-approval'
      && a.instructionFingerprint !== instruction?.fingerprint))
    deny('policy.approvalBinding',
      'An approval is bound to different transaction content; refusing.');
  if (effectivePolicy.roleSeparation && instruction?.initiatedBy
      && approvers.has(instruction.initiatedBy))
    deny('policy.roleSeparation',
      'Initiator cannot approve their own payment (role separation).');
  if (context.approvalReplayRegistry != null
      && isBrandedAsync(context.approvalReplayRegistry))
    deny('policy.asyncApprovalReplayRegistry',
      'Async (PostgreSQL) approval replay registry supplied to synchronous evaluatePolicy; use evaluatePolicyAsync (refused before any registry write).');
  // Multi-operator/strict: PostgreSQL-shared registry mandatory
  // (file = one host only). Async twin shim carries branded scope.
  if (required > 0 && multiOperator
      && !(isPostgresShared(context.approvalReplayRegistry)
        && typeof context.approvalReplayRegistry.has === 'function'
        && typeof context.approvalReplayRegistry.record === 'function'))
    deny('policy.postgresApprovalReplayRegistry',
      'Multi-operator/strict deployment requires a PostgreSQL-shared approval replay registry (shared across hosts using the same PostgreSQL database; file registries are one-host only, in-memory forgets nonces). Use evaluatePolicyAsync with the PostgreSQL registry. Shared database is not proof of production HA.');
  else if (required > 0
      && context.requirePersistentApprovalReplayRegistry === true
      && !(isBrandedPersistent(context.approvalReplayRegistry)
        && typeof context.approvalReplayRegistry.has === 'function'
        && typeof context.approvalReplayRegistry.record === 'function'))
    deny('policy.persistentApprovalReplayRegistry',
      'This deployment requires approvals and a persistent approval replay registry; refusing to run without one (in-memory registries forget consumed nonces on restart).');
  if (required !== null && approvers.size < required)
    deny('policy.requiredApprovals',
      `${approvers.size}/${required} distinct fingerprint-bound approvals present.`);
  if (!reasons.length && context.approvalReplayRegistry
      && authenticatedApprovalObjects.length)
    for (const a of authenticatedApprovalObjects) {
      let recorded;
      try { recorded = context.approvalReplayRegistry.record(a); }
      catch { recorded = false; }
      if (isThenable(recorded)) {
        discardThenable(recorded);
        deny('policy.asyncApprovalReplayRegistry',
          'Approval replay registry returned a Promise to synchronous evaluatePolicy; use evaluatePolicyAsync (fail-closed).');
        break;
      }
      if (!recorded) {
        deny('policy.approvalReplay',
          'Approval nonce already consumed (replay); refusing.');
        break;
      }
    }
  const decision = {
    decision: reasons.length ? 'DENY' : 'ALLOW',
    policyVersion: p.version || null,
    paymentIdentity: instruction?.paymentIdentity || null,
    instructionFingerprint: instruction?.fingerprint || null,
    approvers: [...approvers].sort(),
    warnings,
    deploymentMode: resolvedMode.mode,
    approvalAssurance: required !== null && authenticatedApprovals > 0 && authenticatedApprovals >= required && required > 0 ? 'authenticated' : required > 0 ? 'caller-asserted' : 'none-required',
    reasons,
    evaluatedAtMs: nowMs,
  };
  return Object.freeze({ ...decision,
    decisionDigest: digest('policy-decision', decision) });
}

/** Async twin of evaluatePolicy for PostgreSQL approval replay
 *  registries. Phase 1 runs the identical synchronous evaluation
 *  with an in-memory shim seeded from awaited has() checks (so every
 *  policy rule, approval signature and binding is checked exactly
 *  once, and a DENY touches no registry state). Phase 2, only on
 *  ALLOW, awaits record() for each authenticated approval; a lost
 *  race (record false / registry error) flips the result to a fresh
 *  synchronous DENY evaluation whose decisionDigest recomputes —
 *  approvals already recorded stay burned (fail-closed direction). */
export async function evaluatePolicyAsync(policy, instruction, context = {}) {
  const registry = context.approvalReplayRegistry ?? null;
  if (!registry) return evaluatePolicy(policy, instruction, context);
  const approvals = Array.isArray(context.approvals) ? context.approvals : [];
  const seen = new Map();
  for (const a of approvals) {
    if (a?.kind !== 'praesidium-approval') continue;
    try { seen.set(a, await registry.has(a)); }
    catch {
      return evaluatePolicy(policy, instruction, {
        ...context,
        approvalReplayRegistry: {
          has: () => true, record: () => false } });
    }
  }
  const recordedHere = [];
  const shim = {
    has: a => seen.get(a) === true,
    record: a => { recordedHere.push(a); return true; },
  };
  // When persistent replay is mandatory, phase 1 must see a branded
  // persistent registry. The shim is backed by the real registry's
  // awaited has() results and phase-2 record() is the atomic
  // arbiter, so it carries the real registry's capability (internal
  // object, never exported). An unbranded real registry delegates to
  // the synchronous evaluation, which denies as before.
  const persistentRequired = context.requirePersistentApprovalReplayRegistry === true
    || ['multi-operator', 'strict'].includes(context.deploymentMode);
  if (persistentRequired && !isBrandedPersistent(registry))
    return evaluatePolicy(policy, instruction, context);
  if (isBrandedPersistent(registry)) {
    const cap = capabilityOf(registry);
    brandCapability(shim, { persistent: true, durable: cap.durable,
      shared: cap.shared, scope: cap.scope });
  }
  const decision = evaluatePolicy(policy, instruction, {
    ...context, approvalReplayRegistry: shim });
  if (decision.decision !== 'ALLOW') return decision;
  for (const a of recordedHere) {
    let ok = false;
    try { ok = await registry.record(a); } catch { ok = false; }
    if (!ok)
      return evaluatePolicy(policy, instruction, {
        ...context,
        approvalReplayRegistry: { has: () => true, record: () => false } });
  }
  return decision;
}

// ---------------------------------------------------------------------
// 2. Cross-System Idempotency Guard. Wraps the existing DuplicateGuard
// (memory / file single-host / SQLite / PostgreSQL UNIQUE(sender,
// idempotency_key) backends) so instructions arriving from SDP, a
// wallet flow, an x402 facilitator, or a retrying worker converge on
// one reservation. Durable-store failure fails closed.
export class CrossSystemIdempotencyGuard {
  constructor(guard = new DuplicateGuard()) { this.guard = guard; }
  reserveInstruction(instruction, reservedBy = 'ecosystem-adapter') {
    if (!instructionWellFormed(instruction))
      return { reserved: false, blocked: true, outcome: 'malformed',
        detail: 'Malformed instruction; refusing fail-closed.' };
    let r;
    try {
      r = this.guard.reserve({
        sender: instruction.sender, destination: instruction.destination,
        asset: instruction.asset, amount: instruction.amount,
        memo: instruction.memo, idempotencyKey: instruction.idempotencyKey,
      }, reservedBy);
    } catch (e) {
      return { reserved: false, blocked: true, outcome: 'store_unavailable',
        detail: `Idempotency store unavailable (${e.message}); failing closed, nothing reserved.` };
    }
    if (isThenable(r)) {
      discardThenable(r);
      return { reserved: false, blocked: true, outcome: 'async_guard_requires_async_api',
        detail: 'Guard reserve() returned a Promise (async/PostgreSQL guard) to the synchronous CrossSystemIdempotencyGuard; refusing fail-closed — use the async guard API.' };
    }
    return { ...r, paymentIdentity: instruction.paymentIdentity,
      outcome: r.reserved ? 'reserved' : 'duplicate_instruction' };
  }
  // Classify an observed outcome without conflating identities:
  // same tx hash seen again = duplicate observation of one envelope;
  // a different tx hash for the same instruction = duplicate payout risk.
  classifyObservation(instruction, observation = {}, prior = {}) {
    if (observation.txHash && prior.txHash
        && observation.txHash === prior.txHash)
      return { kind: 'duplicate_transaction_hash',
        action: 'Same envelope observed again; reconcile by hash, never resubmit a changed transaction.' };
    if (observation.txHash && prior.txHash
        && observation.txHash !== prior.txHash)
      return { kind: 'duplicate_business_instruction',
        action: 'A second transaction exists for one business instruction; escalate, do not settle twice.' };
    return { kind: 'first_observation',
      action: 'Reconcile against authoritative ledger evidence.' };
  }
}

// ---------------------------------------------------------------------
// 3. Independent Reconciliation Engine. Compares the original
// instruction with authoritative ledger evidence supplied by the
// caller (Horizon/RPC/indexer). Missing evidence is UNRESOLVED, never
// assumed settled or failed. RPC retention is bounded (~7 days by
// default); older evidence needs Horizon history, Hubble/Galexie, or
// an operator indexer — see docs/RECONCILIATION-DESIGN.md.
export function reconcileIndependent(instructions, ledgerEvidence = []) {
  const byIdentity = new Map();
  for (const ev of ledgerEvidence) {
    const key = ev.paymentIdentity || ev.idempotencyKey;
    if (!byIdentity.has(key)) byIdentity.set(key, []);
    byIdentity.get(key).push(ev);
  }
  const rows = instructions.map(ins => {
    const evs = byIdentity.get(ins.paymentIdentity)
      || byIdentity.get(ins.idempotencyKey) || [];
    const settled = evs.filter(e => e.successful === true);
    let status, detail;
    if (settled.length > 1) {
      status = 'DUPLICATE_PAYOUT';
      detail = `${settled.length} successful ledger operations for one instruction.`;
    } else if (settled.length === 1) {
      const e = settled[0];
      if (e.destination !== ins.destination) {
        status = 'INCORRECT_DESTINATION';
        detail = `Ledger destination ${e.destination} != instructed ${ins.destination}.`;
      } else if (e.asset !== ins.asset) {
        status = 'INCORRECT_ASSET';
        detail = `Ledger asset ${e.asset} != instructed ${ins.asset}.`;
      } else if (stroopsOf(e.amount) == null
          || stroopsOf(e.amount) !== stroopsOf(ins.amount)) {
        status = 'INCORRECT_AMOUNT';
        detail = `Ledger amount ${e.amount} != instructed ${ins.amount} (stroop-exact).`;
      } else {
        status = 'SETTLED_VERIFIED';
        detail = `Settled in ledger ${e.ledger} tx ${e.txHash}.`;
      }
    } else if (evs.some(e => e.successful === false)) {
      status = 'FAILED_ON_LEDGER';
      detail = 'Authoritative evidence shows a failed transaction; diagnose before any retry.';
    } else if (evs.some(e => e.status === 'UNKNOWN')) {
      status = 'UNRESOLVED_UNKNOWN';
      detail = 'Outcome unknown; investigate by hash, never blindly resubmit.';
    } else {
      status = 'MISSING_EVIDENCE';
      detail = 'No authoritative ledger evidence found (may be outside RPC retention; use archival/indexer source).';
    }
    return { paymentIdentity: ins.paymentIdentity,
      externalId: ins.externalId, status, detail,
      txHashes: evs.map(e => e.txHash).filter(Boolean) };
  });
  const count = s => rows.filter(r => r.status === s).length;
  return { rows, summary: {
    total: rows.length,
    settledVerified: count('SETTLED_VERIFIED'),
    duplicatePayout: count('DUPLICATE_PAYOUT'),
    incorrect: count('INCORRECT_DESTINATION') + count('INCORRECT_ASSET')
      + count('INCORRECT_AMOUNT'),
    failed: count('FAILED_ON_LEDGER'),
    unresolved: count('UNRESOLVED_UNKNOWN') + count('MISSING_EVIDENCE'),
  } };
}

// ---------------------------------------------------------------------
// 4. Cryptographically Verifiable Receipt. Integrity digest over the
// canonical receipt. A valid digest/signature proves the receipt was
// not altered relative to its issuer; it does NOT prove a payment
// occurred — settlement is proven only by matching authoritative
// ledger evidence (verifyVerifiableReceipt checks both separately).
export function issueVerifiableReceipt({ instruction, reconciliation,
    ledgerEvidence = null, issuedAtMs = Date.now() }) {
  const body = {
    format: 'stellar-praesidium/verifiable-receipt/v1',
    paymentIdentity: instruction.paymentIdentity,
    externalSystem: instruction.externalSystem,
    externalId: instruction.externalId,
    network: instruction.network,
    instructed: { sender: instruction.sender,
      destination: instruction.destination, asset: instruction.asset,
      amount: instruction.amount, memo: instruction.memo },
    reconciliationStatus: reconciliation.status,
    txHash: ledgerEvidence?.txHash || null,
    ledger: ledgerEvidence?.ledger ?? null,
    operationIndex: ledgerEvidence?.operationIndex ?? null,
    issuedAtMs,
  };
  return Object.freeze({ ...body,
    integrityDigest: digest('verifiable-receipt', body) });
}
export function verifyVerifiableReceipt(receipt, ledgerEvidence = null) {
  if (!receipt || receipt.format !== 'stellar-praesidium/verifiable-receipt/v1')
    return { integrity: 'INVALID', settlement: 'UNVERIFIED',
      detail: 'Unknown receipt format.' };
  const { integrityDigest, ...body } = receipt;
  const integrity = digest('verifiable-receipt', body) === integrityDigest
    ? 'VERIFIED' : 'INVALID';
  if (integrity !== 'VERIFIED')
    return { integrity, settlement: 'UNVERIFIED',
      detail: 'Receipt tampered or corrupted; integrity digest mismatch.' };
  if (!ledgerEvidence || ledgerEvidence.successful !== true
      || ledgerEvidence.txHash !== receipt.txHash
      || ledgerEvidence.destination !== receipt.instructed.destination
      || ledgerEvidence.asset !== receipt.instructed.asset
      || stroopsOf(ledgerEvidence.amount) !== stroopsOf(receipt.instructed.amount))
    return { integrity, settlement: 'UNVERIFIED',
      detail: 'Receipt integrity verified, but no matching authoritative ledger evidence supplied; a valid digest alone never proves payment.' };
  return { integrity, settlement: 'VERIFIED',
    detail: `Ledger ${ledgerEvidence.ledger} tx ${ledgerEvidence.txHash} matches the instructed payment.` };
}

// ---------------------------------------------------------------------
// 5. Execution Authorization Gate. Single-use nonce bound to the exact
// instruction fingerprint + network + policy decision, with expiry
// and atomic consumption. Praesidium never holds signing keys; the
// gate authorizes an external signer to sign exactly this content.
export const MAX_EXECUTION_AUTHORIZATION_TTL_MS = 60 * 60_000;
export class ExecutionAuthorizationGate {
  #live = new Map(); #consumed = new Set();
  issue({ instruction, policyDecision, ttlMs = 5 * 60_000,
      nowMs = Date.now() }) {
    if (!Number.isFinite(nowMs))
      return { issued: false, outcome: 'malformed_clock',
        detail: 'A finite nowMs is required; expiry cannot be checked against NaN.' };
    if (!Number.isFinite(ttlMs) || ttlMs <= 0
        || ttlMs > MAX_EXECUTION_AUTHORIZATION_TTL_MS)
      return { issued: false, outcome: 'malformed_ttl',
        detail: `ttlMs must be finite, positive and <= ${MAX_EXECUTION_AUTHORIZATION_TTL_MS}ms; a gate verdict is fresh evidence, not a standing permission.` };
    if (policyDecision?.decision !== 'ALLOW'
        || policyDecision.instructionFingerprint !== instruction?.fingerprint)
      return { issued: false, outcome: 'policy_not_allow',
        detail: 'No ALLOW policy decision bound to this exact instruction.' };
    // decisionDigest must recompute from the decision body: a forged
    // {decision:'ALLOW', instructionFingerprint} object with an
    // invented digest previously issued a live authorization.
    const { decisionDigest, ...decisionBody } = policyDecision;
    if (!decisionDigest
        || digest('policy-decision', decisionBody) !== decisionDigest)
      return { issued: false, outcome: 'decision_digest_mismatch',
        detail: 'Policy decision digest does not recompute from the decision body (forged or tampered ALLOW); refusing.' };
    if (policyDecision.paymentIdentity != null
        && policyDecision.paymentIdentity !== instruction?.paymentIdentity)
      return { issued: false, outcome: 'policy_not_allow',
        detail: 'Policy decision is bound to a different payment identity.' };
    // Random nonce (was deterministic seq+fingerprint+nowMs:
    // predictable, and identical after a restart at the same ms).
    const nonce = randomBytes(32).toString('hex');
    const auth = { nonce, paymentIdentity: instruction.paymentIdentity,
      instructionFingerprint: instruction.fingerprint,
      network: instruction.network,
      policyVersion: policyDecision.policyVersion,
      decisionDigest: policyDecision.decisionDigest,
      issuedAtMs: nowMs, expiresAtMs: nowMs + ttlMs };
    auth.authorizationDigest = digest('execution-authorization', auth);
    this.#live.set(nonce, auth);
    return { issued: true, authorization: Object.freeze({ ...auth }) };
  }
  consume(authorization, instruction, { nowMs = Date.now() } = {}) {
    if (!Number.isFinite(nowMs))
      return { consumed: false, outcome: 'malformed_clock',
        detail: 'A finite nowMs is required; expiry cannot be checked against NaN.' };
    const a = authorization || {};
    const live = this.#live.get(a.nonce);
    if (!live || this.#consumed.has(a.nonce))
      return { consumed: false, outcome: 'replay_or_unknown',
        detail: 'Authorization unknown or already consumed (single-use).' };
    if (a.authorizationDigest !== live.authorizationDigest
        || a.paymentIdentity !== instruction?.paymentIdentity
        || a.instructionFingerprint !== instruction?.fingerprint
        || a.network !== instruction?.network)
      return { consumed: false, outcome: 'binding_mismatch',
        detail: 'Authorization is bound to different content or network.' };
    if (nowMs < live.issuedAtMs - 60_000)
      return { consumed: false, outcome: 'not_yet_valid',
        detail: 'Authorization issued in the future beyond clock skew; refusing.' };
    if (nowMs > live.expiresAtMs)
      return { consumed: false, outcome: 'expired',
        detail: 'Authorization expired; re-evaluate policy and re-issue.' };
    this.#live.delete(a.nonce); this.#consumed.add(a.nonce);
    return { consumed: true, outcome: 'consumed',
      detail: 'Authorization consumed exactly once for this instruction.' };
  }
}

// ---------------------------------------------------------------------
// 6. External infrastructure adapter: SDP-shaped instructions/events.
// Optional and non-invasive: Praesidium observes and assures; SDP (or
// any payment system) keeps bulk processing, channel accounts, retry,
// and submission. Deployment-tested operator-run locally against SDP
// 7.2.0 on testnet 25 Dec 2026 (docs/SDP-LIVE-DEPLOYMENT-20261225.md);
// not a third-party tenant, not production.
//
// Field mapping verified 25 Dec 2026 against the upstream SDP backend
// source (stellar/stellar-disbursement-platform-backend @ 1766011,
// internal/data/payments.go Payment JSON): id, amount,
// stellar_transaction_id, status (DRAFT/READY/PENDING/PAUSED/SUCCESS/
// FAILED/CANCELED), type, asset{code,issuer},
// receiver_wallet{stellar_address,stellar_memo}, sender_address,
// external_payment_id. The earlier adapter assumed a flat invented
// shape (distributionAccount/receiver/asset-string) that real SDP
// never emits; mapSdpPayment accepts the real shape first and keeps
// the flat shape only as a documented fallback for local fixtures.
// Schema-verified against upstream source AND deployment-tested
// operator-run locally (SDP 7.2.0, testnet, ledger 6434451,
// scripts/sdp-live-smoke.mjs Horizon-verified 1/1). Still not a
// third-party tenant or production integration claim.
export const SDP_PAYMENT_STATUSES = Object.freeze([
  'DRAFT', 'READY', 'PENDING', 'PAUSED', 'SUCCESS', 'FAILED', 'CANCELED']);
export function mapSdpPayment(sdpPayment = {}, context = {}) {
  const asset = sdpPayment.asset && typeof sdpPayment.asset === 'object'
    ? (sdpPayment.asset.issuer
      ? `${sdpPayment.asset.code}:${sdpPayment.asset.issuer}`
      : sdpPayment.asset.code)
    : sdpPayment.asset;
  return {
    externalSystem: 'stellar-disbursement-platform',
    externalId: sdpPayment.id || sdpPayment.payment_id
      || sdpPayment.external_payment_id,
    tenant: sdpPayment.tenant || context.tenant,
    sender: sdpPayment.sender_address || sdpPayment.distributionAccount
      || sdpPayment.sender || '',
    destination: sdpPayment.receiver_wallet?.stellar_address
      || sdpPayment.receiver || sdpPayment.destination,
    asset, amount: sdpPayment.amount,
    memo: sdpPayment.receiver_wallet?.stellar_memo
      || sdpPayment.memo || '',
    network: context.network || 'testnet',
    initiatedBy: context.initiatedBy || null,
    // SDP outcome evidence carried alongside, never trusted alone:
    // SUCCESS without stellar_transaction_id is unverified, matching
    // SDP's own invariant in payments.go.
    sdpStatus: SDP_PAYMENT_STATUSES.includes(sdpPayment.status)
      ? sdpPayment.status : null,
    stellarTransactionId: sdpPayment.stellar_transaction_id || null,
  };
}
export function classifySdpOutcome(sdpPayment = {}) {
  const status = sdpPayment.status;
  if (!SDP_PAYMENT_STATUSES.includes(status))
    return { outcome: 'UNVERIFIED', safeToRetry: false,
      detail: 'Unknown SDP payment status; investigate, never blind-retry.' };
  if (status === 'SUCCESS')
    return sdpPayment.stellar_transaction_id
      ? { outcome: 'SETTLED_CLAIMED_BY_SDP', safeToRetry: false,
          txHash: sdpPayment.stellar_transaction_id,
          detail: 'SDP claims success; verify hash against ledger before treating as settled.' }
      : { outcome: 'UNVERIFIED', safeToRetry: false,
          detail: 'SDP SUCCESS without stellar_transaction_id is unverified.' };
  if (status === 'FAILED' || status === 'CANCELED')
    return { outcome: status, safeToRetry: false,
      detail: 'Terminal SDP state; recovery requires a new authorized instruction, not a blind retry.' };
  return { outcome: 'IN_FLIGHT_OR_UNKNOWN', safeToRetry: false,
    detail: `SDP status ${status}: outcome not final; investigate by hash before any retry.` };
}
export function createSdpAdapter({ policy, guard = new DuplicateGuard() } = {}) {
  const idempotency = new CrossSystemIdempotencyGuard(guard);
  const gate = new ExecutionAuthorizationGate();
  return {
    adapterStatus: 'deployment-tested-operator-run-testnet',
    schemaVerifiedAgainst: 'stellar-disbursement-platform-backend@1766011 internal/data/payments.go',
    directIntegrationClaim: false,
    deploymentEvidence: 'SDP 7.2.0 operator-run local testnet 25 Dec 2026, ledger 6434451 (docs/SDP-LIVE-DEPLOYMENT-20261225.md)',
    limitation: 'Tested against an operator-run SDP 7.2.0 testnet deployment; not a third-party tenant, not production. A live smoke run sets directIntegrationClaim only for that run.',
    receiveInstruction(sdpPayment = {}, context = {}) {
      const mapped = mapSdpPayment(sdpPayment, context);
      const instruction = normalizePaymentInstruction(mapped);
      const policyDecision = evaluatePolicy(policy, instruction, context);
      const reservation = policyDecision.decision === 'ALLOW'
        ? idempotency.reserveInstruction(instruction, 'sdp-adapter')
        : { reserved: false, outcome: 'policy_denied' };
      const authorization = reservation.reserved
        ? gate.issue({ instruction, policyDecision }) : { issued: false };
      return { instruction, policyDecision, reservation, authorization,
        sdpStatus: mapped.sdpStatus,
        sdpOutcome: classifySdpOutcome(sdpPayment) };
    },
    observeSdpOutcome(sdpPayment = {}) {
      return classifySdpOutcome(sdpPayment);
    },
    observeOutcome(instruction, outcome = {}, prior = {}) {
      return idempotency.classifyObservation(instruction, outcome, prior);
    },
    reconcileAndReceipt(instruction, ledgerEvidence = []) {
      const { rows } = reconcileIndependent([instruction], ledgerEvidence);
      const settled = ledgerEvidence.find(e => e.successful === true) || null;
      return { reconciliation: rows[0],
        receipt: issueVerifiableReceipt({ instruction,
          reconciliation: rows[0], ledgerEvidence: settled }) };
    },
  };
}

// ---------------------------------------------------------------------
// Comparative validation (simulation, labelled): a submission-only
// baseline model — submit/retry without an assurance layer — versus
// the same flows with Praesidium. This measures the added protection
// of the assurance layer under stated assumptions; it is NOT a
// measurement of SDP, whose own retry/channel-account behaviour is
// complementary and not modelled as a weakness.
export function runComparativeValidation() {
  const policy = { version: 'comparative-v1', maxPerTransaction: '1000',
    assetAllowlist: ['USDC:GISSUER'], networkAllowlist: ['testnet'],
    requiredApprovals: 1, roleSeparation: true };
  const mk = (id, amount = '25') => normalizePaymentInstruction({
    externalSystem: 'stellar-disbursement-platform', externalId: id,
    sender: 'GSENDER', destination: 'GSELLER', asset: 'USDC:GISSUER',
    amount, network: 'testnet', initiatedBy: 'initiator-1' });
  const approve = ins => ({ approvals: [{ approver: 'approver-1',
    instructionFingerprint: ins.fingerprint }] });
  const scenarios = [];
  const run = (name, fn) => {
    const t0 = performance.now(); const r = fn();
    scenarios.push({ name, ...r,
      praesidiumOverheadMs: Number((performance.now() - t0).toFixed(3)) });
  };
  run('concurrent duplicate instructions', () => {
    const ins = mk('cmp-dup');
    const guard = new CrossSystemIdempotencyGuard();
    const results = Array.from({ length: 32 },
      () => guard.reserveInstruction(ins));
    return { baselineDuplicateSubmissions: 32,
      praesidiumReservations: results.filter(r => r.reserved).length,
      praesidiumDuplicatesBlocked: results.filter(r => !r.reserved).length };
  });
  run('timeout then retry', () => {
    const ins = mk('cmp-timeout');
    const guard = new CrossSystemIdempotencyGuard();
    guard.reserveInstruction(ins);
    const retry = guard.reserveInstruction(ins);
    const obs = guard.classifyObservation(ins,
      { txHash: 'abc' }, { txHash: 'abc' });
    return { baselineBlindRetries: 1,
      praesidiumRetryReserved: retry.reserved,
      observation: obs.kind };
  });
  run('ledger mismatch', () => {
    const ins = mk('cmp-mismatch');
    const { rows } = reconcileIndependent([ins], [{
      paymentIdentity: ins.paymentIdentity, successful: true,
      destination: 'GOTHER', asset: 'USDC:GISSUER', amount: '25',
      txHash: 'def', ledger: 123 }]);
    return { baselineMismatchDetected: false,
      praesidiumStatus: rows[0].status };
  });
  run('receipt tampering', () => {
    const ins = mk('cmp-receipt');
    const receipt = issueVerifiableReceipt({ instruction: ins,
      reconciliation: { status: 'SETTLED_VERIFIED' },
      ledgerEvidence: { txHash: 'ghi', ledger: 124, operationIndex: 0 } });
    const tampered = { ...receipt,
      instructed: { ...receipt.instructed, amount: '2500' } };
    return { baselineTamperDetected: false,
      praesidiumIntegrity: verifyVerifiableReceipt(tampered).integrity };
  });
  run('RPC unavailable', () => {
    const ins = mk('cmp-rpc');
    const { rows } = reconcileIndependent([ins], []);
    return { baselineAssumedStatus: 'unknown-unrecorded',
      praesidiumStatus: rows[0].status };
  });
  run('database failure', () => {
    const ins = mk('cmp-db');
    const broken = { reserve() { throw new Error('connection refused'); } };
    const guard = new CrossSystemIdempotencyGuard(broken);
    const r = guard.reserveInstruction(ins);
    return { baselineFailOpenRisk: true,
      praesidiumReserved: r.reserved, praesidiumOutcome: r.outcome };
  });
  run('policy gate', () => {
    const ins = mk('cmp-policy', '5000');
    const d = evaluatePolicy(policy, ins, approve(ins));
    return { baselinePolicyCheck: 'none-in-model',
      praesidiumDecision: d.decision,
      rules: d.reasons.map(r => r.rule) };
  });
  return { kind: 'stellar-praesidium/comparative-validation/v1',
    evidenceType: 'SIMULATION',
    baselineModel: 'submission-only flow without an assurance layer (stated assumption; not a measurement of SDP)',
    scenarios };
}

// Engine 3 — Recovery Planner. Safest ordered sequence, unsigned XDR per
// signer, human approval per step. Design rule: emit() is the SINGLE source
// of sequence increments (per signer, in order) — chunk callbacks never add
// their own offset, so >100-payment plans stay consecutive (23 Dec review).
import * as S from '@stellar/stellar-sdk';
import { NETWORK } from '../horizon.mjs';
import { simulatePlan } from './simulator.mjs';
import { guardPlan, planPayouts, normalizeAssetLabel, planDigest, envelopeDigest } from './guard.mjs';
import { resolveNetworkName } from './settlement-evidence.mjs';
import { validateAssetLabel } from '../validate.mjs';
import { bindPlanXdr, issueSigningAuthorization } from '../signing-gate.mjs';
export function assetFromLabel(label) {
  // Fail closed: an empty/missing label must never silently become
  // native XLM (wrong-asset payment). Only explicit XLM/native is native.
  if (label === 'native') return S.Asset.native();
  const v = validateAssetLabel(label);
  if (!v.ok) throw new Error(`invalid asset label: ${v.errors.join('; ')}`);
  return v.native ? S.Asset.native() : new S.Asset(v.code, v.issuer);
}
export function buildUnsigned({ source, sequence, operations, memo, networkPassphrase = NETWORK }) {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new Error('buildUnsigned: at least one operation is required');
  }
  if (!networkPassphrase) throw new Error('buildUnsigned: networkPassphrase is required; refusing to default');
  // SDK `fee` is the BASE fee per operation: total = 100 * ops.
  // (100 * ops as base fee overpaid quadratically on multi-op plans.)
  let b = new S.TransactionBuilder(new S.Account(source, sequence),
    { fee: '100', networkPassphrase });
  for (const op of operations) b = b.addOperation(op);
  if (memo) b = b.addMemo(S.Memo.text(String(memo).slice(0, 28)));
  return b.setTimeout(7 * 24 * 3600).build().toEnvelope().toXDR('base64');
}
export function recoveryPlan(diag, { sequences = {}, networkPassphrase = NETWORK } = {}) {
  if (!diag || typeof diag !== 'object' || Array.isArray(diag)
      || !Array.isArray(diag.operations)
      || diag.operations.some(o => !o || typeof o !== 'object' || Array.isArray(o)))
    return { hash: null, memo: '', networkPassphrase,
      generatedFrom: 'malformed diagnosis (refused)',
      custody: 'none — SettleBack never holds keys and never submits; each XDR is unsigned and must be reviewed + signed by the named signer',
      steps: [],
      blocked: 'Malformed diagnosis: an object with operations[] of operation objects is required; no recovery step was built.' };
  const steps = []; let n = 0;
  const step = s => steps.push({ step: ++n, requiresHumanApproval: true, signed: false, ...s });
  const offset = {};
  const emit = (s, build) => {
    const base = sequences[s.signer] ?? null;
    if (base === null) return step({ ...s, xdr: null, blocked: `Sequence for signer ${s.signer} unavailable (account missing or not fetched); fetch it before building XDR.` });
    const seq = String(BigInt(base) + BigInt(offset[s.signer] || 0));
    try { const r = step({ ...s, sequenceUsed: seq, xdr: build(seq) }); offset[s.signer] = (offset[s.signer] || 0) + 1; return r; }
    catch (e) { return step({ ...s, xdr: null, blocked: `XDR build failed: ${e.message}` }); }
  };
  const failed = diag.operations.filter(o => o.class !== 'success');
  const eligiblePayment = o => o.type === 'payment' && o.destination && o.asset &&
    /^\d+(\.\d{1,7})?$/.test(String(o.amount ?? '')) && Number(o.amount) > 0;
  const healthyPays = diag.operations.filter(o => o.class === 'success' && eligiblePayment(o));
  const seen = new Set();
  // Aggregate claimable parking per destination+asset: two failed payments
  // 5 + 7 XLM to one missing account park ONE claimable of 12 — never dedup
  // the second amount away.
  const claimableTotals = new Map();
  for (const o of failed) if (o.class === 'op_no_destination' && o.destination && o.asset) {
    const k = `${o.destination}:${o.asset}`;
    const cur = claimableTotals.get(k) || { stroops: 0n, count: 0 };
    cur.stroops += BigInt(Math.round(Number(o.amount) * 1e7)); cur.count++;
    claimableTotals.set(k, cur);
  }
  const fmt = st => `${st / 10000000n}.${String(st % 10000000n).padStart(7, '0')}`;
  for (const o of failed) {
    if (!o.destination || !o.asset) continue;
    const key = `${o.class}:${o.destination}:${o.asset}`;
    if (seen.has(key)) continue; seen.add(key);
    if (o.class === 'op_no_trust' || o.class === 'op_line_full') {
      emit({ action: o.class === 'op_no_trust' ? 'recipient_adds_trustline' : 'recipient_raises_trustline_limit',
        signer: o.destination, signerRole: 'recipient', asset: o.asset,
        why: `${o.destination} must ${o.class === 'op_no_trust' ? 'add a trustline for' : 'raise its limit on'} ${o.asset} before the payment can land. Only the recipient can sign this.`,
        fallback: 'If the recipient cannot act, the sender can instead park the funds as a claimable balance so value is reserved and claimable later.' },
        seq => buildUnsigned({ networkPassphrase,  source: o.destination, sequence: seq, operations: [S.Operation.changeTrust({ asset: assetFromLabel(o.asset) })] }));
    } else if (o.class === 'op_no_destination') {
      const total = claimableTotals.get(`${o.destination}:${o.asset}`);
      const parkAmount = fmt(total.stroops);
      emit({ action: 'sender_parks_claimable_for_missing_account', signer: diag.source, signerRole: 'sender/operator',
        payments: [{ destination: o.destination, asset: o.asset, amount: parkAmount, memo: diag.memo ?? '' }],
        why: `${o.destination} does not exist on-chain. A claimable balance reserves ${parkAmount} ${o.asset} (aggregated from ${total.count} failed payment(s)) for that address without needing the account to exist yet; the recipient claims after creating the account. (For XLM, createAccount with >=1 XLM is the alternative.)` },
        seq => buildUnsigned({ networkPassphrase,  source: diag.source, sequence: seq, memo: diag.memo,
          operations: [S.Operation.createClaimableBalance({ asset: assetFromLabel(o.asset), amount: parkAmount,
            claimants: [new S.Claimant(o.destination, S.Claimant.predicateUnconditional())] })] }));
    } else if (o.class === 'op_underfunded') {
      step({ action: 'operator_tops_up_sender_before_retry', signer: diag.source, signerRole: 'sender/operator', xdr: null,
        why: `Sender ${diag.source} cannot cover ${o.amount} ${o.asset} plus reserves. Top up first; blind retries only burn fees. No XDR is issued for the top-up itself because the funding source is the operator's choice.` });
    }
  }
  // Reissue ALLOWLIST (audit 24 Dec 2026): only classes explicitly safe
  // after their repair step. Unknown/ambiguous/unconfirmed classes go to
  // manual review and are never reissued automatically.
  // Only classes with an ordered repair step above; op_not_authorized /
  // op_src_no_trust have none, so they ESCALATE to manual review.
  const REISSUE_ALLOWLIST = new Set(['op_no_trust','op_line_full','op_underfunded']);
  const manualReview = diag.operations.filter(o => o.type === 'payment' &&
    ((o.class !== 'success' && o.class !== 'op_no_destination' && !REISSUE_ALLOWLIST.has(o.class)) ||
     ((o.class === 'success' || REISSUE_ALLOWLIST.has(o.class)) && !eligiblePayment(o))));
  for (const o of manualReview)
    step({ action: 'manual_review_required', signer: diag.source, signerRole: 'sender/operator', xdr: null,
      blocked: eligiblePayment(o)
        ? `class ${o.class} is not on the reissue allowlist — unknown/ambiguous/unconfirmed failures require manual review, never automatic reissue`
        : `class ${o.class} lacks verified destination/asset/positive amount metadata — manual review, never automatic reissue` });
  const reissueFailed = failed.filter(o => REISSUE_ALLOWLIST.has(o.class) && eligiblePayment(o));
  const reissue = [...healthyPays, ...reissueFailed];
  for (let i = 0; i < reissue.length; i += 100) {
    const chunk = reissue.slice(i, i + 100);
    emit({ action: 'sender_reissues_payments', signer: diag.source, signerRole: 'sender/operator',
      why: `Re-issues ${chunk.length} payment(s) from the failed transaction (${healthyPays.length} healthy-but-rolled-back, ${reissueFailed.length} previously failed (allowlisted classes only)) after recipient prerequisites above are signed. Original memo preserved. Verify no duplicate settlement in reconciliation before signing.`,
      payments: chunk.map(o => ({ destination: o.destination, asset: o.asset, amount: o.amount, memo: diag.memo ?? '' })) },
      seq => buildUnsigned({ networkPassphrase,  source: diag.source, sequence: seq, memo: diag.memo,
        operations: chunk.map(o => S.Operation.payment({ destination: o.destination, asset: assetFromLabel(o.asset), amount: o.amount })) }));
  }
  return { hash: diag.hash, memo: diag.memo ?? '', networkPassphrase, generatedFrom: 'mainnet Horizon read-only diagnosis',
    custody: 'none — SettleBack never holds keys and never submits; each XDR is unsigned and must be reviewed + signed by the named signer', steps };
}
export function reportMarkdown(diag, plan) {
  const lines = [`# Recovery report — ${diag.hash}`, '',
    `- Verdict: **${diag.verdict}** · ledger ${diag.ledger} · ${diag.createdAt}`,
    `- Source: \`${diag.source}\` · fee charged: ${diag.feeChargedStroops} stroops · memo: ${diag.memo ?? '(none)'}`,
    `- Operations: ${diag.operationCount} (${diag.healthyCount} healthy, ${diag.failedCount} failed)`,
    `- Failure classes: ${JSON.stringify(diag.failureClasses)}`, ''];
  for (const f of diag.findings) lines.push(`> **${f.kind}** — ${f.detail}`, '');
  lines.push('## Failed operations', '');
  for (const o of diag.operations.filter(o => o.class !== 'success'))
    lines.push(`- op#${o.index} ${o.type} ${o.amount ?? ''} ${o.asset ?? ''} → \`${o.destination ?? ''}\` — **${o.class}** (${o.resultCode}). ${o.explanation}`);
  if (plan) {
    lines.push('', '## Recovery plan (unsigned XDR, human approval per step)', '', `_${plan.custody}_`, '');
    for (const s of plan.steps) lines.push(`### Step ${s.step}: ${s.action}`, `- Signer: \`${s.signer}\` (${s.signerRole})`, `- Why: ${s.why}`,
      s.xdr ? `- Unsigned XDR:\n\n\`\`\`\n${s.xdr}\n\`\`\`` : `- XDR: none — ${s.blocked || 'operator action, see why'}`, '');
  }
  return lines.join('\n');
}

// Sequence freshness: unsigned XDR built now may be stale hours later if the
// signer sent other transactions. Re-validate against CURRENT sequences
// before signing; stale steps must be rebuilt, never signed as-is.
export function validatePlanSequences(plan, currentSequences, diag = null) {
  const offset = {}, stale = [];
  for (const s of plan?.steps || []) {
    if (!s.xdr) continue;
    // FAIL-CLOSED (audit 24 Dec 2026): XDR without sequence metadata is
    // UNVERIFIED and fails the gate — never skipped.
    if (s.sequenceUsed == null) { stale.push({ step: s.step, signer: s.signer, unverified: true,
      reason: 'UNVERIFIED: step carries XDR but no sequence metadata — freshness cannot be proven; rebuild the plan' }); continue; }
    const cur = currentSequences[s.signer];
    if (cur == null) { stale.push({ step: s.step, signer: s.signer, unverified: true, reason: 'current sequence unavailable — fetch before signing' }); continue; }
    let expected;
    try {
      if (BigInt(cur) < 0n || BigInt(s.sequenceUsed) < 0n) throw new Error('negative');
      expected = String(BigInt(cur) + BigInt(offset[s.signer] || 0));
    } catch { stale.push({ step: s.step, signer: s.signer, unverified: true,
      reason: 'UNVERIFIED: invalid sequence metadata — freshness cannot be proven; rebuild the plan' }); continue; }
    offset[s.signer] = (offset[s.signer] || 0) + 1;
    if (expected !== String(s.sequenceUsed))
      stale.push({ step: s.step, signer: s.signer, builtSequence: s.sequenceUsed, currentExpected: expected,
        reason: `signer sequence moved (${s.sequenceUsed} -> ${expected}); XDR is stale and would fail or be rejected` });
  }
  return { fresh: stale.length === 0, stale,
    warning: stale.length ? `DO NOT SIGN: ${stale.length} step(s) stale. Rebuild the plan against current sequences first.` : 'All step sequences match current account sequences.',
    rebuiltPlan: stale.length && diag ? recoveryPlan(diag, { sequences: currentSequences, networkPassphrase: plan.networkPassphrase }) : null };
}

// Final gate immediately before signing. Safe flow, in order:
//   reservePlan(plan, guard, by, {confirmSimilar, confirmedBy})
//   -> verifyBeforeSigning(plan, {guard, reservationIds, confirmations, ...})
//   -> sign -> settleWithLedgerProof(guard, reservationId, hash, {network}) per payout.
// The gate BINDS the reservations: every payout in the plan must be held by
// exactly one supplied reservationId whose recorded payout matches, still in
// 'reserved' status. An unreserved plan never passes — check-only verdicts
// let two operators both see ok=true for the same payment. A step that is
// blocked / has no XDR fails the gate; only a pure operator step (top-up,
// where the funding source is the operator's choice) may lack XDR. WARN
// verdicts (similar payout, no idempotency key) pass only via confirmation
// recorded at reserve() time or an explicit per-payout confirmation here.
// The gate also BINDS THE XDR BYTES to the plan metadata under a pinned
// network passphrase (src/signing-gate.mjs): tampering with the envelope
// after validation — destination, amount, asset, extra operation, source,
// sequence, fee, memo, network — fails the gate, and a passed gate issues
// a one-time, in-process signing authorization that the wallet adapter
// consumes exactly once per envelope (duplicate signing refused).
const OPERATOR_ONLY_ACTIONS = new Set(['operator_tops_up_sender_before_retry']);
export function verifyBeforeSigning(plan, { currentSequences = {}, states = {}, guard = null,
    onchainSettled = [], diag = null, reservationIds = [], confirmations = [],
    expectedNetworkPassphrase = NETWORK, maxFeePerOpStroops = 100,
    nowSeconds = Math.floor(Date.now() / 1000),
    // Fase 4 durable authorization: signingAuthorizer =
    // {authorizerId, privateKey} (key held outside the repo) makes the
    // issued authorization signed/portable; the caller then registers
    // it in the durable authorization registry for cross-process
    // consumption. Without it the authorization is in-process only.
    // authorizationNowMs defaults to the gate clock (nowSeconds).
    signingAuthorizer = null, authorizationTtlMs = undefined,
    authorizationNowMs = null } = {}) {
  const seq = validatePlanSequences(plan, currentSequences, diag);
  const sim = simulatePlan(plan, states);
  const blockedSteps = (plan.steps || [])
    .filter(s => s.blocked || (!s.xdr && !OPERATOR_ONLY_ACTIONS.has(s.action)))
    .map(s => ({ step: s.step, action: s.action, signer: s.signer,
      reason: s.blocked || 'Step has no unsigned XDR to sign; rebuild the plan with signer sequences fetched.' }));
  const ids = [...(reservationIds || [])];
  const payouts = planPayouts(plan);
  const used = new Set(), missing = [], invalid = [];
  // Duplicate supplied IDs are invalid even when the ID itself is the
  // right one: exactly one supplied ID per payout, no repeats.
  const planNetwork = resolveNetworkName(expectedNetworkPassphrase);
  // Digest network binding mirrors reservePlan: bound only when the
  // plan itself carries a passphrase; the XDR binding + reservation
  // network check still pin the expected network at the gate.
  const digest = planDigest(plan,
    plan.networkPassphrase ? (planNetwork ?? 'custom') : null);
  const matches = (rec, { payout, stepRef, paymentIndex }) => rec && rec.status === 'reserved' && rec.payout &&
    rec.payout.destination === payout.destination &&
    normalizeAssetLabel(rec.payout.asset) === normalizeAssetLabel(payout.asset) &&
    Number(rec.payout.amount).toFixed(7) === Number(payout.amount).toFixed(7) &&
    (rec.payout.memo ?? '') === (payout.memo ?? '') &&
    // Sender and idempotency key bind exactly, both ways: a reservation
    // recorded without a sender/key must not authorize a payout that
    // carries one (or vice versa) — absence is not a wildcard.
    (rec.payout.sender ?? null) === (payout.sender ?? null) &&
    (rec.payout.idempotencyKey ?? null) === (payout.idempotencyKey ?? null) &&
    // Full binding (Fase 3): when the reservation carries a binding,
    // every bound field must match THIS plan — network, plan digest,
    // envelope bytes, operation index, receipt digest. A reservation
    // for another plan/network/envelope never authorizes this one.
    (!rec.binding || (
      (rec.binding.network == null || rec.binding.network === planNetwork) &&
      (rec.binding.planDigest == null || rec.binding.planDigest === digest) &&
      (rec.binding.envelopeDigest == null ||
        rec.binding.envelopeDigest === envelopeDigest(stepRef?.xdr)) &&
      (rec.binding.operationIndex == null ||
        (stepRef?.action === 'sender_reissues_payments' &&
         rec.binding.operationIndex === paymentIndex)) &&
      (rec.binding.receiptDigest == null ||
        rec.binding.receiptDigest === (plan.receiptDigest ?? null))));
  for (const entry of payouts) {
    const { payout } = entry;
    const idx = ids.findIndex((i, j) => !used.has(j) && guard && matches(guard.getReservation(i), entry));
    if (idx >= 0) used.add(idx);
    else missing.push({ destination: payout.destination, asset: payout.asset, amount: payout.amount,
      memo: payout.memo, detail: guard
        ? 'No supplied reservationId holds this payout in reserved status. Reserve first (reservePlan), then verify with those IDs.'
        : 'No Duplicate Guard supplied; payouts cannot be bound to reservations.' });
  }
  ids.forEach((id, j) => { if (!used.has(j)) {
    const rec = guard ? guard.getReservation(id) : null;
    invalid.push({ reservationId: id, detail: !rec ? 'Unknown reservationId.'
      : rec.status !== 'reserved' ? `Reservation is ${rec.status}, not reserved; it cannot authorize signing.`
      : 'Reservation does not match any payout in this plan (or was supplied twice).' });
  } });
  const reservations = { bound: missing.length === 0 && invalid.length === 0,
    reservationIds: ids, payouts: payouts.length, missing, invalid,
    detail: missing.length || invalid.length
      ? 'DO NOT SIGN: plan is not fully reserved. reserve() -> verify with reservationIds -> sign -> settleWithLedgerProof(reservationId).'
      : payouts.length ? `All ${payouts.length} payout(s) bound to supplied reservationIds.`
      : 'Plan carries no payouts; no reservation required.' };
  const guardVerdict = guardPlan(plan, onchainSettled, guard, { reservationIds: ids, confirmations });
  const xdrBinding = bindPlanXdr(plan,
    { expectedNetworkPassphrase, maxFeePerOpStroops, nowSeconds });
  let ok = seq.fresh && sim.safeToSign && guardVerdict.clear && reservations.bound &&
    blockedSteps.length === 0 && xdrBinding.bound;
  const reasons = [!seq.fresh && 'stale sequence', blockedSteps.length && 'blocked step without XDR',
    !xdrBinding.bound && 'XDR does not match validated plan (tamper/network/account/sequence/fee/memo binding)',
    !sim.safeToSign && 'simulation unsafe', !guardVerdict.clear && (guardVerdict.needsConfirmation
      ? 'guard warning needs explicit operator confirmation' : 'guard not clear'),
    !reservations.bound && 'plan not reserved'].filter(Boolean);
  // Authorization issuance failure (bad authorizer config, excessive
  // TTL) is a DO NOT SIGN verdict, never a throw past the gate and
  // never an ok verdict without an authorization.
  let authorization = null;
  if (ok) {
    try {
      authorization = issueSigningAuthorization({
        binding: xdrBinding, reservationIds: ids,
        authorizerId: signingAuthorizer?.authorizerId ?? null,
        authorizerPrivateKey: signingAuthorizer?.privateKey ?? null,
        issuedAtMs: authorizationNowMs ?? nowSeconds * 1000,
        ...(authorizationTtlMs != null ? { ttlMs: authorizationTtlMs } : {}),
      });
    } catch (e) {
      ok = false;
      reasons.push(`signing authorization issuance failed (${e.message})`);
    }
  }
  return { ok, sign: ok, sequences: seq, simulation: sim, guard: guardVerdict, blockedSteps, reservations,
    xdrBinding, authorization,
    confirmations: guardVerdict.verdicts.filter(v => v.confirmation)
      .map(v => ({ destination: v.destination, asset: v.asset, amount: v.amount, memo: v.memo, ...v.confirmation })),
    warning: ok ? 'Fresh sequences, current conditions simulated safe, guard clear, every payout bound to its reservation and every envelope bound to the validated plan — operator may sign each envelope once via the one-time authorization, then settleWithLedgerProof(reservationId, hash, {network}).'
      : `DO NOT SIGN: ${reasons.join(', ')}.` };
}

/** Async twin for PostgreSQL-shared guards: prefetch every guard
 *  read the synchronous gate will make (check per payout,
 *  getReservation per supplied/similar id), then run the identical
 *  synchronous verifyBeforeSigning over a shim. Any guard read
 *  failure refuses fail-closed (DO NOT SIGN), never a partial gate. */
export async function verifyBeforeSigningAsync(plan, opts = {}) {
  const guard = opts.guard ?? null;
  if (!guard || typeof guard.check !== 'function'
      || guard.check.constructor?.name !== 'AsyncFunction')
    return verifyBeforeSigning(plan, opts);
  try {
    const checks = new Map();
    for (const { payout } of planPayouts(plan))
      checks.set(JSON.stringify(payout), await guard.check(payout));
    const records = new Map();
    const ids = new Set(opts.reservationIds || []);
    for (const c of checks.values()) {
      if (c?.existing?.reservationId) ids.add(c.existing.reservationId);
      for (const e of c?.similar || []) if (e?.reservationId) ids.add(e.reservationId);
    }
    for (const id of ids) records.set(id, await guard.getReservation(id));
    const shim = {
      check: payout => checks.get(JSON.stringify(payout))
        ?? { allowed: false, blocked: true, requiresConfirmation: false,
             detail: 'Guard check was not prefetched; refusing fail-closed.' },
      getReservation: id => records.get(id) ?? null,
    };
    return verifyBeforeSigning(plan, { ...opts, guard: shim });
  } catch (e) {
    return { ok: false, sign: false, authorization: null,
      reasons: ['guard unavailable'],
      warning: `DO NOT SIGN: duplicate guard unavailable (${e?.message ?? e}); refusing fail-closed.` };
  }
}

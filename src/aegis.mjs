// STELLAR AEGIS — Payment Assurance Infrastructure
// Secure Every Payment. Recover Every Failure.
// GateCheck + SettleBack = Stellar Praesidium
//   Aegis Validate — GateCheck engine (preflight verdict + unsigned repair)
//   Aegis Execute — payment execution as UNSIGNED HANDOFF to the operator
//     signer: reservation + final gate. Aegis never signs, never submits,
//     holds no keys; it does not execute payments itself.
//   Aegis Recover — SettleBack engine (diagnosis + recovery + reconciliation)
//   Aegis Verify — cryptographic evidence receipt
// Execution truth: this JS layer runs the production engines and the
// Horizon/XDR transport; it does NOT invoke the Rust kernel at runtime.
// The Rust kernel (rust/, aegis-kernel) is the authoritative decision
// specification/reference implementation, bound to this JS by parity +
// differential tests (identical inputs, identical decisions).
import { gatecheckOne, HorizonProvider } from 'stellar-gatecheck';
import { buildRepairPlan } from 'stellar-gatecheck/repair';
import { diagnoseTx } from './engines/root-cause.mjs';
import { recoveryPlan, verifyBeforeSigning } from './engines/planner.mjs';
import { DuplicateGuard, MemoryGuardStore, reservePlan, releasePlanReservations } from './engines/guard.mjs';
import { reconcile } from './engines/reconciler.mjs';
import { fetchTx, sequencesFor } from './horizon.mjs';
export const TAGLINE = 'Secure Every Payment. Recover Every Failure.';
export const POSITIONING = 'Payment Assurance Infrastructure';
export const MODULES = {
  validate: 'Aegis Validate — GateCheck engine',
  execute: 'Aegis Execute — payment execution as unsigned handoff to operator signer (no custody, no keys, never self-executes)',
  recover: 'Aegis Recover — SettleBack engine',
  verify: 'Aegis Verify — cryptographic evidence',
};
export const STAGES = ['preflight','verdict','repair','reserve','final_gate','monitor','diagnose','recover','reconcile','receipt'];
// Stage 1-3 (prevent): recipient check -> GO/RISKY/WILL FAIL -> unsigned repair.
export async function preflight(input, { provider } = {}) {
  const client = provider || new HorizonProvider('mainnet');
  const result = await gatecheckOne(input, client);
  // stellar-gatecheck reports `status` (GO/RISKY/WILL_FAIL/ERROR), not
  // `verdict` — reading the wrong field once made every verdict
  // undefined here. Normalize WILL_FAIL to the display form used by
  // receipts, keep the raw status alongside.
  const status = result.status ?? 'ERROR';
  const verdict = status === 'WILL_FAIL' ? 'WILL FAIL' : status;
  const repair = status === 'GO' ? null : buildRepairPlan(result, { source: input.source });
  return { stage:'preflight', verdict, status, findings: result.findings, provenance: result.provenance, repair, goIsNotGuarantee: true };
}
// Stage 4-5 (gate): bind payouts to anti-duplicate reservations, then the
// final gate. A failed gate releases this run's reservations (DRAFT).
export function gatePlan(plan, { guard, currentSequences = {}, states = {}, reservedBy = 'operator',
    expectedNetworkPassphrase, maxFeePerOpStroops } = {}) {
  const g = guard || new DuplicateGuard(new MemoryGuardStore());
  const reservation = reservePlan(plan, g, reservedBy);
  const ids = reservation.reservationIds || reservation.ids || [];
  const gate = verifyBeforeSigning(plan, { guard: g, reservationIds: ids, currentSequences, states,
    ...(expectedNetworkPassphrase ? { expectedNetworkPassphrase } : {}),
    ...(maxFeePerOpStroops ? { maxFeePerOpStroops } : {}) });
  if (!gate.ok) releasePlanReservations(g, ids);
  return { stage:'final_gate', reserved: ids.length, gate, label: gate.ok ? 'READY FOR HUMAN SIGNING' : 'DRAFT — DO NOT SIGN' };
}
// Stage 6-8 (recover): monitor outcome -> diagnose -> recovery plan.
export async function recover(hash, { fetchRecord, sequences } = {}) {
  const record = fetchRecord ? await fetchRecord(hash) : await fetchTx(hash);
  if (!record) return { stage:'monitor', status:'unknown', state:'UNKNOWN', detail:'Transaction not found on Horizon; investigate hash before any retry. UNKNOWN is never confirmed and never safe to reissue.' };
  const diagnosis = diagnoseTx(record);
  if (record.successful) return { stage:'monitor', status:'success', state:'CONFIRMED', diagnosis };
  const seqs = sequences || await sequencesFor(diagnosis);
  const plan = recoveryPlan(diagnosis, { sequences: seqs });
  return { stage:'recover', status:'failed', state:'FAILED', diagnosis, plan };
}
// Stage 9-10: reconcile expected vs on-chain, emit receipt.
export function receipt({ preflight: pf = null, gate = null, recovery = null, expected = [], onchain = [], claimables = [], evidence = [] } = {}) {
  const reconciliation = reconcile(expected, onchain, claimables);
  return { product:'Stellar Praesidium', positioning: POSITIONING, modules: MODULES, tagline: TAGLINE, stages: STAGES, preflight: pf && { verdict: pf.verdict },
    gate: gate && { ok: gate.gate.ok, label: gate.label }, recovery: recovery && { status: recovery.status },
    reconciliation,
    // Unified evidence (Critical Fix 4): tx hash + operation-level proof.
    // A created plan is NOT a successful recovery; only ledger-proven
    // evidence for every expected payout is.
    evidence,
    recoveryOutcome: (() => {
      const identities = new Set(evidence
        .filter(e => e.proven && e.hash && Number.isInteger(e.operationIndex) && e.operationIndex >= 0)
        .map(e => `${e.hash}:${e.operationIndex}`));
      const total = Math.max(expected.length, evidence.length);
      return total > 0 && identities.size >= total ? 'proven'
        : identities.size > 0 ? 'partially_proven' : 'planned_not_proven';
    })(),
    custody:'none', keys:'never enter Aegis', execution:'none — unsigned XDR, human signer outside Aegis' };
}
// Full closed loop for a failed transaction: diagnose -> plan -> reserve ->
// final gate -> reconcile -> receipt. Preflight runs before sending via
// preflight(); this loop is the recover half joined to the same gate.
export async function closedLoop(hash, opts = {}) {
  const recovery = await recover(hash, opts);
  if (recovery.status !== 'failed') return receipt({ recovery, expected: opts.expected || [], onchain: opts.onchain || [] });
  const gate = gatePlan(recovery.plan, opts);
  return { ...receipt({ gate, recovery, expected: opts.expected || [], onchain: opts.onchain || [], claimables: opts.claimables || [] }), plan: recovery.plan, diagnosis: recovery.diagnosis };
}

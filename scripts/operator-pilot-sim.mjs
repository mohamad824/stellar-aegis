// Operator pilot SIMULATION — marketplace payout batch, measured.
// Label: SIMULATION (operator-run). No external operator, no customer
// feedback, no mainnet/testnet submission in this script. Real testnet
// counterpart: npm run operator:100. Pilot operator count remains 0
// until a real operator runs the pilot kit and reports back.
import { createHash } from 'node:crypto';
import * as S from '@stellar/stellar-sdk';
import { parsePayoutCsv, classifyOperatorBatch } from '../src/operator.mjs';
import { normalizePaymentInstruction, CrossSystemIdempotencyGuard,
  reconcileIndependent } from '../src/ecosystem.mjs';

const addr = label => S.Keypair.fromRawEd25519Seed(
  createHash('sha256').update(`praesidium-pilot-sim:${label}`).digest())
  .publicKey();
const sender = addr('marketplace-sender');
const issuer = addr('usdc-issuer');
const N = 500, DUPLICATES = 12, NO_TRUSTLINE = 5, UNKNOWN = 3, FAILED = 2;

const rows = [];
for (let i = 1; i <= N; i++) rows.push({
  id: `seller-${i}`, destination: addr(`seller-${i}`), amount: '10',
  asset: 'USDC', issuer, memo: `payout-${i}`,
  idempotency_key: `batch-20261226-seller-${i}`, sender });
// Injected operator mistakes: exact duplicate submissions (same key).
for (let i = 1; i <= DUPLICATES; i++) rows.push({ ...rows[i - 1],
  id: `seller-${i}-resubmitted` });
const csv = ['id,destination,amount,asset,issuer,memo,idempotency_key,sender',
  ...rows.map(r => [r.id, r.destination, r.amount, r.asset, r.issuer,
    r.memo, r.idempotency_key, r.sender].join(','))].join('\n');

const t = () => performance.now();
const t0 = t();
const parsed = parsePayoutCsv(csv);
const importMs = t() - t0;

const nowMs = Date.now();
const evidenceByDestination = {};
parsed.forEach((r, i) => {
  if (evidenceByDestination[r.destination]) return;
  evidenceByDestination[r.destination] = { exists: true,
    trustline: i >= NO_TRUSTLINE, ledger: 6444000, fetchedAtMs: nowMs };
});
const t1 = t();
const classified = classifyOperatorBatch(parsed,
  { evidenceByDestination, nowMs });
const classifyMs = t() - t1;

const guard = new CrossSystemIdempotencyGuard();
const instructions = [];
let duplicatesPrevented = 0, reserved = 0;
const t2 = t();
for (const r of classified.rows) {
  if (!r.signable) {
    if (r.findings.some(f => f.rule === 'DUPLICATE_REQUEST'))
      duplicatesPrevented++;
    continue;
  }
  const ins = normalizePaymentInstruction({
    externalSystem: 'marketplace-payout-sim', externalId: r.id,
    sender: r.sender, destination: r.destination,
    asset: `${r.asset}:${r.issuer}`, amount: r.amount,
    network: 'testnet', initiatedBy: 'operator-sim' });
  const res = guard.reserveInstruction(ins);
  if (res.reserved) { reserved++; instructions.push(ins); }
  else duplicatesPrevented++;
}
const reserveMs = t() - t2;

// Simulated ledger outcomes for reserved instructions.
const evidence = instructions.map((ins, i) => {
  if (i < UNKNOWN) return null; // outcome uncertain, no evidence yet
  return { paymentIdentity: ins.paymentIdentity,
    successful: i >= UNKNOWN + FAILED,
    destination: ins.destination, asset: ins.asset,
    amount: ins.amount, txHash: `sim-${i}`, ledger: 6444001 };
}).filter(Boolean);
const t3 = t();
const reconciliation = reconcileIndependent(instructions, evidence);
const reconcileMs = t() - t3;
const byStatus = {};
for (const r of reconciliation.rows)
  byStatus[r.status] = (byStatus[r.status] || 0) + 1;

const result = {
  label: 'SIMULATION', operatorRun: true, externalOperator: false,
  pilotOperatorCount: 0, customerFeedback: null,
  batch: { rowsImported: parsed.length, uniqueSellers: N,
    injectedDuplicates: DUPLICATES, noTrustline: NO_TRUSTLINE },
  classification: classified.summary,
  duplicatesPrevented, reserved,
  reconciliation: byStatus,
  timingMs: { import: +importMs.toFixed(2),
    classify: +classifyMs.toFixed(2), reserve: +reserveMs.toFixed(2),
    reconcile: +reconcileMs.toFixed(2),
    total: +(t() - t0).toFixed(2) },
  note: 'Measured on this machine, simulated outcomes. UNKNOWN rows ' +
    'stay unresolved until ledger evidence exists; never blind-retry.',
};
if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
else {
  console.log('Operator pilot SIMULATION (operator-run, no external operator)');
  console.log(`Imported ${result.batch.rowsImported} rows ` +
    `(${N} sellers + ${DUPLICATES} duplicate resubmissions) in ${result.timingMs.import} ms`);
  console.log(`Classify ${JSON.stringify(result.classification)} in ${result.timingMs.classify} ms`);
  console.log(`Duplicates prevented: ${duplicatesPrevented}; reserved: ${reserved} in ${result.timingMs.reserve} ms`);
  console.log(`Reconciliation ${JSON.stringify(byStatus)} in ${result.timingMs.reconcile} ms`);
  console.log(`Total ${result.timingMs.total} ms. Pilot operator count: 0. Feedback: none received.`);
}
export default result;

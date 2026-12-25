// Operator journey in one command: CSV -> risk -> reserve -> unsigned
// XDR -> final gate -> report + evidence. Praesidium never signs or
// submits; the operator's signer does. Default evidence source is
// read-only Horizon testnet; --offline never upgrades unknown state
// (gate stays DRAFT — DO NOT SIGN without account states).
// Usage: npm run operator -- payouts.csv --sender G... --out out/
//        npm run operator -- payouts.csv --sender G... --offline --sequence 123
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import * as S from '@stellar/stellar-sdk';
import { parsePayoutCsv, classifyOperatorBatch } from '../src/operator.mjs';
import { DuplicateGuard, FileGuardStore, reservePlan, releasePlanReservations,
  buildUnsigned, verifyBeforeSigning, fetchAccountStates } from '../src/index.mjs';

const args = process.argv.slice(2);
const arg = (k, d = null) => { const i = args.indexOf('--' + k); return i > -1 ? args[i + 1] : d; };
const csvPath = args.find(a => !a.startsWith('--') && a.endsWith('.csv'));
const sender = arg('sender');
const outDir = arg('out', 'operator-out');
const offline = args.includes('--offline');
if (!csvPath || !sender || !existsSync(csvPath)) {
  console.error('Usage: npm run operator -- payouts.csv --sender G... [--out dir] [--offline --sequence N]');
  process.exit(2);
}
const rows = parsePayoutCsv(readFileSync(csvPath, 'utf8'))
  .map(r => ({ ...r, sender: r.sender || sender }));
let states = {}, evidenceNote = 'offline: no account states; gate cannot pass';
if (!offline) {
  states = await fetchAccountStates([sender, ...rows.map(r => r.destination)]);
  evidenceNote = 'read-only Horizon testnet account states';
}
const evidenceByDestination = {};
for (const r of rows) {
  const st = states[r.destination];
  if (st) evidenceByDestination[`${r.destination}|${r.asset}:${r.issuer || ''}`] = {
    exists: st.exists, ledger: null, fetchedAtMs: Date.now(),
    trustline: r.asset === 'XLM' ? true : !!st.trustlines?.[`${r.asset}:${r.issuer}`] };
}
const batch = classifyOperatorBatch(rows, { evidenceByDestination });
const signable = batch.rows.filter(r => r.signable);
const sequence = arg('sequence', states[sender]?.sequence ?? null);
mkdirSync(outDir, { recursive: true });
const guard = new DuplicateGuard(new FileGuardStore(join(outDir, 'guard-state.json')));
const chunks = [];
for (let i = 0; i < signable.length; i += 100) chunks.push(signable.slice(i, i + 100));
const steps = chunks.map((chunk, ci) => {
  const payments = chunk.map(r => ({ sender, destination: r.destination,
    asset: r.asset === 'XLM' ? 'XLM' : `${r.asset}:${r.issuer}`,
    amount: r.amount, memo: r.memo || '', idempotencyKey: r.idempotencyKey }));
  let xdr = null, blocked = null;
  if (sequence == null) blocked = 'sender sequence unknown; fetch it (online run) or pass --sequence';
  else {
    try {
      xdr = buildUnsigned({ source: sender, sequence: String(BigInt(sequence) + BigInt(ci)),
        operations: payments.map(p => S.Operation.payment({
          destination: p.destination, amount: p.amount,
          asset: p.asset === 'XLM' ? S.Asset.native()
            : new S.Asset(p.asset.split(':')[0], p.asset.split(':')[1]) })) });
    } catch (e) { blocked = `XDR build failed: ${e.message}`; }
  }
  return { step: ci + 1, action: 'sender_reissues_payments', signer: sender,
    payments, xdr, ...(blocked ? { blocked } : {}) };
});
const plan = { sender, networkPassphrase: S.Networks.TESTNET, steps };
let reservation = { reserved: false, reservationIds: [], detail: 'no signable rows' };
let gate = null;
if (signable.length && steps.every(s => s.xdr)) {
  reservation = reservePlan(plan, guard, 'operator-batch');
  if (reservation.reserved) {
    gate = verifyBeforeSigning(plan, { currentSequences: { [sender]: sequence },
      states, guard, reservationIds: reservation.reservationIds });
    if (!gate.ok) releasePlanReservations(guard, reservation.reservationIds);
  }
}
const verdict = batch.summary.BLOCKED || batch.summary.UNVERIFIED ? 'FAIL'
  : gate?.ok ? 'READY_FOR_HUMAN_SIGNING' : 'DRAFT_DO_NOT_SIGN';
const report = { kind: 'praesidium-operator-batch', network: 'testnet',
  timestamp: new Date().toISOString(), evidence: evidenceNote, sender,
  summary: batch.summary, total: batch.total, signable: signable.length,
  duplicateRecipients: batch.duplicateRecipients, verdict,
  reservation: { reserved: reservation.reserved, detail: reservation.detail },
  gate: gate ? { ok: gate.ok, reasons: gate.reasons } : null,
  rows: batch.rows, unsignedXdr: steps.map(s => s.xdr),
  limits: ['Praesidium never signs or submits; operator signer retains authority.',
    'SAFE is not a guarantee. BLOCKED/UNVERIFIED rows are excluded and must be fixed.',
    'After submission: reconcile by tx hash; UNKNOWN is investigated, never blindly reissued.'] };
writeFileSync(join(outDir, 'operator-report.json'), JSON.stringify(report, null, 2) + '\n');
writeFileSync(join(outDir, 'operator-report.md'),
  `# Operator batch report\n\n- Verdict: **${verdict}**\n- Rows: ${batch.total} · signable ${signable.length}\n` +
  `- Risk: ${JSON.stringify(batch.summary)}\n- Evidence: ${evidenceNote}\n` +
  `- Next: ${gate?.ok ? 'review unsigned XDR in operator-report.json, sign with your signer, submit, reconcile by hash.'
    : 'fix BLOCKED/UNVERIFIED rows / supply fresh account states; do not sign a DRAFT.'}\n`);
console.log(`Operator batch: ${batch.total} rows, risk ${JSON.stringify(batch.summary)}, signable ${signable.length}`);
console.log(`Verdict: ${verdict} — report: ${join(outDir, 'operator-report.md')}`);
process.exit(verdict === 'READY_FOR_HUMAN_SIGNING' ? 0 : 1);

// Judge one-line verification of docs/judge-testnet-e2e-evidence.json.
//
//   node scripts/verify-judge-e2e.mjs [--json]
//
// Read-only. Refetches EVERY recorded transaction hash from BOTH
// independent testnet Horizon sources (SDF + Tatum) through the
// product dual-Horizon path and checks the agreed evidence matches
// the recorded ledger / successful / memo / source. Exit 0 only if
// all hashes corroborate and match; disagreement or unavailability
// is UNKNOWN/UNVERIFIED (exit 1), never a picked winner.
// Recorded operator-only assertions (duplicate refusal, UNKNOWN
// hold, gate DO NOT SIGN) cannot be refetched from the ledger; they
// are reported as recorded, not upgraded to independently witnessed.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchDualLedgerEvidence, LIVE_HORIZON_SOURCES } from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const evidence = JSON.parse(readFileSync(
  join(ROOT, 'docs/judge-testnet-e2e-evidence.json'), 'utf8'));
const sources = LIVE_HORIZON_SOURCES.testnet;

const txs = [];
for (const s of evidence.setup || []) if (s.tx?.hash) txs.push({ where: `setup: ${s.name}`, tx: s.tx });
for (const s of evidence.stages || []) {
  if (s.tx?.hash) txs.push({ where: `stage ${s.stage} tx`, tx: s.tx });
  if (s.failedTx?.hash) txs.push({ where: `stage ${s.stage} failed tx`, tx: s.failedTx });
  if (s.trustlineTx?.hash) txs.push({ where: `stage ${s.stage} trustline tx`, tx: s.trustlineTx });
  if (s.correctedTx?.hash) txs.push({ where: `stage ${s.stage} corrected tx`, tx: s.correctedTx });
}
const results = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
for (const { where, tx } of txs) {
  // Retry ONLY source_unavailable (public endpoints rate-limit under
  // burst; observed live 25 Dec 2026): disagreement/mismatch is a
  // verdict, never retried into a pass.
  let r = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    r = await fetchDualLedgerEvidence(tx.hash,
      { network: 'testnet', sources, timeoutMs: 15000 });
    if (r.ok || r.outcome !== 'source_unavailable') break;
    await sleep(3000 * (attempt + 1));
  }
  await sleep(500);
  const matches = r.ok && r.evidence.ledger === tx.ledger &&
    r.evidence.successful === tx.successful &&
    (r.evidence.memo || null) === (tx.memo || null) &&
    r.evidence.sourceAccount === tx.source;
  results.push({ where, hash: tx.hash, recordedLedger: tx.ledger,
    recordedSuccessful: tx.successful, dualOk: r.ok,
    label: r.label ?? null, outcome: r.ok ? 'agree' : r.outcome,
    agreedLedger: r.ok ? r.evidence.ledger : null,
    sources: (r.sources || []).map(s => s.name), match: !!matches,
    detail: r.detail ?? null });
}
const verdict = results.length > 0 && results.every(r => r.match) ? 'PASS' : 'FAIL';
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ verdict, runId: evidence.runId,
    recordedVerdict: evidence.verdict, pilot: evidence.pilot,
    validation: evidence.validation, sources, results }, null, 2));
} else {
  console.log(`Judge E2E refetch: run ${evidence.runId}, recorded verdict ${evidence.verdict}, ` +
    `${evidence.validation}, pilot ${evidence.pilot}`);
  console.log(`Sources: ${sources.map(s => `${s.name} (${s.baseUrl})`).join(' + ')}`);
  for (const r of results)
    console.log(`${r.match ? 'PASS' : 'FAIL'} ${r.where} ${r.hash} ledger ${r.recordedLedger} ` +
      `successful=${r.recordedSuccessful} dual=${r.label || r.outcome}`);
  console.log('Recorded-only (not refetchable): duplicate refusal, UNKNOWN hold, gate DO NOT SIGN.');
  console.log(`VERDICT ${verdict} (${results.filter(r => r.match).length}/${results.length} hashes dual-corroborated)`);
}
process.exit(verdict === 'PASS' ? 0 : 1);

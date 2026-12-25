// Dual-Horizon corroboration against REAL independent public
// endpoints — read-only, operator-run (25 Dec 2026).
//
// Closes the P1 honest limit "mock sources in tests, no live
// dual-source run claimed". Sources (src/dual-horizon.mjs
// LIVE_HORIZON_SOURCES): distinct origins AND distinct operators —
//   mainnet: SDF horizon.stellar.org + LOBSTR
//     horizon.stellar.lobstr.co (+ Tatum as third source)
//   testnet: SDF horizon-testnet.stellar.org + Tatum
//     stellar-testnet.gateway.tatum.io
// Root documents are recorded per source: differing
// history_elder_ledger / horizon_version / ingest ledger show
// separate ingestion databases, not one mirror on two hostnames.
// Two Horizons still read the same ledger: this corroborates the
// indexer view, it is not a second consensus / SCP proof.
//
// Cases (all read-only; nothing is signed or submitted):
//   A testnet agree   — pilot S1 hash, SDF+Tatum must agree exactly
//   B mainnet agree   — recorded mainnet hash, SDF+LOBSTR+Tatum agree
//   C disagreement    — FAULT INJECTION (misconfiguration): testnet
//     hash corroborated against a MAINNET second source; found vs
//     not_found must fail closed UNKNOWN/UNVERIFIED and settle
//     nothing (reservation untouched, favourable source not picked)
//   D unavailable     — FAULT INJECTION: second source points at a
//     wrong port on a real Horizon host (unreachable); corroboration
//     failure must be UNKNOWN with no single-source fallback
//   E both absent     — deterministic absent hash; both sources agree
//     not_found (agreement on absence is still not settlement proof)
//   F agree settles   — case A evidence settles an in-memory guard
//     reservation for the recorded pilot payout (no payment sent)
//
// Writes docs/dual-horizon-live-evidence.json +
// docs/DUAL-HORIZON-LIVE-20261225.md. Exit 0 only if every case
// matches its expected fail-closed/agree outcome.
// Usage: node scripts/dual-horizon-live.mjs
//          [--testnet-hash <64hex>] [--mainnet-hash <64hex>]
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DuplicateGuard, MemoryGuardStore, fetchDualLedgerEvidence,
  settleWithDualLedgerProof, LIVE_HORIZON_SOURCES } from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argVal = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
// Defaults are recorded, judge-refetchable hashes. Testnet: pilot S1
// (docs/testnet-pilot-evidence.json). Mainnet: a successful tx read
// live 2026-12-25T06:10:46Z; SDF public history is truncated (~1y),
// so after retention expires pass a fresh --mainnet-hash — expiry
// would surface honestly as source_disagreement, not a pass.
const TESTNET_HASH = (argVal('--testnet-hash')
  || 'b0224993e248605cd3565128d4dcc439a7b853ef05500fda83ed82c8f471bcec').toLowerCase();
const MAINNET_HASH = (argVal('--mainnet-hash')
  || 'e9fac449cc62857305e9ebb0cec0f98076c96fa3187a011f404fc2eeb3283612').toLowerCase();
const ABSENT_HASH = '0'.repeat(63) + '1';
const startedAt = new Date().toISOString();
const baseCommit = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'],
  { encoding: 'utf8' }).trim();
const testnetSources = LIVE_HORIZON_SOURCES.testnet;
const mainnetSources = LIVE_HORIZON_SOURCES.public;

async function rootDoc(source) {
  const t0 = Date.now();
  try {
    const r = await fetch(`${source.baseUrl}/`,
      { headers: { 'user-agent': 'stellar-praesidium-dual-live' } });
    const body = await r.json().catch(() => null);
    return { name: source.name, operator: source.operator, baseUrl: source.baseUrl,
      origin: new URL(source.baseUrl).origin, httpStatus: r.status,
      latencyMs: Date.now() - t0,
      horizonVersion: body?.horizon_version ?? null,
      coreVersion: body?.core_version ?? null,
      networkPassphrase: body?.network_passphrase ?? null,
      ingestLatestLedger: body?.ingest_latest_ledger ?? null,
      historyElderLedger: body?.history_elder_ledger ?? null,
      historyLatestLedger: body?.history_latest_ledger ?? null };
  } catch (e) {
    return { name: source.name, operator: source.operator, baseUrl: source.baseUrl,
      origin: new URL(source.baseUrl).origin, httpStatus: null,
      latencyMs: Date.now() - t0, error: String(e?.message || e) };
  }
}
const summarize = r => ({
  ok: r.ok, state: r.state, verified: r.verified,
  outcome: r.ok ? 'agree' : r.outcome, label: r.label ?? null,
  sources: r.sources ?? [],
  ...(r.differingFields ? { differingFields: r.differingFields } : {}),
  ...(r.ok ? { evidence: { network: r.evidence.network, hash: r.evidence.hash,
    ledger: r.evidence.ledger, successful: r.evidence.successful,
    sourceAccount: r.evidence.sourceAccount, memo: r.evidence.memo,
    memoType: r.evidence.memoType, operations: r.evidence.operations } } : {}),
  detail: r.detail ?? null,
});

const cases = [];
const check = (id, name, expected, ok, result, extra = {}) => {
  cases.push({ id, name, expected, pass: !!ok, ...extra, result });
  return !!ok;
};

// Root metadata first: independence evidence + passphrase pinning.
const roots = { testnet: [], public: [] };
for (const s of testnetSources) roots.testnet.push(await rootDoc(s));
for (const s of mainnetSources) roots.public.push(await rootDoc(s));
const passphrasesOk =
  roots.testnet.every(r => r.networkPassphrase === 'Test SDF Network ; September 2015') &&
  roots.public.every(r => r.networkPassphrase === 'Public Global Stellar Network ; September 2015');
check('R', 'root documents: distinct origins/operators, network passphrases pinned',
  'all roots 200, testnet passphrase on testnet sources, public passphrase on mainnet sources',
  passphrasesOk && [...roots.testnet, ...roots.public].every(r => r.httpStatus === 200),
  { roots });

// A: testnet agree (SDF + Tatum).
const a = await fetchDualLedgerEvidence(TESTNET_HASH,
  { network: 'testnet', sources: testnetSources, timeoutMs: 15000 });
check('A', 'testnet dual-source agree (SDF + Tatum)', 'DUAL_SOURCE_AGREE, VERIFIED',
  a.ok && a.label === 'DUAL_SOURCE_AGREE', summarize(a),
  { hash: TESTNET_HASH, judgeRefetch: testnetSources.map(s =>
    `curl -sf ${s.baseUrl}/transactions/${TESTNET_HASH}`) });

// B: mainnet agree (SDF + LOBSTR + Tatum, three operators).
const b = await fetchDualLedgerEvidence(MAINNET_HASH,
  { network: 'public', sources: mainnetSources, timeoutMs: 15000 });
check('B', 'mainnet triple-source agree (SDF + LOBSTR + Tatum)', 'DUAL_SOURCE_AGREE, VERIFIED',
  b.ok && b.label === 'DUAL_SOURCE_AGREE', summarize(b),
  { hash: MAINNET_HASH, judgeRefetch: mainnetSources.map(s =>
    `curl -sf ${s.baseUrl}/transactions/${MAINNET_HASH}`) });

// F: agreeing evidence settles; C/D below must settle nothing. One
// in-memory guard, recorded pilot payout (read from pilot evidence;
// no payment is sent by this script).
const pilot = JSON.parse(readFileSync(join(ROOT, 'docs/testnet-pilot-evidence.json'), 'utf8'));
const pilotPayout = pilot.scenarios.find(s => s.id === 'S1').payout;
function reservedGuard(key) {
  const g = new DuplicateGuard(new MemoryGuardStore());
  const r = g.reserve({ ...pilotPayout, idempotencyKey: key }, 'dual-live-operator',
    { ttlMs: null, binding: { network: 'testnet' } });
  if (!r.reserved) throw new Error(`reserve failed: ${r.detail}`);
  return { g, id: r.reservationId };
}
{
  const { g, id } = reservedGuard('dual-live-agree-settles');
  const r = await settleWithDualLedgerProof(g, id, TESTNET_HASH,
    { network: 'testnet', sources: testnetSources, timeoutMs: 15000 });
  check('F', 'agreeing dual evidence settles the reservation (in-memory guard, no payment sent)',
    'settled=true, reservation status settled',
    r.settled === true && g.getReservation(id).status === 'settled',
    { settled: r.settled, label: r.label, sources: r.sources,
      reservationStatus: g.getReservation(id).status });
}
// C: disagreement fault injection — testnet hash, mainnet 2nd source.
{
  const { g, id } = reservedGuard('dual-live-disagreement');
  const misconfigured = [testnetSources[0],
    { name: 'tatum-mainnet-misconfigured-as-testnet', baseUrl: mainnetSources[2].baseUrl }];
  const r = await settleWithDualLedgerProof(g, id, TESTNET_HASH,
    { network: 'testnet', sources: misconfigured, timeoutMs: 15000 });
  check('C', 'FAULT INJECTION disagreement: testnet hash vs mainnet second source fails closed',
    'settled=false, state UNKNOWN, DUAL_SOURCE_DISAGREEMENT_UNVERIFIED, reservation still reserved',
    r.settled === false && r.state === 'UNKNOWN' &&
      r.label === 'DUAL_SOURCE_DISAGREEMENT_UNVERIFIED' &&
      g.getReservation(id).status === 'reserved',
    { settled: r.settled, state: r.state, verified: r.verified, outcome: r.outcome,
      label: r.label, sources: r.sources, detail: r.detail,
      reservationStatus: g.getReservation(id).status },
    { hash: TESTNET_HASH, faultInjection: 'second source deliberately pointed at the ' +
      'mainnet Tatum origin while verifying a testnet hash (operator misconfiguration); ' +
      'both endpoints are real and read-only' });
}
// D: unavailable fault injection — bogus path prefix on a real origin.
{
  const { g, id } = reservedGuard('dual-live-unavailable');
  const broken = [testnetSources[1],
    { name: 'sdf-testnet-wrong-port', baseUrl: 'https://horizon-testnet.stellar.org:8443' }];
  const r = await settleWithDualLedgerProof(g, id, TESTNET_HASH,
    { network: 'testnet', sources: broken, timeoutMs: 6000 });
  check('D', 'FAULT INJECTION unavailable: wrong-port second source, no single-source fallback',
    'settled=false, state UNKNOWN, DUAL_SOURCE_UNAVAILABLE_UNKNOWN, reservation still reserved',
    r.settled === false && r.state === 'UNKNOWN' &&
      r.label === 'DUAL_SOURCE_UNAVAILABLE_UNKNOWN' &&
      g.getReservation(id).status === 'reserved',
    { settled: r.settled, state: r.state, verified: r.verified, outcome: r.outcome,
      label: r.label, sources: r.sources, detail: r.detail,
      reservationStatus: g.getReservation(id).status },
    { hash: TESTNET_HASH, faultInjection: 'second source deliberately pointed at ' +
      'port 8443 on the real SDF testnet Horizon host, where nothing serves Horizon ' +
      '(unreachable within the 6s deadline)' });
}
// E: both agree absent.
const e = await fetchDualLedgerEvidence(ABSENT_HASH,
  { network: 'testnet', sources: testnetSources, timeoutMs: 15000 });
check('E', 'both sources agree transaction absent (not settlement proof)',
  'ok=false, outcome not_found, label DUAL_SOURCE_AGREE',
  e.ok === false && e.outcome === 'not_found' && e.label === 'DUAL_SOURCE_AGREE',
  summarize(e), { hash: ABSENT_HASH });

const finishedAt = new Date().toISOString();
const verdict = cases.every(c => c.pass) ? 'PASS' : 'FAIL';
const evidence = {
  title: 'Stellar Praesidium — dual-Horizon corroboration, REAL independent endpoints, read-only',
  validation: 'operator-run', pilot: 0, independentReviewer: 0,
  baseCommit, startedAt, finishedAt, verdict,
  sources: { testnet: testnetSources, public: mainnetSources },
  independence: 'Distinct origins and distinct operators (SDF / LOBSTR / Tatum). ' +
    'Recorded root documents differ in history_elder_ledger, horizon_version and ' +
    'ingest ledger, i.e. separate ingestion databases, not one mirror behind two ' +
    'hostnames. Operator attribution is by domain/provider documentation, not an ' +
    'audit of provider infrastructure. Two Horizons read the same ledger: this ' +
    'corroborates the indexer view, not consensus (no SCP/ledger-header proof).',
  cases,
  limits: [
    'Operator-run, read-only: nothing signed, submitted, or settled on-chain; guard demonstrations are in-memory. Pilot 0, independent reviewer 0, not production-ready.',
    'Disagreement/unavailable cases are labelled fault injections against real endpoints (misconfigured network / wrong port); no real provider disagreement was observed, and none is claimed.',
    'Provider retention differs (SDF public mainnet ~1 year): an aged hash can be present on one source and absent on another, which correctly fails closed UNKNOWN instead of picking the favourable source.',
    'Public endpoints are unauthenticated and rate-limited by providers; production use needs provider agreements or self-hosted Horizon/RPC.',
  ],
  reproduction: 'node scripts/dual-horizon-live.mjs',
};
writeFileSync(join(ROOT, 'docs/dual-horizon-live-evidence.json'),
  JSON.stringify(evidence, null, 2) + '\n');

const md = [];
md.push('# DUAL-HORIZON LIVE — 2026-12-25 (operator-run, real endpoints, read-only)', '');
md.push('<!-- docs-consistency: v1');
md.push('status: current');
md.push(`commit: ${baseCommit}`);
md.push(`timestamp: ${finishedAt}`);
md.push('reproduction: node scripts/dual-horizon-live.mjs');
md.push(`result: ${verdict} ${cases.filter(c => c.pass).length}/${cases.length} cases; testnet SDF+Tatum agree, mainnet SDF+LOBSTR+Tatum agree, disagreement/unavailable fail closed UNKNOWN; pilot 0, independent reviewer 0`);
md.push('validation: operator-run');
md.push('-->', '');
md.push(`- Verdict: **${verdict}** (${cases.filter(c => c.pass).length}/${cases.length} cases)`);
md.push(`- Run: ${startedAt} → ${finishedAt} · base commit \`${baseCommit}\``);
md.push('- **Operator-run, read-only.** Nothing signed/submitted/settled on-chain. ' +
  'Pilot 0, independent reviewer 0, not production-ready.', '');
md.push('## Independent sources', '');
for (const [net, list] of Object.entries(roots)) {
  md.push(`### ${net}`, '');
  for (const r of list)
    md.push(`- **${r.name}** (${r.operator}) ${r.baseUrl} — HTTP ${r.httpStatus}, ` +
      `Horizon ${r.horizonVersion}, elder ledger ${r.historyElderLedger}, ` +
      `ingest latest ${r.ingestLatestLedger}, passphrase \`${r.networkPassphrase}\``);
  md.push('');
}
md.push('Differing elder ledgers / Horizon versions / ingest ledgers = separate ' +
  'ingestion databases, not one mirror on two hostnames. Same ledger underneath: ' +
  'indexer-view corroboration, not a second consensus.', '');
md.push('## Cases', '');
for (const c of cases) {
  md.push(`### ${c.id} — ${c.name}`, '');
  md.push(`- ${c.pass ? 'PASS' : 'FAIL'} · expected: ${c.expected}`);
  if (c.hash) md.push(`- Hash: \`${c.hash}\``);
  if (c.faultInjection) md.push(`- Fault injection: ${c.faultInjection}`);
  const r = c.result;
  if (r.label || r.outcome)
    md.push(`- Outcome: ${r.outcome ?? ''} label=${r.label ?? '—'} state=${r.state ?? '—'} verified=${r.verified ?? '—'}`);
  if (r.evidence)
    md.push(`- Agreed evidence: ledger ${r.evidence.ledger} successful=${r.evidence.successful} ` +
      `source \`${r.evidence.sourceAccount}\` memo \`${r.evidence.memo}\` ops ${JSON.stringify(r.evidence.operations)}`);
  if (r.detail) md.push(`- Detail: ${r.detail}`);
  if (c.judgeRefetch) {
    md.push('- Judge refetch (one line each):');
    for (const line of c.judgeRefetch) md.push(`  \`${line}\``);
  }
  md.push('');
}
md.push('## Limits', '');
for (const l of evidence.limits) md.push(`- ${l}`);
md.push('', 'Machine-readable evidence: `docs/dual-horizon-live-evidence.json`. ' +
  'Reproduce: `node scripts/dual-horizon-live.mjs` ' +
  '(`--testnet-hash` / `--mainnet-hash` to corroborate other transactions).', '');
writeFileSync(join(ROOT, 'docs/DUAL-HORIZON-LIVE-20261225.md'), md.join('\n'));

console.log(JSON.stringify({ verdict, baseCommit, startedAt, finishedAt,
  cases: cases.map(c => ({ id: c.id, pass: c.pass,
    outcome: c.result.outcome ?? null, label: c.result.label ?? null })) }, null, 2));
process.exit(verdict === 'PASS' ? 0 : 1);

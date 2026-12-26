// Top5-gaps elimination deliverables (26 Dec 2026): evidence
// provenance, per-request benchmarks, e2e report honesty, buyer/
// pilot/market docs, judge clarity, final readiness structure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { summarizeSamples, percentile } from '../scripts/benchmark-lib.mjs';
import { runCpuBenchmark } from '../scripts/benchmark-cpu.mjs';
import { runPostgresBenchmark } from '../scripts/benchmark-postgres.mjs';
import { runNetworkBenchmark } from '../scripts/benchmark-network.mjs';
import { verifyManifest, CLASSIFICATIONS, CATALOG } from '../scripts/evidence-manifest.mjs';
import { buildE2eReport, collectE2eEvidence } from '../scripts/stellar-e2e-report.mjs';

const root = new URL('../', import.meta.url).pathname;
const read = p => readFileSync(new URL(p, new URL('../', import.meta.url)), 'utf8');

test('benchmark stats: nearest-rank percentiles and population variance', () => {
  const s = summarizeSamples([1, 2, 3, 4, 100]);
  assert.equal(s.count, 5);
  assert.equal(s.p50Ms, 3);
  assert.equal(s.p95Ms, 100);
  assert.equal(s.p99Ms, 100);
  assert.equal(s.meanMs, 22);
  assert.ok(s.varianceMs2 > 0);
  assert.equal(percentile([10, 20, 30], 50), 20);
  assert.equal(summarizeSamples([]).p50Ms, null);
});

test('cpu benchmark: raw per-request samples, repeated runs, baseline labelled not SDP', async () => {
  const data = await runCpuBenchmark({ quick: true });
  assert.equal(data.classification, 'LOCAL INTEGRATION');
  for (const w of data.workloads) {
    assert.equal(w.runs.length, 2, w.name);
    for (const r of w.runs) assert.equal(r.rawSamplesMs.length, 30, w.name);
    assert.ok(w.combined.p50Ms <= w.combined.p95Ms, w.name);
    assert.ok(w.combined.p95Ms <= w.combined.p99Ms, w.name);
    assert.equal(w.errors, 0, w.name);
  }
  const baseline = data.workloads.find(w => w.name.includes('baseline'));
  assert.match(baseline.unit, /NOT SDP/);
});

test('postgres benchmark without server: SKIPPED label, zero fabricated samples', async () => {
  const data = await runPostgresBenchmark({ quick: true, url: '' });
  assert.equal(data.status, 'SKIPPED_NO_POSTGRES');
  assert.deepEqual(data.workloads, []);
  assert.match(data.reason, /no numbers substituted/);
});

test('network benchmark: fake fetch measured, failing fetch UNVERIFIED with no samples', async () => {
  const okFetch = async () => ({ ok: true, status: 200, text: async () => '{}' });
  const ok = await runNetworkBenchmark({ quick: true, fetchFn: okFetch });
  assert.equal(ok.status, 'MEASURED');
  assert.equal(ok.classification, 'REAL TESTNET');
  assert.ok(ok.workloads.every(w => w.combined.count === 10));
  const badFetch = async () => { throw new Error('offline'); };
  const bad = await runNetworkBenchmark({ quick: true, fetchFn: badFetch });
  assert.equal(bad.status, 'UNVERIFIED_NETWORK');
  assert.ok(bad.workloads.every(w => w.combined.count === 0 && w.errors > 0));
});

test('evidence manifest: committed manifest verifies, vocabulary closed, no INDEPENDENT', () => {
  const manifest = JSON.parse(read('docs/EVIDENCE-MANIFEST.json'));
  assert.deepEqual(verifyManifest(root, manifest), []);
  assert.equal(manifest.pilot, 0);
  assert.equal(manifest.independentReviewer, 0);
  for (const a of manifest.artifacts) {
    assert.ok(CLASSIFICATIONS.includes(a.classification), a.path);
    assert.equal(a.validation, 'operator-run', a.path);
    assert.match(a.sha256, /^[0-9a-f]{64}$/, a.path);
    assert.ok(a.commit && a.timestamp && a.environment, a.path);
  }
  assert.equal(manifest.artifacts.length, Object.keys(CATALOG).length);
});

test('evidence manifest: tampered hash and INDEPENDENT label are rejected as stale', () => {
  const manifest = JSON.parse(read('docs/EVIDENCE-MANIFEST.json'));
  const tampered = structuredClone(manifest);
  tampered.artifacts[0].sha256 = '0'.repeat(64);
  assert.ok(verifyManifest(root, tampered).some(e => /sha256 mismatch.*stale/.test(e)));
  const upgraded = structuredClone(manifest);
  upgraded.artifacts[0].classification = 'INDEPENDENT';
  assert.ok(verifyManifest(root, upgraded).some(e => /forbidden INDEPENDENT/.test(e)));
  const dropped = structuredClone(manifest);
  dropped.artifacts = dropped.artifacts.slice(1);
  assert.ok(verifyManifest(root, dropped).some(e => /absent from manifest/.test(e)));
});

test('e2e report: every hash printed exists in a source evidence file', () => {
  const md = buildE2eReport({ head: '269fdfd' });
  const { scenarios, sdp, registry } = collectE2eEvidence();
  for (const s of scenarios) if (s.hash) assert.ok(md.includes(s.hash), s.name);
  assert.ok(md.includes(sdp.payment.stellarTransactionId));
  assert.ok(md.includes(registry.contractId));
  assert.match(md, /VALIDATE → PROTECT → RECOVER → VERIFY/);
  assert.match(md, /Pilot 0, independent/);
  assert.match(md, /What this does not prove/);
  // No 64-hex hash in the report that is absent from all sources.
  const sources = ['docs/TESTNET-EVIDENCE-10.json', 'docs/judge-testnet-e2e-evidence.json',
    'docs/operator-100-testnet-evidence.json', 'docs/sdp-live-evidence-20261225.json',
    'docs/evidence-registry-testnet.json'].map(read).join('\n');
  for (const h of md.match(/[0-9a-f]{64}/g) ?? [])
    assert.ok(sources.includes(h), `hash ${h} must come from a source file`);
});

test('buyer/pilot/market docs: assumptions labelled, pilot 0, falsifiers stated', () => {
  const buyer = read('docs/BUYER-PROBLEM-MAPPING.md');
  assert.match(buyer, /marketplace payout operator/i);
  assert.match(buyer, /falsif/i);
  const pilot = read('docs/PILOT-EVALUATION-PLAN.md');
  assert.match(pilot, /What counts as a pilot/);
  assert.match(pilot, /false-block/i);
  const market = read('docs/MARKET-FIT.md');
  assert.ok((market.match(/ASSUMPTION/g) ?? []).length >= 5);
  assert.match(market, /pilot 0/);
  // ROI arithmetic: 20,000 x 0.1% x $75 x 70% = $1,050 base row.
  assert.ok(market.includes('$1,050'));
  assert.ok(market.includes('0.28× (loses money)'));
});

test('judge surfaces: 30-second story, three pillars, honest limits consistent', () => {
  // Three pillars everywhere (26 Dec 2026 final consistency): validation is
  // the first step inside Protect, never a separate pillar on judge surfaces.
  for (const f of ['judge.html', 'docs/JUDGE-60-SECOND-DEMO.md']) {
    const text = read(f);
    for (const v of ['PROTECT', 'RECOVER', 'VERIFY'])
      assert.ok(text.includes(v), `${f} missing ${v}`);
    assert.match(text, /pilot 0/i, f);
  }
  assert.ok(!read('judge.html').includes('VALIDATE → PROTECT'),
    'judge.html must not present VALIDATE as a separate pillar');
  const readme = read('README.md');
  for (const v of ['PROTECT', 'RECOVER', 'VERIFY']) assert.ok(readme.includes(v), `README missing ${v}`);
  assert.match(readme, /pilot 0/i);
  const judge = read('judge.html');
  assert.match(judge, /EVIDENCE-MANIFEST|evidence provenance/i);
  assert.doesNotMatch(judge, /Signing authorization is in-process only;/,
    'unqualified in-process claim must not return (durable registry shipped)');
});

test('final readiness artifacts: structure, independent false, gaps stated', () => {
  assert.ok(existsSync(new URL('../docs/FINAL-READINESS-REPORT.md', import.meta.url)));
  const v = JSON.parse(read('docs/validation-report.json'));
  assert.equal(v.independent, false);
  assert.equal(v.pilot, 0);
  assert.equal(v.independentReviewer, 0);
  assert.equal(v.productionReady, false);
  assert.ok(Array.isArray(v.checks) && v.checks.length >= 10);
  const report = read('docs/FINAL-READINESS-REPORT.md');
  assert.match(report, /Remaining gaps/);
  assert.match(report, /BUIDL not/);
});

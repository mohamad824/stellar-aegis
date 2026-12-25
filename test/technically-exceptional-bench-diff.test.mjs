// Scale benchmark + differential verification (scripts/benchmark-scale.mjs,
// scripts/differential-verification.mjs). Fast, deterministic, no network:
// benchmark uses small sizes/targets here; differential runs without
// --testnet. The full-size runs are `npm run bench:scale` and
// `npm run verify:differential`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  runBenchmark, buildWorkload, DEFAULT_SIZES,
} from '../scripts/benchmark-scale.mjs';
import {
  runDifferential, sdpHashFromDocs, SDP_TESTNET_LEDGER,
} from '../scripts/differential-verification.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('bench workload is deterministic and SDP-shaped', () => {
  const a = buildWorkload(100);
  const b = buildWorkload(100);
  assert.deepEqual(a, b);
  assert.equal(a.length, 100);
  assert.equal(new Set(a.map(p => p.id)).size, 100);
  const statuses = {};
  for (const p of a) statuses[p.status] = (statuses[p.status] || 0) + 1;
  assert.deepEqual(statuses, { SUCCESS: 90, PENDING: 5, FAILED: 5 });
  for (const p of a) {
    assert.match(p.amount, /^\d+\.\d{7}$/);
    assert.equal(p.asset.code, 'USDC');
    assert.match(p.receiver_wallet.stellar_address, /^G[A-Z2-7]{55}$/);
    if (p.status === 'SUCCESS')
      assert.match(p.stellar_transaction_id, /^[0-9a-f]{64}$/);
  }
  assert.deepEqual(DEFAULT_SIZES, [1, 10, 100, 500, 1000]);
});

test('bench:scale report: SIMULATION baseline, both paths, percentiles, recovery', () => {
  const report = runBenchmark({ sizes: [1, 10, 100],
    targetInstructions: 300 });
  assert.equal(report.kind, 'stellar-praesidium/performance-benchmark/v1');
  assert.equal(report.evidenceType, 'SIMULATION');
  assert.match(report.disclaimer, /NOT a measurement of\s+a real SDP/);
  assert.match(report.disclaimer, /no claim about SDP/);
  assert.ok(report.environment.commit);
  assert.match(report.environment.node, /^v\d+/);
  assert.ok(report.environment.cpu);
  assert.ok(report.environment.totalMemBytes > 0);
  assert.ok(report.environment.timestamp);
  assert.match(report.environment.reproductionCommand, /bench:scale/);
  assert.equal(report.results.length, 3);
  for (const r of report.results) {
    for (const m of [r.baseline, r.praesidium]) {
      assert.equal(m.workloadSize, r.workloadSize);
      assert.ok(m.processed >= 300);
      assert.equal(m.errors, 0);
      assert.equal(m.errorRate, 0);
      assert.ok(m.throughputPerSec > 0);
      const { p50, p95, p99, samples } = m.perInstructionMs;
      assert.ok(samples >= 3);
      assert.ok(p50 > 0 && p50 <= p95 && p95 <= p99,
        `percentiles ordered: ${p50} <= ${p95} <= ${p99}`);
      assert.equal(typeof m.rssDeltaBytes, 'number');
    }
    // Same workload both paths: outcome counts cover every instruction.
    const sum = o => Object.values(o).reduce((x, y) => x + y, 0);
    assert.equal(sum(r.baseline.outcomes), r.baseline.processed);
    assert.equal(sum(r.praesidium.outcomes), r.praesidium.processed);
    assert.equal(r.praesidium.duplicatesBlocked, 0);
    // UNKNOWN recovery: all resolve to SETTLED_VERIFIED locally.
    assert.equal(r.recovery.unknownCount, r.workloadSize);
    assert.equal(r.recovery.resolvedSettledVerified, r.workloadSize);
    assert.ok(r.recovery.totalRecoveryMs >= 0);
  }
});

test('bench:scale CLI --json --write --out writes raw JSON report', () => {
  const dir = mkdtempSync(join(tmpdir(), 'praesidium-bench-'));
  const out = join(dir, 'PERFORMANCE-BENCHMARK.json');
  const stdout = execFileSync(process.execPath,
    [join(ROOT, 'scripts/benchmark-scale.mjs'),
      '--sizes', '1,10', '--target', '100', '--json',
      '--write', '--out', out],
    { encoding: 'utf8', timeout: 60_000 });
  const fromStdout = JSON.parse(stdout);
  const fromFile = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(fromStdout.kind, fromFile.kind);
  assert.equal(fromFile.results.length, 2);
  assert.equal(fromFile.evidenceType, 'SIMULATION');
});

test('verify:differential: no unclassified mismatch, honest classifications', async () => {
  const report = await runDifferential(); // no network by default
  assert.equal(report.kind,
    'stellar-praesidium/differential-verification/v1');
  assert.equal(report.verdict, 'PASS');
  assert.equal(report.summary.unclassified, 0);
  assert.ok(report.summary.totalVectors >= 40);
  assert.ok(report.summary.matches > 0);
  for (const m of report.mismatches) {
    assert.ok(['expected-divergence', 'bug', 'not-comparable']
      .includes(m.classification), `${m.id}: ${m.classification}`);
    assert.ok(m.rationale.length > 40, `${m.id} needs a rationale`);
  }
  // Known honest findings stay visible; the int64-overflow bug this
  // harness found on 26 Dec 2026 is fixed in stroopsOf, so those
  // vectors must now MATCH (regression guard, not tuned away).
  const byId = Object.fromEntries(report.mismatches.map(m => [m.id, m]));
  assert.equal(byId['amount-int64-overflow-1-stroop'], undefined);
  assert.equal(byId['amount-scientific'].classification,
    'expected-divergence');
  assert.equal(byId['address-muxed'].classification, 'expected-divergence');
  // Stroop-exact agreement where both sides accept.
  const vectors = Object.fromEntries(
    report.sections.sdkVsPraesidium.vectors.map(v => [v.id, v]));
  assert.equal(vectors['amount-int64-max'].result, 'MATCH');
  assert.equal(vectors['amount-int64-max'].sdk.stroops,
    '9223372036854775807');
  assert.equal(vectors['amount-int64-max'].praesidium.stroops,
    '9223372036854775807');
  assert.equal(vectors['amount-one-stroop'].sdk.stroops, '1');
  assert.equal(vectors['address-secret-seed'].result, 'MATCH');
  assert.equal(vectors['address-secret-seed'].sdk.accept, false);
  assert.equal(vectors['address-secret-seed'].praesidium.accept, false);
  assert.ok(!JSON.stringify(report).match(/\bS[A-Z2-7]{55}\b/),
    'report must never contain a seed-shaped string');
});

test('verify:differential: reconciliation fixture all match expectations', async () => {
  const report = await runDifferential();
  const cases = report.sections.reconciliationFixture.cases;
  assert.ok(cases.length >= 12);
  for (const c of cases)
    assert.equal(c.actual, c.expected, `${c.id}: ${c.detail}`);
  const statuses = new Set(cases.map(c => c.expected));
  for (const s of ['SETTLED_VERIFIED', 'DUPLICATE_PAYOUT',
    'INCORRECT_DESTINATION', 'INCORRECT_ASSET', 'INCORRECT_AMOUNT',
    'FAILED_ON_LEDGER', 'UNRESOLVED_UNKNOWN', 'MISSING_EVIDENCE'])
    assert.ok(statuses.has(s), `fixture covers ${s}`);
});

test('verify:differential: Python verifier NOT_COMPARABLE, JS receipt verified', async () => {
  const report = await runDifferential();
  const py = report.sections.pythonVerifier;
  assert.equal(py.status, 'NOT_COMPARABLE');
  assert.equal(py.classification, 'not-comparable');
  assert.equal(py.receiptFormat,
    'stellar-praesidium/verifiable-receipt/v1');
  assert.equal(py.pythonKnowsEcosystemFormat, false);
  if (py.pythonAvailable) assert.notEqual(py.pythonExitCode, 0,
    'Python verifier must not rubber-stamp an ecosystem receipt');
  assert.equal(py.jsVerifyIntact.integrity, 'VERIFIED');
  assert.equal(py.jsVerifyIntact.settlement, 'VERIFIED');
  assert.equal(py.jsVerifyTampered.integrity, 'INVALID');
});

test('verify:differential: testnet skipped by default, hash from SDP doc', async () => {
  const report = await runDifferential();
  assert.equal(report.sections.testnetReadBack.status, 'SKIPPED');
  assert.equal(report.sections.testnetReadBack.label, 'REAL TESTNET');
  const { hash, ledger } = sdpHashFromDocs();
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(ledger, SDP_TESTNET_LEDGER);
  assert.equal(SDP_TESTNET_LEDGER, 6_434_451);
});

test('verify:differential CLI --json --write --out exits 0, machine-readable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'praesidium-diff-'));
  const out = join(dir, 'DIFFERENTIAL-VERIFICATION.json');
  const stdout = execFileSync(process.execPath,
    [join(ROOT, 'scripts/differential-verification.mjs'),
      '--json', '--write', '--out', out],
    { encoding: 'utf8', timeout: 60_000 });
  const report = JSON.parse(stdout);
  assert.equal(report.verdict, 'PASS');
  assert.equal(report.summary.unclassified, 0);
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).summary,
    report.summary);
});

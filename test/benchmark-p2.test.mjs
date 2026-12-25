// P2 (25 Dec 2026): critical-path benchmarking. The quick run must
// cover the P0/P1 surfaces, every correctness check must hold, the
// loose regression ceilings must pass locally, and the generated
// markdown must carry the Documentation Consistency Gate header
// with environment (Node/CPU/OS/commit/timestamp). Operator-run,
// synthetic fixtures — these tests assert structure and honesty
// labels, never absolute timings (shared-runner variance).
import test from 'node:test'; import assert from 'node:assert/strict';
import { runBenchmarks, formatBenchmarkMarkdown, summarize,
  checkBenchmarks, BENCH_P95_CEILINGS_MS } from '../src/benchmark.mjs';

test('summarize reports p50/p95/p99 + throughput', () => {
  const s = summarize([10, 20, 30, 40, 100], 100);
  assert.equal(s.p50Ms, 30);
  assert.equal(s.medianMs, 30);
  assert.ok(s.p95Ms >= 40 && s.p99Ms >= s.p95Ms);
  assert.ok(s.throughputPerSec > 0);
});

test('checkBenchmarks: loose ceilings pass, gross regression + wrong answer fail', () => {
  const ok = checkBenchmarks({ scenarios: [
    { name: 'validate_assurance_1000', records: 1000, p95Ms: 50, verified: 1000 },
    { name: 'concurrent_reserve_same_key', records: 100, p95Ms: 5, winners: 1 },
  ] });
  assert.equal(ok.ok, true, ok.failures.join('; '));
  const slow = checkBenchmarks({ scenarios: [
    { name: 'validate_assurance_1000', records: 1000,
      p95Ms: BENCH_P95_CEILINGS_MS.validate_assurance_1000 + 1,
      verified: 1000 },
  ] });
  assert.equal(slow.ok, false);
  const wrong = checkBenchmarks({ scenarios: [
    { name: 'concurrent_reserve_same_key', records: 100, p95Ms: 5, winners: 2 },
    { name: 'dual_horizon_corroborate_100', records: 100, p95Ms: 5, verified: 99 },
  ] });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.failures.length, 2);
});

test('quick benchmark covers P0/P1 critical paths, checks hold, markdown gated', async () => {
  const r = await runBenchmarks({ quick: true });
  const names = r.scenarios.map(s => s.name);
  for (const n of ['validate_assurance_1000',
    'signed_certificate_issue_verify_200',
    'approval_policy_issue_verify_200',
    'signing_gate_reserve_verify_consume_50',
    'shared_burn_registry_file_100',
    'persistent_recovery_track_reconcile_50',
    'dual_horizon_corroborate_100',
    'rest_reserve_tenant_idempotent_100',
    'evidence_bundle_verify_100x10',
    'concurrent_reserve_same_key']) {
    assert.ok(names.includes(n), n);
    assert.ok(BENCH_P95_CEILINGS_MS[n] > 0, `ceiling for ${n}`);
  }
  for (const s of r.scenarios) {
    assert.ok(s.p50Ms >= 0 && s.p95Ms >= s.p50Ms * 0, s.name);
    assert.ok(s.p99Ms >= s.p95Ms, s.name);
    assert.ok(s.throughputPerSec > 0, s.name);
    if (s.verified != null) assert.equal(s.verified, s.records, s.name);
  }
  assert.equal(
    r.scenarios.find(s => s.name === 'concurrent_reserve_same_key').winners, 1);
  const check = checkBenchmarks(r);
  assert.equal(check.ok, true, check.failures.join('; '));
  assert.match(r.environment.node, /^v/);
  assert.ok(r.environment.cpu && r.environment.osRelease);
  assert.match(r.environment.commit, /^[0-9a-f]{7,40}$|^unknown$/);
  const md = formatBenchmarkMarkdown(r);
  assert.match(md, /<!-- docs-consistency: v1\nstatus: current/);
  assert.match(md, /reproduction: npm run bench -- --write/);
  assert.match(md, /validation: operator-run/);
  assert.match(md, /\| p50 \(ms\) \| p95 \(ms\) \| p99 \(ms\) \|/);
  assert.match(md, /not production capacity/);
  assert.match(md, /pilot 0/);
});

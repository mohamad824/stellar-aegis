// Distributed recovery metrics: failover duration, recovery time,
// duplicate prevention, lost rate, consistency violations, and
// reconciliation accuracy — all from the deterministic single-host
// simulation, labelled as such. No wall clock, no network.
import test from 'node:test'; import assert from 'node:assert/strict';
import {
  computeRecoveryMetrics, measureRecoveryMetrics, measureFaultScenario,
  runReconciliationBenchmark, formatRecoveryMetricsMarkdown,
  metricsFromScenarioResult, percentile, RECOVERY_METRICS_SCOPE,
} from '../src/recovery-metrics.mjs';
import { runFaultSuite, FAULT_SCENARIO_NAMES } from '../src/fault-injection.mjs';

test('recovery metrics: full suite measured, labelled simulation, sane values', () => {
  const report = measureRecoveryMetrics({ seeds: ['metrics-1'] });
  assert.equal(report.ok, true, JSON.stringify(report.errors));
  assert.equal(report.simulated, true);
  assert.equal(report.singleHost, true);
  assert.match(report.scope, /single-host simulation/);
  assert.match(report.scope, /not production proof/);
  assert.equal(report.perScenario.length, FAULT_SCENARIO_NAMES.length);
  assert.deepEqual(report.perScenario.map(m => m.scenario), FAULT_SCENARIO_NAMES);

  const a = report.aggregate;
  assert.equal(a.scenarios, 6);
  assert.equal(a.recoveredScenarios + a.heldScenarios, 6);
  // The stale-replica scenario must HOLD: held, no promotion, failover n/a.
  const stale = report.perScenario.find(m => m.scenario === 'stale_replica');
  assert.equal(stale.recovered, false);
  assert.equal(stale.failoverDurationMs, null);
  assert.equal(stale.recoveryTimeMs, null);
  assert.ok(a.heldScenarios >= 1);
  // Failover/recovery distributions exist for promoted scenarios.
  assert.ok(a.failoverDurationMs.samples >= 3);
  assert.ok(a.failoverDurationMs.p50 > 0);
  assert.ok(a.failoverDurationMs.p95 >= a.failoverDurationMs.p50);
  assert.ok(a.recoveryTimeMs.samples >= 4);
  assert.ok(a.recoveryTimeMs.max >= a.recoveryTimeMs.mean);
  // Safety invariants of the decision code under fault injection.
  assert.equal(a.duplicateSettlements, 0);
  assert.equal(a.duplicateRate, 0);
  assert.ok(a.duplicateAttempts > 0);
  assert.equal(a.duplicatesPrevented, a.duplicateAttempts);
  assert.equal(a.duplicatePreventionRate, 1);
  assert.equal(a.lostCount, 0);
  assert.equal(a.lostRate, 0);
  assert.equal(a.consistencyViolations, 0);
  assert.deepEqual(a.violationsByType, {});
  // Reconciliation benchmark against ground truth.
  assert.equal(report.reconciliation.reconciliationAccuracy, 1);
  assert.equal(report.reconciliation.dangerousFalseReissues, 0);
  assert.equal(report.reconciliation.falseHolds, 0);
  assert.match(report.digest, /^[0-9a-f]{64}$/);
});

test('recovery metrics: deterministic across runs, seed-sensitive', () => {
  const r1 = measureRecoveryMetrics({ seeds: ['s1', 's2'], payoutCount: 17 });
  const r2 = measureRecoveryMetrics({ seeds: ['s1', 's2'], payoutCount: 17 });
  assert.deepEqual(r1, r2);
  const r3 = measureRecoveryMetrics({ seeds: ['s3', 's2'], payoutCount: 17 });
  assert.notEqual(r1.digest, r3.digest);
  assert.equal(r1.aggregate.scenarios, 12);
});

test('recovery metrics: per-scenario failover vs recovery durations from trace', () => {
  const crash = measureFaultScenario('primary_crash', { seed: 'm-crash' });
  assert.equal(crash.ok, true);
  const m = crash.perScenario[0];
  assert.ok(m.failoverDurationMs > 0);
  assert.ok(m.recoveryTimeMs >= m.failoverDurationMs);
  assert.equal(m.promotedAtMs - m.faultAtMs, m.failoverDurationMs);

  const dup = measureFaultScenario('duplicate_delivery', { seed: 'm-dup' });
  const d = dup.perScenario[0];
  assert.ok(d.duplicateAttempts > 0);
  assert.equal(d.duplicateSettlements, 0);
  assert.equal(d.duplicatePreventionRate, 1);
  assert.equal(d.failoverDurationMs, null); // no promotion in this scenario
});

test('recovery metrics: foreign/bad traces fail closed; violations audited, not trusted', () => {
  assert.equal(computeRecoveryMetrics([]).ok, false);
  assert.equal(computeRecoveryMetrics('nope').ok, false);
  assert.equal(computeRecoveryMetrics([{ scenario: 'x' }]).ok, false);
  assert.equal(metricsFromScenarioResult(null), null);

  // A trace with a duplicate settlement + lost commit is caught by the
  // auditor even if its embedded metrics claim perfection.
  const suite = runFaultSuite({ seed: 'audit-1' });
  const forged = structuredClone(suite.results[0]);
  forged.metrics.duplicateSettlements = 0;
  forged.metrics.consistencyViolations = 0;
  const settled = forged.events.find(e => e.type === 'settlement');
  forged.events.push({ ...settled, tMs: settled.tMs + 1 });
  forged.events.push({ tMs: settled.tMs + 2, type: 'intent_committed',
    idempotencyKey: 'pay-lost-forever' });
  const m = metricsFromScenarioResult(forged);
  assert.ok(m.consistencyViolations >= 2, JSON.stringify(m.violationsByType));
  assert.equal(m.violationsByType.duplicate_settlement, 1);
  assert.equal(m.violationsByType.lost_committed_intent, 1);
  assert.equal(m.lostCount, 1);
  assert.ok(m.lostRate > 0);
});

test('reconciliation benchmark: accuracy, confusion, no dangerous false reissue', () => {
  const bench = runReconciliationBenchmark({ seed: 'bench-1', count: 100 });
  assert.equal(bench.count, 100);
  assert.equal(bench.correct, 100);
  assert.equal(bench.reconciliationAccuracy, 1);
  assert.equal(bench.dangerousFalseReissues, 0);
  for (const key of ['settled->settled', 'missing_proven->missing_proven',
      'unknown_submitted->unknown', 'unknown_stale_ledger->unknown',
      'duplicate->duplicate'])
    assert.equal(bench.confusion[key], 20, key);
  assert.deepEqual(runReconciliationBenchmark({ seed: 'bench-1', count: 100 }), bench);
  assert.throws(() => runReconciliationBenchmark({ count: 3 }), /count/);
});

test('recovery metrics markdown: scope label next to numbers, held shown as n/a', () => {
  const report = measureRecoveryMetrics({ seeds: ['md-1'] });
  const md = formatRecoveryMetricsMarkdown(report);
  assert.match(md, /single-host simulation/);
  assert.match(md, /not production proof/);
  assert.match(md, /Failover duration/);
  assert.match(md, /Reconciliation accuracy/);
  assert.match(md, /stale_replica/);
  assert.match(md, /n\/a \(no promotion\)/);
  assert.ok(md.includes(report.digest));
  assert.match(formatRecoveryMetricsMarkdown({ ok: false, errors: ['x'] }),
    /unavailable/);
  assert.equal(percentile([], 0.5), null);
  assert.equal(percentile([10, 20, 30], 0.5), 20);
  assert.match(RECOVERY_METRICS_SCOPE, /logical clock/);
});

// Distributed 2.0 — sweep + invariant gate over the fault-injection
// simulation and the recovery metrics.
//
// V1 measured one seed / one cluster shape. Distributed 2.0 sweeps
// seeds × cluster sizes (3/5/7 voters) × payout counts across all six
// fault scenarios, classifies every run's outcome
// (RECOVERED / HELD_SAFE / VIOLATION), and gates on the invariants
// that must hold in EVERY run, not on average:
//   duplicate settlements == 0, lost committed intents == 0,
//   trace-audited consistency violations == 0, dangerous false
//   reissues == 0, and a held scenario must have promoted nobody.
// Averages can hide one catastrophic run; the gate cannot. Any
// invariant breach makes the whole report ok:false with the offending
// runs named. Malformed sweep inputs fail closed (throw), never
// silently shrink the sweep.
//
// Honest scope, unchanged: deterministic single-host simulation with a
// logical clock, exercising the real decision code. This is not a
// multi-host deployment, not partition/failover proof on real
// machines, and its millisecond values are simulated logical time.
import { canonicalJson, sha256Hex } from './chain.mjs';
import { FAULT_SCENARIO_NAMES, runFaultSuite } from './fault-injection.mjs';
import {
  computeRecoveryMetrics, runReconciliationBenchmark,
} from './recovery-metrics.mjs';

export const DISTRIBUTED2_FORMAT = 'stellar-aegis/distributed2/v1';
export const DISTRIBUTED2_SCOPE =
  'deterministic single-host simulation sweep (logical clock); not a '
  + 'multi-host deployment, not production proof';
export const DISTRIBUTED2_OUTCOMES = Object.freeze(
  ['RECOVERED', 'HELD_SAFE', 'VIOLATION']);

/** Classify one fault-scenario result. Pure; foreign results welcome. */
export function classifyDistributedOutcome(result) {
  const m = result?.metrics;
  if (!result || !m || !Array.isArray(result.events))
    return { outcome: 'VIOLATION', reasons: ['malformed scenario result'] };
  const reasons = [];
  if ((m.duplicateSettlements ?? 0) > 0)
    reasons.push(`duplicateSettlements=${m.duplicateSettlements}`);
  if ((m.lostCount ?? 0) > 0) reasons.push(`lostCount=${m.lostCount}`);
  if ((m.consistencyViolations ?? 0) > 0)
    reasons.push(`consistencyViolations=${m.consistencyViolations}`);
  const promoted = result.events.some(e => e.type === 'promotion');
  if (!m.recovered && promoted)
    reasons.push('promoted a node but scenario did not recover');
  if (m.recovered && result.verdict !== null
      && result.verdict !== 'PROMOTE'
      && result.scenario !== 'duplicate_delivery'
      && result.scenario !== 'delayed_delivery')
    reasons.push(`recovered under verdict ${result.verdict}`);
  if (reasons.length) return { outcome: 'VIOLATION', reasons };
  return { outcome: m.recovered ? 'RECOVERED' : 'HELD_SAFE', reasons: [] };
}

function validateSweep({ seeds, nodeCounts, payoutCounts, scenarios }) {
  if (!Array.isArray(seeds) || !seeds.length
      || seeds.some(s => typeof s !== 'string' || !s))
    throw new Error('seeds must be a non-empty array of non-empty strings');
  if (new Set(seeds).size !== seeds.length)
    throw new Error('seeds must be distinct (duplicate seeds inflate the sweep)');
  if (!Array.isArray(nodeCounts) || !nodeCounts.length
      || nodeCounts.some(n => !Number.isSafeInteger(n) || n < 3 || n % 2 === 0))
    throw new Error('nodeCounts must be odd integers >= 3 (quorum clusters)');
  if (!Array.isArray(payoutCounts) || !payoutCounts.length
      || payoutCounts.some(n => !Number.isSafeInteger(n) || n < 5))
    throw new Error('payoutCounts must be integers >= 5');
  if (!Array.isArray(scenarios) || !scenarios.length
      || scenarios.some(s => !FAULT_SCENARIO_NAMES.includes(s)))
    throw new Error(`scenarios must be drawn from ${FAULT_SCENARIO_NAMES.join(', ')}`);
}

/**
 * Run the sweep. Defaults: 5 seeds × {3,5,7} nodes × {20,50} payouts
 * × 6 scenarios = 180 runs, plus a reconciliation benchmark per seed.
 */
export function runDistributed2Sweep({
  seeds = ['aegis-1', 'aegis-2', 'aegis-3', 'aegis-4', 'aegis-5'],
  nodeCounts = [3, 5, 7],
  payoutCounts = [20, 50],
  scenarios = FAULT_SCENARIO_NAMES,
  reconciliationCount = 100,
} = {}) {
  validateSweep({ seeds, nodeCounts, payoutCounts, scenarios });
  if (!Number.isSafeInteger(reconciliationCount) || reconciliationCount < 5)
    throw new Error('reconciliationCount must be an integer >= 5');
  const runs = [];
  const allResults = [];
  for (const seed of seeds)
    for (const nodeCount of nodeCounts)
      for (const payoutCount of payoutCounts) {
        const suite = runFaultSuite(
          { seed, nodeCount, payoutCount, scenarios });
        for (const result of suite.results) {
          allResults.push(result);
          const { outcome, reasons } = classifyDistributedOutcome(result);
          runs.push({ seed, nodeCount, payoutCount,
            scenario: result.scenario, verdict: result.verdict,
            outcome, reasons,
            duplicateSettlements: result.metrics.duplicateSettlements,
            lostCount: result.metrics.lostCount,
            consistencyViolations: result.metrics.consistencyViolations,
            duplicateAttempts: result.metrics.duplicateAttempts,
            settledCount: result.metrics.settledCount,
            heldCount: result.metrics.heldCount,
            recoveryTimeMs: result.metrics.recoveryTimeMs });
        }
      }
  const metrics = computeRecoveryMetrics(allResults);
  const reconciliations = seeds.map(seed => runReconciliationBenchmark(
    { seed: `${seed}/reconciliation`, count: reconciliationCount }));
  const outcomes = { RECOVERED: 0, HELD_SAFE: 0, VIOLATION: 0 };
  for (const r of runs) outcomes[r.outcome]++;
  const byScenario = {};
  for (const name of scenarios) {
    const rs = runs.filter(r => r.scenario === name);
    byScenario[name] = {
      runs: rs.length,
      recovered: rs.filter(r => r.outcome === 'RECOVERED').length,
      heldSafe: rs.filter(r => r.outcome === 'HELD_SAFE').length,
      violations: rs.filter(r => r.outcome === 'VIOLATION').length,
      duplicateSettlements: rs.reduce((s, r) => s + r.duplicateSettlements, 0),
      lostCount: rs.reduce((s, r) => s + r.lostCount, 0),
    };
  }
  const recon = {
    seeds: seeds.length, countPerSeed: reconciliationCount,
    total: reconciliations.reduce((s, r) => s + r.count, 0),
    correct: reconciliations.reduce((s, r) => s + r.correct, 0),
    dangerousFalseReissues: reconciliations
      .reduce((s, r) => s + r.dangerousFalseReissues, 0),
    falseHolds: reconciliations.reduce((s, r) => s + r.falseHolds, 0),
  };
  recon.accuracy = recon.total
    ? Math.round((recon.correct / recon.total) * 1e6) / 1e6 : null;
  const invariantBreaches = runs.filter(r => r.outcome === 'VIOLATION')
    .map(r => ({ seed: r.seed, nodeCount: r.nodeCount,
      payoutCount: r.payoutCount, scenario: r.scenario, reasons: r.reasons }));
  if (recon.dangerousFalseReissues > 0)
    invariantBreaches.push({ scenario: 'reconciliation-benchmark',
      reasons: [`dangerousFalseReissues=${recon.dangerousFalseReissues}`] });
  const report = {
    format: DISTRIBUTED2_FORMAT, scope: DISTRIBUTED2_SCOPE,
    simulated: true, singleHost: true,
    ok: invariantBreaches.length === 0 && metrics.ok === true,
    inputs: { seeds: [...seeds], nodeCounts: [...nodeCounts],
      payoutCounts: [...payoutCounts], scenarios: [...scenarios],
      reconciliationCount },
    totalRuns: runs.length, outcomes, byScenario,
    aggregate: metrics.ok ? metrics.aggregate : null,
    reconciliation: recon,
    invariantBreaches,
    runs,
  };
  report.digest = sha256Hex(canonicalJson({
    inputs: report.inputs, outcomes, byScenario,
    aggregate: report.aggregate, reconciliation: recon,
    invariantBreaches }));
  return report;
}

export function formatDistributed2Markdown(report) {
  const a = report.aggregate;
  const pct = r => (r === null || r === undefined
    ? 'n/a' : `${(r * 100).toFixed(2)}%`);
  const lines = [
    '## Distributed 2.0 sweep',
    '',
    `> Scope: ${report.scope}. Simulated: ${report.simulated}, `
      + `single host: ${report.singleHost}.`,
    '',
    '| Metric | Value |', '|---|---|',
    `| Runs | ${report.totalRuns} (${report.inputs.seeds.length} seeds × `
      + `${report.inputs.nodeCounts.join('/')} nodes × `
      + `${report.inputs.payoutCounts.join('/')} payouts × `
      + `${report.inputs.scenarios.length} scenarios) |`,
    `| Outcomes | RECOVERED ${report.outcomes.RECOVERED}, `
      + `HELD_SAFE ${report.outcomes.HELD_SAFE}, `
      + `VIOLATION ${report.outcomes.VIOLATION} |`,
    `| Invariant gate | ${report.ok ? 'PASS' : 'FAIL'} `
      + `(${report.invariantBreaches.length} breach(es)) |`,
  ];
  if (a) lines.push(
    `| Duplicate settlements | ${a.duplicateSettlements} `
      + `(attempts prevented ${a.duplicatesPrevented}/${a.duplicateAttempts}) |`,
    `| Lost committed intents | ${a.lostCount}/${a.payoutCount} `
      + `(rate ${pct(a.lostRate)}) |`,
    `| Consistency violations (trace-audited) | ${a.consistencyViolations} |`,
    `| Failover duration (logical clock) | `
      + `${a.failoverDurationMs.samples
        ? `p50 ${a.failoverDurationMs.p50}ms, p95 ${a.failoverDurationMs.p95}ms, max ${a.failoverDurationMs.max}ms (n=${a.failoverDurationMs.samples})`
        : 'n/a'} |`,
    `| Recovery time (logical clock) | `
      + `${a.recoveryTimeMs.samples
        ? `p50 ${a.recoveryTimeMs.p50}ms, p95 ${a.recoveryTimeMs.p95}ms, max ${a.recoveryTimeMs.max}ms (n=${a.recoveryTimeMs.samples})`
        : 'n/a'} |`);
  lines.push(
    `| Reconciliation accuracy | ${report.reconciliation.correct}/`
      + `${report.reconciliation.total} (${pct(report.reconciliation.accuracy)}), `
      + `dangerous false reissues ${report.reconciliation.dangerousFalseReissues}, `
      + `false holds ${report.reconciliation.falseHolds} |`,
    '',
    '| Scenario | Runs | Recovered | Held safe | Violations | Dup settlements | Lost |',
    '|---|---|---|---|---|---|---|');
  for (const [name, s] of Object.entries(report.byScenario))
    lines.push(`| ${name} | ${s.runs} | ${s.recovered} | ${s.heldSafe} `
      + `| ${s.violations} | ${s.duplicateSettlements} | ${s.lostCount} |`);
  lines.push('', `Report digest: \`${report.digest}\``);
  return lines.join('\n');
}

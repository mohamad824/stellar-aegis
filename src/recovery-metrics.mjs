// Distributed recovery metrics — measured, not asserted.
//
// Every number here is computed from the deterministic, seeded,
// single-host fault-injection simulation in fault-injection.mjs (which
// exercises the real recovery decision code) plus a ground-truth
// reconciliation benchmark against reconcileAfterFailover. This is a
// MODEL on one host with a logical clock: it is not a multi-host
// deployment, not production proof, and its millisecond values are
// simulated logical time, not wall-clock latency. Every report is
// stamped `simulated: true, singleHost: true` and the Markdown formatter
// repeats that label next to the numbers.
//
// Metrics:
//   failoverDurationMs   fault injected -> new primary promoted
//                        (null when nobody was promoted, e.g. the
//                        stale-replica HOLD — reported, never faked as 0)
//   recoveryTimeMs       fault injected -> service restored/drained
//   duplicatePrevention  duplicate attempts made vs prevented, and
//                        duplicate settlements that still occurred
//   lostRate             committed intents neither settled nor held
//   consistencyViolations audited from the trace with auditTrace
//                        (recomputed here, not copied from the sim)
//   reconciliationAccuracy classified correctly vs ground truth in a
//                        seeded benchmark, incl. dangerous false reissues
import { canonicalJson, sha256Hex } from './chain.mjs';
import {
  FAULT_SCENARIO_NAMES, auditTrace, createSeededRandom,
  runFaultScenario, runFaultSuite,
} from './fault-injection.mjs';
import { reconcileAfterFailover } from './recovery-intelligence.mjs';

export const RECOVERY_METRICS_FORMAT = 'stellar-aegis/recovery-metrics/v1';
export const RECOVERY_METRICS_SCOPE =
  'deterministic single-host simulation (logical clock); not a multi-host deployment, not production proof';

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const round6 = n => (n === null ? null : Math.round(n * 1e6) / 1e6);

// Nearest-rank percentile over a sorted copy; null for empty input
// (an absent measurement is reported as absent, never as zero).
export function percentile(values, q) {
  const sorted = [...values].filter(v => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (!sorted.length) return null;
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(q * sorted.length)));
  return sorted[rank - 1];
}
function distribution(values) {
  const nums = values.filter(v => typeof v === 'number' && Number.isFinite(v));
  if (!nums.length)
    return { samples: 0, mean: null, p50: null, p95: null, max: null, min: null };
  return {
    samples: nums.length,
    mean: round6(nums.reduce((s, v) => s + v, 0) / nums.length),
    p50: percentile(nums, 0.5), p95: percentile(nums, 0.95),
    max: Math.max(...nums), min: Math.min(...nums),
  };
}

// Per-scenario metrics recomputed from the trace events themselves.
export function metricsFromScenarioResult(result) {
  if (!isObj(result) || !Array.isArray(result.events) || !isObj(result.metrics))
    return null;
  const events = result.events;
  const fault = events.find(e => e.type === 'fault_injected');
  const promotion = events.find(e => e.type === 'promotion');
  const faultAtMs = result.faultAtMs ?? fault?.tMs ?? null;
  const violations = auditTrace(events);
  const violationsByType = {};
  for (const v of violations)
    violationsByType[v.type] = (violationsByType[v.type] || 0) + 1;
  const committed = new Set(events.filter(e => e.type === 'intent_committed')
    .map(e => e.idempotencyKey));
  const settledKeys = new Set(events.filter(e => e.type === 'settlement')
    .map(e => e.idempotencyKey));
  const heldKeys = new Set(events.filter(e => e.type === 'intent_held')
    .map(e => e.idempotencyKey));
  const lost = [...committed].filter(k => !settledKeys.has(k) && !heldKeys.has(k));
  const duplicateAttempts = events.filter(
    e => e.type === 'duplicate_attempt_rejected').length;
  const duplicateSettlements = result.metrics.duplicateSettlements ?? 0;
  const payoutCount = result.metrics.payoutCount ?? committed.size;
  return {
    scenario: result.scenario ?? null,
    seed: result.seed ?? null,
    verdict: result.verdict ?? null,
    promotedNodeId: result.promotedNodeId ?? null,
    recovered: result.metrics.recovered ?? (result.recoveredAtMs != null),
    faultAtMs,
    promotedAtMs: promotion?.tMs ?? null,
    recoveredAtMs: result.recoveredAtMs ?? null,
    failoverDurationMs: faultAtMs !== null && promotion
      ? promotion.tMs - faultAtMs : null,
    recoveryTimeMs: result.metrics.recoveryTimeMs
      ?? (faultAtMs !== null && result.recoveredAtMs != null
        ? result.recoveredAtMs - faultAtMs : null),
    payoutCount,
    committedCount: committed.size,
    settledCount: settledKeys.size,
    heldCount: heldKeys.size,
    lostCount: lost.length,
    lostRate: payoutCount ? round6(lost.length / payoutCount) : null,
    duplicateAttempts,
    duplicatesPrevented: duplicateAttempts,
    duplicateSettlements,
    duplicateRate: payoutCount ? round6(duplicateSettlements / payoutCount) : null,
    // Prevention rate is attempts prevented / attempts made. With zero
    // attempts it is null (unmeasured), never a fabricated 100%.
    duplicatePreventionRate: duplicateAttempts
      ? round6(duplicateAttempts / (duplicateAttempts + duplicateSettlements))
      : null,
    consistencyViolations: violations.length,
    violationsByType,
    reconciledEvents: events.filter(e => e.type === 'reconciled').length,
  };
}

/**
 * Aggregate metrics over fault-suite results (foreign traces welcome:
 * malformed results fail closed with ok:false instead of zero-filled
 * metrics). Pure function of its input.
 */
export function computeRecoveryMetrics(results) {
  if (!Array.isArray(results) || results.length === 0)
    return { ok: false, status: 'UNKNOWN', simulated: true, singleHost: true,
      scope: RECOVERY_METRICS_SCOPE,
      errors: ['results must be a non-empty array of fault-scenario results'] };
  const perScenario = [];
  for (let i = 0; i < results.length; i++) {
    const m = metricsFromScenarioResult(results[i]);
    if (!m)
      return { ok: false, status: 'UNKNOWN', simulated: true, singleHost: true,
        scope: RECOVERY_METRICS_SCOPE,
        errors: [`results[${i}] is not a fault-scenario result (events/metrics missing); refusing to fabricate metrics`] };
    perScenario.push(m);
  }
  const sum = field => perScenario.reduce((s, m) => s + (m[field] || 0), 0);
  const payoutCount = sum('payoutCount');
  const duplicateAttempts = sum('duplicateAttempts');
  const duplicateSettlements = sum('duplicateSettlements');
  const lostCount = sum('lostCount');
  const violationsByType = {};
  for (const m of perScenario)
    for (const [type, n] of Object.entries(m.violationsByType))
      violationsByType[type] = (violationsByType[type] || 0) + n;
  const aggregate = {
    scenarios: perScenario.length,
    recoveredScenarios: perScenario.filter(m => m.recovered).length,
    heldScenarios: perScenario.filter(m => !m.recovered).length,
    payoutCount,
    settledCount: sum('settledCount'),
    heldCount: sum('heldCount'),
    lostCount,
    lostRate: payoutCount ? round6(lostCount / payoutCount) : null,
    duplicateAttempts,
    duplicatesPrevented: duplicateAttempts,
    duplicateSettlements,
    duplicateRate: payoutCount ? round6(duplicateSettlements / payoutCount) : null,
    duplicatePreventionRate: duplicateAttempts
      ? round6(duplicateAttempts / (duplicateAttempts + duplicateSettlements)) : null,
    consistencyViolations: sum('consistencyViolations'),
    violationsByType,
    failoverDurationMs: distribution(perScenario.map(m => m.failoverDurationMs)),
    recoveryTimeMs: distribution(perScenario.map(m => m.recoveryTimeMs)),
  };
  return { ok: true, format: RECOVERY_METRICS_FORMAT, simulated: true,
    singleHost: true, scope: RECOVERY_METRICS_SCOPE,
    perScenario, aggregate,
    digest: sha256Hex(canonicalJson({ perScenario, aggregate })) };
}

/**
 * Ground-truth reconciliation benchmark: seeded intents in five known
 * states are classified by the real reconcileAfterFailover and scored
 * against the truth. The dangerous error is a false reissue (eligible
 * while actually settled/duplicate/unknown) — counted separately and
 * never averaged away.
 * Categories: settled (one ledger payment), missing_proven (never
 * submitted, fresh scan, no payment), unknown_submitted (submitted,
 * lease expired, no payment in fresh scan), unknown_stale_ledger (no
 * payment seen but scan is stale), duplicate (two ledger payments).
 */
export function runReconciliationBenchmark({ seed = 'aegis-recon-1', count = 100 } = {}) {
  if (!Number.isInteger(count) || count < 5)
    throw new Error('count must be an integer >= 5 (one per category at least)');
  const rng = createSeededRandom(seed);
  const categories = ['settled', 'missing_proven', 'unknown_submitted',
    'unknown_stale_ledger', 'duplicate'];
  const expectedStatus = {
    settled: 'settled', missing_proven: 'missing_proven',
    unknown_submitted: 'unknown', unknown_stale_ledger: 'unknown',
    duplicate: 'duplicate',
  };
  const NOW = 10_000_000;
  const cases = Array.from({ length: count }, (_, i) => ({
    key: `recon-${String(i).padStart(4, '0')}`,
    category: categories[i % categories.length],
    jitter: Math.floor(rng() * 1000),
  }));
  // Deterministic shuffle so category order cannot leak into the result.
  for (let i = cases.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [cases[i], cases[j]] = [cases[j], cases[i]];
  }
  const build = subset => {
    const expected = [], payments = [], reservations = [];
    for (const c of subset) {
      expected.push({ idempotencyKey: c.key });
      const hash = sha256Hex(`recon-bench/${seed}/${c.key}`).slice(0, 32);
      if (c.category === 'settled' || c.category === 'duplicate')
        payments.push({ idempotencyKey: c.key, hash, successful: true });
      if (c.category === 'duplicate')
        payments.push({ idempotencyKey: c.key,
          hash: sha256Hex(`recon-bench/${seed}/${c.key}/2`).slice(0, 32),
          successful: true });
      reservations.push({
        id: `res-${c.key}`, idempotencyKey: c.key,
        status: c.category === 'unknown_submitted' ? 'unknown' : 'reserved',
        submitted: c.category === 'unknown_submitted'
          || c.category === 'settled' || c.category === 'duplicate',
        reservedAtMs: NOW - 120000 - c.jitter,
        expiresAtMs: NOW - 60000 - c.jitter,
      });
    }
    return { expected, payments, reservations };
  };
  const fresh = cases.filter(c => c.category !== 'unknown_stale_ledger');
  const stale = cases.filter(c => c.category === 'unknown_stale_ledger');
  const rowsByKey = new Map();
  for (const [subset, ledgerCheckedAtMs] of [[fresh, NOW], [stale, NOW - 3_600_000]]) {
    if (!subset.length) continue;
    const { expected, payments, reservations } = build(subset);
    const rec = reconcileAfterFailover(expected, payments,
      { nowMs: NOW, ledgerCheckedAtMs, reservations });
    for (const row of rec.rows) rowsByKey.set(row.idempotencyKey, row);
  }
  const confusion = {};
  let correct = 0, falseReissues = 0, falseHolds = 0;
  for (const c of cases) {
    const row = rowsByKey.get(c.key);
    const want = expectedStatus[c.category];
    const got = row?.status ?? 'missing_row';
    confusion[`${c.category}->${got}`] = (confusion[`${c.category}->${got}`] || 0) + 1;
    if (got === want) correct++;
    if (row?.action === 'reissue_eligible_once' && c.category !== 'missing_proven')
      falseReissues++;
    if (c.category === 'missing_proven' && row?.action !== 'reissue_eligible_once')
      falseHolds++;
  }
  return {
    simulated: true, singleHost: true, scope: RECOVERY_METRICS_SCOPE,
    seed, count,
    correct, incorrect: count - correct,
    reconciliationAccuracy: round6(correct / count),
    dangerousFalseReissues: falseReissues,
    falseHolds,
    confusion,
    digest: sha256Hex(canonicalJson({ seed, count, correct,
      falseReissues, falseHolds, confusion })),
  };
}

/**
 * Full deterministic measurement: fault suite across `seeds` (each seed
 * runs every scenario) + reconciliation benchmark. Same inputs =>
 * byte-identical report and digest.
 */
export function measureRecoveryMetrics({
  seeds = ['aegis-1'], payoutCount = 20, nodeCount = 5,
  scenarios = FAULT_SCENARIO_NAMES, reconciliationCount = 100,
} = {}) {
  if (!Array.isArray(seeds) || seeds.length === 0)
    throw new Error('seeds must be a non-empty array');
  const results = [];
  for (const seed of seeds) {
    const suite = runFaultSuite({ seed, payoutCount, nodeCount, scenarios });
    results.push(...suite.results);
  }
  const metrics = computeRecoveryMetrics(results);
  if (!metrics.ok) return metrics;
  const reconciliation = runReconciliationBenchmark(
    { seed: `${seeds[0]}/reconciliation`, count: reconciliationCount });
  const report = {
    ...metrics,
    inputs: { seeds: [...seeds], payoutCount, nodeCount,
      scenarios: [...scenarios], reconciliationCount },
    reconciliation,
  };
  report.digest = sha256Hex(canonicalJson({
    inputs: report.inputs, perScenario: report.perScenario,
    aggregate: report.aggregate, reconciliationDigest: reconciliation.digest }));
  return report;
}

// Re-exported for callers that want one scenario measured directly.
export function measureFaultScenario(name, opts = {}) {
  return computeRecoveryMetrics([runFaultScenario(name, opts)]);
}

const fmtMs = d => (d.samples === 0 ? 'n/a (no promotion/recovery observed)'
  : `mean ${d.mean}ms, p50 ${d.p50}ms, p95 ${d.p95}ms, max ${d.max}ms (n=${d.samples}, logical clock)`);
const fmtRate = r => (r === null ? 'n/a (unmeasured)' : `${(r * 100).toFixed(2)}%`);

export function formatRecoveryMetricsMarkdown(report) {
  if (!isObj(report) || !report.ok)
    return `Recovery metrics unavailable: ${(report?.errors || ['unknown error']).join('; ')}`;
  const a = report.aggregate;
  const lines = [
    '## Distributed recovery metrics',
    '',
    `> Scope: ${RECOVERY_METRICS_SCOPE}. Simulated: ${report.simulated}, single host: ${report.singleHost}.`,
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Scenarios (recovered / held) | ${a.scenarios} (${a.recoveredScenarios} / ${a.heldScenarios}) |`,
    `| Failover duration (fault -> promotion) | ${fmtMs(a.failoverDurationMs)} |`,
    `| Recovery time (fault -> restored) | ${fmtMs(a.recoveryTimeMs)} |`,
    `| Duplicate attempts prevented | ${a.duplicatesPrevented}/${a.duplicateAttempts} (${fmtRate(a.duplicatePreventionRate)}) |`,
    `| Duplicate settlements | ${a.duplicateSettlements} (rate ${fmtRate(a.duplicateRate)}) |`,
    `| Lost committed intents | ${a.lostCount}/${a.payoutCount} (rate ${fmtRate(a.lostRate)}) |`,
    `| Consistency violations (trace-audited) | ${a.consistencyViolations} |`,
  ];
  if (report.reconciliation) {
    const r = report.reconciliation;
    lines.push(
      `| Reconciliation accuracy (ground-truth benchmark) | ${r.correct}/${r.count} (${fmtRate(r.reconciliationAccuracy)}) |`,
      `| Dangerous false reissues | ${r.dangerousFalseReissues} |`,
      `| False holds | ${r.falseHolds} |`);
  }
  lines.push('', `Report digest: \`${report.digest}\``, '',
    '| Scenario | Verdict | Failover | Recovery | Dup prevented | Lost | Violations |',
    '|---|---|---|---|---|---|---|');
  for (const m of report.perScenario)
    lines.push(`| ${m.scenario} | ${m.verdict ?? '—'} | `
      + `${m.failoverDurationMs === null ? 'n/a (no promotion)' : `${m.failoverDurationMs}ms`} | `
      + `${m.recoveryTimeMs === null ? 'n/a (held)' : `${m.recoveryTimeMs}ms`} | `
      + `${m.duplicatesPrevented} | ${m.lostCount} | ${m.consistencyViolations} |`);
  return lines.join('\n');
}

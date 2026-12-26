// Top-5 readiness gap closure: demo A-G, critical-path benchmark,
// distributed-reliability + validation aggregators, honest pilot
// zeros. These tests assert labels and invariants, not speed: a
// benchmark number is never asserted, only its shape and zero
// unexpected errors on a quick run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runDemoAG } from '../scripts/demo-a-g.mjs';
import { runBenchmark, percentile }
  from '../scripts/benchmark-critical.mjs';
import { buildDistributedReliability }
  from '../scripts/distributed-reliability.mjs';
import { buildValidationResults, checkHonestyInvariants }
  from '../scripts/independent-validation.mjs';

const readJson = p => JSON.parse(readFileSync(
  new URL(`../${p}`, import.meta.url), 'utf8'));

test('demo A-G: seven outcomes in order, all SIMULATION-labelled',
  async () => {
    const r = await runDemoAG();
    assert.equal(r.ok, true);
    assert.deepEqual(r.rows.map(x => x.id),
      ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    assert.deepEqual(r.rows.map(x => x.outcome),
      ['GO', 'RISKY', 'WILL FAIL', 'BLOCKED', 'UNKNOWN', 'SETTLED',
        'REJECTED + UNVERIFIED']);
    assert.ok(r.rows.every(x => x.label === 'SIMULATION'));
    assert.equal(r.signed, false);
    assert.equal(r.submitted, false);
    assert.equal(r.settled, false); // F is fixture evidence, not a payment
    assert.equal(r.pilot, 0);
    assert.equal(r.testnetReadback, null); // offline by default
  });

test('demo A-G --testnet: network failure is UNVERIFIED, never PASS',
  async () => {
    const r = await runDemoAG({ testnet: true,
      fetchFn: async () => { throw new Error('offline'); } });
    assert.equal(r.testnetReadback.label, 'TESTNET');
    assert.equal(r.testnetReadback.status, 'UNVERIFIED');
  });

test('benchmark percentile is nearest-rank', () => {
  assert.equal(percentile([1, 2, 3, 4], 50), 2);
  assert.equal(percentile([1, 2, 3, 4], 95), 4);
  assert.equal(percentile([1, 2, 3, 4], 99), 4);
});

test('benchmark quick run: shape, environment, zero errors', () => {
  const r = runBenchmark({ quick: true });
  assert.ok(r.environment.node.startsWith('v'));
  assert.ok(r.environment.cpuCount >= 1);
  assert.match(r.limits, /not production capacity/);
  assert.deepEqual(r.results.map(x => x.name),
    ['validate_assurance', 'duplicate_guard_reserve',
      'sentinel_batch_100', 'receipt_seal_verify',
      'reconcile_1000_intents']);
  for (const w of r.results) {
    assert.ok(w.p50Us > 0 && w.p95Us >= w.p50Us && w.p99Us >= w.p95Us,
      `${w.name} percentiles ordered`);
    assert.ok(w.throughputOpsPerSecAtP50 > 0);
    assert.ok(w.peakRssMiB > 0);
    assert.equal(w.errors, 0);
    assert.equal(w.errorRate, 0);
  }
});

test('distributed reliability: proven vs not-proven, fail-closed',
  () => {
    const d = buildDistributedReliability();
    assert.equal(d.pilot, 0);
    assert.equal(d.productionReady, false);
    const twoVm = d.proven[0];
    assert.match(twoVm.runId, /^\d+$/);
    assert.equal(twoVm.duplicate, 0);
    assert.match(twoVm.limits, /anti-affinity NOT guaranteed/);
    assert.ok(d.notProven.some(x => /production multi-host/.test(x)));
    // Truth audit (26 Dec 2026): PostgreSQL form is cross-host;
    // only production HA proof is not-proven.
    assert.ok(!d.notProven.some(x =>
      /multi-host shared burn\/authorization registry/.test(x)));
    assert.match(d.proven.at(-1).limits,
      /PostgreSQL burn registry are shared across hosts/);
    assert.match(d.proven.at(-1).limits, /not proof of production HA/);
    assert.throws(() => buildDistributedReliability({
      companion: { honestStatus: { postgresEvidence: 'nothing' } } }),
      /refusing to carry a stale distributed claim/);
  });

test('pilot metrics are honest zeros', () => {
  const m = readJson('docs/PILOT-METRICS.json');
  assert.equal(m.pilot.externalOperators, 0);
  assert.equal(m.pilot.willingnessToPay.measured, false);
  assert.equal(m.pilot.willingnessToPay.payingCustomers, 0);
  assert.equal(m.productionReady, false);
});

test('honesty invariants reject upgraded claims', () => {
  const companion = readJson('docs/INDEPENDENT-VALIDATION.json');
  const pilotMetrics = readJson('docs/PILOT-METRICS.json');
  assert.deepEqual(
    checkHonestyInvariants({ companion, pilotMetrics }), []);
  const upgraded = structuredClone(companion);
  upgraded.honestStatus.customerPilot = 1;
  assert.ok(checkHonestyInvariants(
    { companion: upgraded, pilotMetrics }).length > 0);
});

test('validation aggregator separates author/CI/external/pilot/production',
  async () => {
    const r = await buildValidationResults();
    assert.equal(r.categories.author.status, 'PROVEN_OPERATOR_RUN');
    assert.equal(r.categories.author.demoAG.ok, true);
    assert.match(r.categories.ci.status, /WORKFLOWS_PRESENT/);
    assert.ok(r.categories.ci.workflowCount >= 10);
    for (const k of ['external', 'pilot', 'production'])
      assert.equal(r.categories[k].status, 'NOT_PROVEN', k);
    assert.equal(r.pilot, 0);
    assert.equal(r.independentReviewer, 0);
    assert.equal(r.productionReady, false);
  });

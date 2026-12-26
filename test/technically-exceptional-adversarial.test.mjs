// Technically-exceptional adversarial harness + demo 60-7:
// deterministic, offline, no network. The scripts execute the real
// production engines; these tests assert the observed refusals, the
// exact 15 named classes, the seeded property loop, the fuzz corpus,
// --json/--write behaviour, and the 7 demo steps with labels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  runAdversarial, runPropertyLoop, runFuzzCorpus, mulberry32,
  writeAdversarialReport, ADVERSARIAL_CLASSES,
} from '../scripts/adversarial-exceptional.mjs';
import { runDemo607 } from '../scripts/demo-60-7.mjs';

const EXPECTED_CLASSES = [
  'duplicate-payment', 'authorization-replay', 'expired-authorization',
  'xdr-tx-substitution', 'destination-substitution',
  'asset-substitution', 'amount-manipulation', 'concurrent-consumption',
  'store-interruption', 'crash-restart-recovery',
  'horizon-evidence-conflict', 'forged-tampered-receipt',
  'key-rotation-revocation', 'missing-idempotency-key',
  'cross-system-inconsistency',
];

test('adversarial harness: exactly 15 named classes, all PASS', async () => {
  const report = await runAdversarial();
  assert.equal(report.ok, true, JSON.stringify(report.classes
    .filter(c => c.result !== 'PASS'), null, 2));
  assert.deepEqual(report.classes.map(c => c.id), EXPECTED_CLASSES);
  assert.equal(ADVERSARIAL_CLASSES.length, 15);
  for (const c of report.classes) {
    assert.equal(c.result, 'PASS', c.id);
    assert.ok(['LOCAL INTEGRATION', 'SIMULATION'].includes(c.label),
      `${c.id} label ${c.label}`);
    assert.ok(c.checks.length >= 2, `${c.id} must execute real checks`);
    assert.ok(c.checks.every(ch => ch.pass), c.id);
  }
  assert.deepEqual(report.summary, { classesPassed: 15,
    classesTotal: 15, propertyPass: true, fuzzPass: true });
  assert.match(report.label, /LOCAL INTEGRATION\/SIMULATION/);
  assert.equal(report.pilot, 0);
  assert.equal(report.independentReviewer, 0);
});

test('property loop: seeded, deterministic, 500 mutations rejected', () => {
  const a = runPropertyLoop({ cases: 500 });
  const b = runPropertyLoop({ cases: 500 });
  assert.equal(a.pass, true);
  assert.equal(a.rejected, 500);
  assert.equal(a.reservationUntouched, true);
  assert.deepEqual(
    { seed: a.seed, cases: a.cases, rejected: a.rejected },
    { seed: b.seed, cases: b.cases, rejected: b.rejected });
  const r1 = mulberry32(42); const r2 = mulberry32(42);
  assert.deepEqual([r1(), r1(), r1()], [r2(), r2(), r2()]);
});

test('fuzz corpus: malformed inputs never crash, never permissive', () => {
  const fuzz = runFuzzCorpus();
  assert.equal(fuzz.pass, true, fuzz.detail);
  assert.equal(fuzz.crashes, 0);
  assert.equal(fuzz.permissive, 0);
  assert.ok(fuzz.attempts >= 100);
});

test('adversarial --write writes the JSON report to the given path',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'praesidium-adv-test-'));
    try {
      const path = join(dir, 'ADVERSARIAL-TEST-REPORT.json');
      const report = await runAdversarial({ propertyCases: 50 });
      assert.equal(writeAdversarialReport(report, path), path);
      const written = JSON.parse(readFileSync(path, 'utf8'));
      assert.equal(written.kind,
        'stellar-praesidium/adversarial-exceptional/v1');
      assert.equal(written.classes.length, 15);
      assert.equal(written.ok, true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

test('adversarial CLI --json exits 0 and parses', () => {
  const out = execFileSync(process.execPath,
    ['scripts/adversarial-exceptional.mjs', '--json'],
    { encoding: 'utf8', timeout: 60000 });
  const report = JSON.parse(out);
  assert.equal(report.ok, true);
  assert.equal(report.summary.classesPassed, 15);
});

test('demo 60-7: 7 labelled steps with outcome + reason, under 60s',
  async () => {
    const r = await runDemo607();
    assert.equal(r.ok, true);
    assert.equal(r.steps.length, 7);
    assert.deepEqual(r.steps.map(s => s.step), [1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(r.steps.map(s => s.name), [
      'valid passes', 'duplicate blocked', 'UNKNOWN outcome held',
      'blind retry refused', 'ledger evidence check',
      'valid receipt verified', 'tampered receipt rejected']);
    for (const s of r.steps) {
      assert.equal(s.label, 'SIMULATION');
      assert.ok(s.outcome.length > 0 && s.reason.length > 0, s.name);
    }
    assert.match(r.steps[0].outcome, /GO/);
    assert.equal(r.steps[1].outcome, 'BLOCKED');
    assert.equal(r.steps[2].outcome, 'UNKNOWN');
    assert.equal(r.steps[3].outcome, 'REFUSED');
    assert.equal(r.steps[3].blindRetry, false);
    assert.equal(r.steps[4].settled, true);
    assert.equal(r.steps[4].mismatchedEvidenceRejected, true,
      'wrong-amount ledger evidence must not settle the reservation');
    assert.deepEqual(r.flow.map(f => f.phase),
      ['PROBLEM', 'PROTECTION', 'RECOVERY', 'SETTLEMENT_PROOF']);
    assert.deepEqual(r.steps.map(s => s.phase),
      ['PROTECTION', 'PROTECTION', 'RECOVERY', 'RECOVERY',
       'SETTLEMENT_PROOF', 'SETTLEMENT_PROOF', 'SETTLEMENT_PROOF']);
    assert.match(r.verdict, /SIMULATION/);
    assert.match(r.verdict, /not settlement of this demo payment/);
    assert.equal(r.steps[5].receiptVerified, true);
    assert.equal(r.steps[6].outcome, 'REJECTED');
    assert.equal(r.testnetReadback, null);
    assert.equal(r.signed, false);
    assert.equal(r.submitted, false);
    assert.ok(r.elapsedMs < 60000, `elapsed ${r.elapsedMs}ms`);
  });

test('demo 60-7 --testnet failure is UNVERIFIED, never PASS', async () => {
  const r = await runDemo607({ testnet: true,
    fetchFn: async () => { throw new Error('offline fixture'); } });
  assert.equal(r.ok, true);
  assert.equal(r.testnetReadback.label, 'TESTNET');
  assert.equal(r.testnetReadback.status, 'UNVERIFIED');
  assert.match(r.testnetReadback.detail, /no data substituted/);
});

test('demo 60-7 CLI --json exits 0 and parses', () => {
  const out = execFileSync(process.execPath,
    ['scripts/demo-60-7.mjs', '--json'],
    { encoding: 'utf8', timeout: 60000 });
  const r = JSON.parse(out);
  assert.equal(r.ok, true);
  assert.equal(r.steps.length, 7);
});

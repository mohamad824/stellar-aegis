// Live dual-Horizon + judge E2E evidence guards (25 Dec 2026).
// Offline: these tests pin the recorded evidence shape/labels and
// the live source configuration; the live runs themselves are
// scripts/dual-horizon-live.mjs and scripts/judge-testnet-e2e.mjs
// (operator-run, network), refetchable via verify-judge-e2e.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LIVE_HORIZON_SOURCES, validateDualSources } from '../src/dual-horizon.mjs';

const readJson = p => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const HASH_RE = /^[0-9a-f]{64}$/;

test('live Horizon sources: distinct origins and operators per network', () => {
  for (const [network, sources] of Object.entries(LIVE_HORIZON_SOURCES)) {
    assert.ok(sources.length >= 2, network);
    const origins = sources.map(s => new URL(s.baseUrl).origin);
    assert.equal(new Set(origins).size, origins.length, `${network} origins distinct`);
    const operators = sources.map(s => s.operator);
    assert.equal(new Set(operators).size, operators.length, `${network} operators distinct`);
    assert.ok(sources.every(s => s.baseUrl.startsWith('https://')), network);
    assert.equal(validateDualSources(sources, network).ok, true, network);
  }
});

test('dual-Horizon live evidence: agree + fail-closed cases recorded', () => {
  const e = readJson('docs/dual-horizon-live-evidence.json');
  assert.equal(e.validation, 'operator-run');
  assert.equal(e.pilot, 0);
  assert.equal(e.independentReviewer, 0);
  assert.equal(e.verdict, 'PASS');
  const byId = Object.fromEntries(e.cases.map(c => [c.id, c]));
  for (const id of ['R', 'A', 'B', 'C', 'D', 'E', 'F']) {
    assert.ok(byId[id], `case ${id} present`);
    assert.equal(byId[id].pass, true, `case ${id} pass`);
  }
  assert.equal(byId.A.result.label, 'DUAL_SOURCE_AGREE');
  assert.equal(byId.B.result.label, 'DUAL_SOURCE_AGREE');
  assert.match(byId.A.hash, HASH_RE);
  assert.match(byId.B.hash, HASH_RE);
  // Fault injections fail closed: UNKNOWN, nothing settled.
  assert.equal(byId.C.result.state, 'UNKNOWN');
  assert.equal(byId.C.result.settled, false);
  assert.equal(byId.C.result.reservationStatus, 'reserved');
  assert.match(byId.C.faultInjection, /deliberately/);
  assert.equal(byId.D.result.state, 'UNKNOWN');
  assert.equal(byId.D.result.settled, false);
  assert.equal(byId.E.result.outcome, 'not_found');
  assert.equal(byId.F.result.settled, true);
});

test('judge testnet E2E evidence: four stages, hashes, pilot 0', () => {
  const e = readJson('docs/judge-testnet-e2e-evidence.json');
  assert.equal(e.validation, 'operator-run');
  assert.equal(e.pilot, 0);
  assert.equal(e.independentReviewer, 0);
  assert.equal(e.verdict, 'PASS');
  assert.equal(e.judgeVerifyOneLine, 'node scripts/verify-judge-e2e.mjs');
  assert.deepEqual(e.stages.map(s => s.stage), [1, 2, 3, 4]);
  const [s1, s2, s3, s4] = e.stages;
  assert.match(s1.tx.hash, HASH_RE);
  assert.equal(s1.tx.successful, true);
  assert.equal(s1.dualSettlement.settled, true);
  assert.equal(s1.dualSettlement.label, 'DUAL_SOURCE_AGREE');
  assert.equal(s2.duplicateReserveAttempt.reserved, false);
  assert.equal(s2.ledgerMemoCount.successfulTransactionsWithMemo, 1);
  assert.equal(s3.unknownClassification.state, 'UNKNOWN');
  assert.equal(s3.unknownClassification.safeToRetry, false);
  assert.equal(s3.reissueAttempted, false);
  assert.match(s3.tx.hash, HASH_RE);
  assert.equal(s3.dualSettlement.settled, true);
  assert.equal(s4.failedTx.successful, false);
  assert.match(s4.correctedTx.hash, HASH_RE);
  assert.equal(s4.correctedTx.successful, true);
  assert.equal(s4.dualSettlement.settled, true);
  assert.equal(s4.ledgerMemoCount.successfulTransactionsWithMemo, 1);
  assert.equal(s4.ledgerMemoCount.failedTransactionsWithMemo, 1);
  // No secret-shaped strings anywhere in the evidence.
  assert.doesNotMatch(JSON.stringify(e), /S[A-Z2-7]{55}/);
});

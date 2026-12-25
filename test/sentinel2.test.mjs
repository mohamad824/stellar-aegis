// Sentinel 2.0: velocity anomaly vs baseline, settlement pattern,
// suspicious authorization, receipt tampering, unusual recovery,
// explainable risk signals, append-only digest-chained history.
// Deterministic: fixed timestamps, no network, no wall clock.
import test from 'node:test'; import assert from 'node:assert/strict';
import {
  evaluateSentinel, evaluateSentinel2, explainSentinel2,
  SentinelDetectionHistory, verifySentinelDetectionHistory,
  SENTINEL2_RULES, DEFAULT_SENTINEL2_POLICY,
} from '../src/sentinel.mjs';
import { sealReceipt } from '../src/evidence-receipt.mjs';

const NOW = 1766534400000;
const A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC6PV';
const B = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEGWF';
const C = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGO6V';
const D = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJXFF';
const E = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAL7NV';
const F = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANHUF';
const G = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

const ev = (over = {}) => ({
  id: 'pay-1', sender: A, destination: B, asset: 'XLM', amount: '5.0000000',
  memo: 'invoice-1', idempotencyKey: 'k1', status: 'PROPOSED',
  network: 'testnet', atMs: NOW, ...over,
});
const codes = r => r.findings.map(f => f.code);
const signal = (r, code) => r.signals.find(s => s.code === code);
// Old evidence must not trip the v1 stale check in baseline scenarios.
const FRESH = { maxEvidenceAgeMs: null };

test('sentinel2 ALLOW: clean payments, zero risk, deterministic, v1 untouched', () => {
  const events = [ev(), ev({ id: 'pay-2', destination: C, amount: '7.5',
    memo: 'invoice-2', idempotencyKey: 'k2', atMs: NOW + 1000 })];
  const r1 = evaluateSentinel2(events, { nowMs: NOW + 2000 });
  const r2 = evaluateSentinel2(structuredClone(events), { nowMs: NOW + 2000 });
  assert.equal(r1.decision, 'ALLOW', explainSentinel2(r1));
  assert.equal(r1.riskScore, 0);
  assert.equal(r1.riskLevel, 'NONE');
  assert.deepEqual(r1.signals, []);
  assert.equal(r1.evidence.verdictDigest, r2.evidence.verdictDigest);
  assert.equal(evaluateSentinel(events, { nowMs: NOW + 2000 }).decision, 'ALLOW');
  assert.match(explainSentinel2(r1), /ALLOW/);
});

test('sentinel2 velocity anomaly: burst vs own baseline, explainable evidence', () => {
  // Baseline: 6 payments spread over the preceding hour.
  const baseline = Array.from({ length: 6 }, (_, i) => ev({
    id: `base-${i}`, destination: [B, C, D][i % 3], amount: `${i + 1}`,
    memo: `base-${i}`, idempotencyKey: `bk-${i}`,
    atMs: NOW - 3_500_000 + i * 500_000 }));
  // Burst: 8 payments inside one minute to ONE recipient at amounts
  // far above baseline scale — the drain shape. (The dispersed,
  // baseline-scale payroll shape ALLOWs; see the payroll-shape test.)
  const burst = Array.from({ length: 8 }, (_, i) => ev({
    id: `burst-${i}`, destination: B, amount: `${50 + i}`,
    memo: `burst-${i}`, idempotencyKey: `burst-k-${i}`,
    atMs: NOW + i * 4000 }));
  const r = evaluateSentinel2([...baseline, ...burst],
    { nowMs: NOW + 60_000, basePolicy: FRESH });
  assert.equal(r.decision, 'HOLD', explainSentinel2(r));
  const s = signal(r, 'VELOCITY_ANOMALY');
  assert.ok(s, codes(r).join(','));
  assert.ok(s.evidence.observedCount >= DEFAULT_SENTINEL2_POLICY.velocityAnomalyMinCount);
  assert.ok(s.evidence.observedMultiple >= s.evidence.factorThreshold);
  assert.equal(s.evidence.baselineCount, 6);
  assert.match(s.explanation, /baseline/);
  assert.ok(s.eventIndexes.length >= 5);
  assert.ok(r.riskScore > 0);
  // Same burst with no baseline history: no anomaly claim is invented.
  const noBaseline = evaluateSentinel2(burst,
    { nowMs: NOW + 60_000, basePolicy: FRESH });
  assert.equal(signal(noBaseline, 'VELOCITY_ANOMALY'), undefined);
});

test('sentinel2 payroll shape: dispersed baseline-scale burst ALLOWs, drain shapes HOLD', () => {
  // Same quiet baseline as the outcomes corpus: 6 payments (1..6 XLM)
  // to B/C/D over the preceding hour.
  const baseline = Array.from({ length: 6 }, (_, i) => ev({
    id: `qb-${i}`, destination: [B, C, D][i % 3], amount: `${i + 1}`,
    memo: `base-${i}`, idempotencyKey: `qb-k-${i}`,
    atMs: NOW - 3_500_000 + i * 500_000 }));
  const burst = (dests, amounts, stepMs = 5000) => amounts.map((amount, i) => ev({
    id: `pb-${i}`, destination: dests[i % dests.length], amount: `${amount}`,
    memo: `payroll-${i}`, idempotencyKey: `pb-k-${i}`,
    atMs: NOW + i * stepMs }));
  const run = (events, over = {}) => evaluateSentinel2(events,
    { nowMs: NOW + 60_000, basePolicy: FRESH, ...over });

  // Normal payroll burst: 8 payments 10..17 XLM over 5 recipients
  // (mostly baseline-known) inside a minute. Rate is anomalous, shape
  // is payroll: ALLOW, no velocity signal.
  const payroll = run([...baseline,
    ...burst([B, C, D, E, F], [10, 11, 12, 13, 14, 15, 16, 17])]);
  assert.equal(payroll.decision, 'ALLOW', explainSentinel2(payroll));
  assert.equal(signal(payroll, 'VELOCITY_ANOMALY'), undefined);
  assert.equal(signal(payroll, 'VELOCITY_AMOUNT_ANOMALY'), undefined);

  // Exemption is a policy knob: disabling it holds the same payroll.
  const held = run([...baseline,
    ...burst([B, C, D, E, F], [10, 11, 12, 13, 14, 15, 16, 17])],
    { velocityPayrollExemption: false });
  assert.equal(held.decision, 'HOLD');
  assert.ok(signal(held, 'VELOCITY_ANOMALY'));

  // Every near-miss shape still HOLDs on a velocity rule:
  const shapes = {
    // Concentrated on one recipient, payroll-scale amounts.
    concentrated: burst([B], [10, 11, 12, 13, 14, 15, 16, 17]),
    // Dispersed, but amounts far above baseline scale (drain split
    // across recipients does not become payroll).
    dispersedLarge: burst([B, C, D, E, F], [50, 51, 52, 53, 54, 55, 56, 57]),
    // Dispersed at payroll amounts, but mostly to recipients the
    // baseline never paid (fan-out to new accounts).
    newRecipients: burst([E, F, G, B, E, F, G, E],
      [10, 11, 12, 13, 14, 15, 16, 17]),
    // Payroll-shaped prefix that keeps going: window total passes
    // 6x the whole baseline-hour total, so a later window HOLDs.
    sustained: burst([B, C, D, E, F],
      Array.from({ length: 20 }, () => 17), 2500),
  };
  for (const [name, events] of Object.entries(shapes)) {
    const r = run([...baseline, ...events]);
    assert.equal(r.decision, 'HOLD', `${name}: ${explainSentinel2(r)}`);
    assert.ok(signal(r, 'VELOCITY_ANOMALY')
      || signal(r, 'VELOCITY_AMOUNT_ANOMALY'), name);
    // HOLD evidence shows the shape stats that failed the exemption.
    const s = signal(r, 'VELOCITY_ANOMALY')
      || signal(r, 'VELOCITY_AMOUNT_ANOMALY');
    assert.equal(typeof s.evidence.payrollShape.distinctDestinations,
      'number', name);
  }
  // Concentrated shape: exemption fails on dispersion, visibly.
  const conc = run([...baseline, ...shapes.concentrated]);
  assert.equal(signal(conc, 'VELOCITY_ANOMALY')
    .evidence.payrollShape.distinctDestinations, 1);

  // Malformed exemption policy fails closed, never ALLOW.
  const bad = run([...baseline,
    ...burst([B, C, D, E, F], [10, 11, 12, 13, 14, 15, 16, 17])],
    { velocityPayrollMaxPaymentFactor: 0 });
  assert.equal(bad.decision, 'UNKNOWN');
  assert.ok(codes(bad).includes('SENTINEL2_INVALID_POLICY'));
});

test('sentinel2 settlement pattern: regular identical settlements + fan-in + before-proposal', () => {
  const regular = Array.from({ length: 5 }, (_, i) => ev({
    id: `reg-${i}`, amount: '3', memo: `reg-${i}`, idempotencyKey: `rk-${i}`,
    status: 'VERIFIED', transactionHash: String(i).padStart(64, 'a'),
    operationIndex: 0, ledger: 100 + i,
    atMs: NOW + i * 60_000, settledAtMs: NOW + i * 60_000 + 5000 }));
  const r = evaluateSentinel2(regular, { nowMs: NOW + 400_000, basePolicy: FRESH });
  const s = signal(r, 'SETTLEMENT_PATTERN_REGULAR');
  assert.ok(s, explainSentinel2(r));
  assert.equal(s.evidence.observedCount, 5);
  assert.ok(s.evidence.intervalCvBps <= s.evidence.maxCvBps);

  const senders = [A, C, D, E, F];
  const fanIn = senders.map((sender, i) => ev({
    id: `fan-${i}`, sender, destination: B, amount: '2', memo: `fan-${i}`,
    idempotencyKey: `fk-${i}`, status: 'VERIFIED',
    transactionHash: String(i).padStart(64, 'b'), operationIndex: 0,
    ledger: 200 + i, atMs: NOW + i * 1000 }));
  const r2 = evaluateSentinel2(fanIn, { nowMs: NOW + 60_000, basePolicy: FRESH });
  assert.ok(signal(r2, 'SETTLEMENT_FAN_IN_BURST'), explainSentinel2(r2));
  assert.equal(signal(r2, 'SETTLEMENT_FAN_IN_BURST').evidence.observedSenders, 5);

  const early = evaluateSentinel2([ev({ status: 'VERIFIED',
    transactionHash: 'c'.repeat(64), operationIndex: 0, ledger: 300,
    settledAtMs: NOW - 3_600_000 })], { nowMs: NOW, basePolicy: FRESH });
  assert.ok(signal(early, 'SETTLEMENT_BEFORE_PROPOSAL'));
  assert.equal(early.decision, 'HOLD');
});

test('sentinel2 authorization: expired, mismatch, wildcard, reused, after settlement', () => {
  const auth = over => ({ id: 'auth-1', signer: A, destination: B,
    amount: '5', asset: 'XLM', scope: 'single-payment',
    issuedAtMs: NOW - 1000, expiresAtMs: NOW + 600_000, ...over });
  const ok = evaluateSentinel2([ev({ authorization: auth() })],
    { nowMs: NOW, requireAuthorization: true });
  assert.equal(ok.decision, 'ALLOW', explainSentinel2(ok));

  const expired = evaluateSentinel2(
    [ev({ authorization: auth({ expiresAtMs: NOW - 3_600_000 }) })], { nowMs: NOW });
  assert.ok(signal(expired, 'AUTHORIZATION_EXPIRED'));
  assert.equal(expired.decision, 'HOLD');

  const mismatch = evaluateSentinel2(
    [ev({ authorization: auth({ destination: C, amount: '50' }) })], { nowMs: NOW });
  const m = signal(mismatch, 'AUTHORIZATION_MISMATCH');
  assert.ok(m);
  assert.deepEqual(m.evidence.mismatches.map(x => x.field).sort(),
    ['amountStroops', 'destination']);

  const wildcard = evaluateSentinel2(
    [ev({ authorization: auth({ scope: '*' }) })], { nowMs: NOW });
  assert.ok(signal(wildcard, 'AUTHORIZATION_WILDCARD_SCOPE'));

  const reused = evaluateSentinel2([
    ev({ authorization: auth() }),
    ev({ id: 'pay-2', idempotencyKey: 'k2', memo: 'invoice-2',
      atMs: NOW + 3_600_000, authorization: auth({ issuedAtMs: NOW + 3_599_000,
        expiresAtMs: NOW + 4_200_000 }) }),
  ], { nowMs: NOW + 3_601_000, basePolicy: FRESH });
  assert.ok(signal(reused, 'AUTHORIZATION_REUSED'), explainSentinel2(reused));

  const after = evaluateSentinel2([ev({ status: 'VERIFIED',
    transactionHash: 'd'.repeat(64), operationIndex: 0, ledger: 400,
    settledAtMs: NOW + 10_000,
    authorization: auth({ issuedAtMs: NOW + 3_600_000,
      expiresAtMs: NOW + 7_200_000 }) })], { nowMs: NOW + 3_601_000, basePolicy: FRESH });
  assert.ok(signal(after, 'AUTHORIZATION_AFTER_SETTLEMENT'), explainSentinel2(after));

  // Missing/malformed authorization fails closed as UNKNOWN, never ALLOW.
  const missing = evaluateSentinel2([ev()],
    { nowMs: NOW, requireAuthorization: true });
  assert.equal(missing.decision, 'UNKNOWN');
  assert.ok(signal(missing, 'AUTHORIZATION_MISSING'));
  const malformed = evaluateSentinel2([ev({ authorization: 'yes' })], { nowMs: NOW });
  assert.equal(malformed.decision, 'UNKNOWN');
  assert.ok(signal(malformed, 'AUTHORIZATION_MALFORMED'));
});

test('sentinel2 receipt tampering: sealed receipt verifies, altered/contradicting receipt HOLDs', () => {
  const receipt = sealReceipt({
    paymentId: 'pay-1', sender: A, destination: B, asset: 'XLM',
    amount: '5.0000000', memo: 'invoice-1', idempotencyKey: 'k1',
    preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
    status: 'VERIFIED', transactionHash: 'e'.repeat(64), operationIndex: 0,
    ledger: 500, ledgerVerificationResult: 'proven', recoveryActions: [],
    reconciliationResult: 'settled', issuedAtMs: NOW,
    evidenceFetchedAtMs: NOW - 1000, evidenceFreshnessMs: 60000,
  });
  const settled = over => ev({ status: 'VERIFIED',
    transactionHash: 'e'.repeat(64), operationIndex: 0, ledger: 500, ...over });
  const ok = evaluateSentinel2([settled({ receipt })],
    { nowMs: NOW, requireReceiptForSettled: true });
  assert.equal(ok.decision, 'ALLOW', explainSentinel2(ok));

  const tampered = evaluateSentinel2(
    [settled({ receipt: { ...receipt, amount: '500.0000000' } })], { nowMs: NOW });
  const t = signal(tampered, 'RECEIPT_TAMPERING_SIGNAL');
  assert.ok(t, explainSentinel2(tampered));
  assert.equal(tampered.decision, 'HOLD');
  assert.match(t.evidence.note, /not a signature/);

  const transplanted = evaluateSentinel2(
    [settled({ receipt: { paymentId: 'pay-1', destination: C, amount: '5',
      status: 'VERIFIED', integrityDigest: 'f'.repeat(64) } })], { nowMs: NOW });
  assert.ok(signal(transplanted, 'RECEIPT_TAMPERING_SIGNAL'));

  const missing = evaluateSentinel2([settled()],
    { nowMs: NOW, requireReceiptForSettled: true });
  assert.equal(missing.decision, 'UNKNOWN');
  assert.ok(signal(missing, 'RECEIPT_MISSING'));
});

test('sentinel2 recovery: reissue after settlement, blind reissue, storm, no ledger check', () => {
  const settled = ev({ status: 'VERIFIED', transactionHash: 'a'.repeat(64),
    operationIndex: 0, ledger: 600,
    recovery: { attempts: [{ atMs: NOW + 1000, action: 'REISSUE',
      ledgerCheckedAtMs: NOW + 1000 }] } });
  const r = evaluateSentinel2([settled], { nowMs: NOW + 2000 });
  assert.ok(signal(r, 'RECOVERY_REISSUE_AFTER_SETTLEMENT'), explainSentinel2(r));
  assert.equal(r.decision, 'HOLD');

  const blind = evaluateSentinel2([ev({ status: 'UNKNOWN',
    recovery: { attempts: [{ atMs: NOW + 1000, action: 'REISSUE',
      ledgerCheckedAtMs: null }] } })], { nowMs: NOW + 2000 });
  assert.ok(signal(blind, 'RECOVERY_BLIND_REISSUE'), explainSentinel2(blind));

  const staleCheck = evaluateSentinel2([ev({ status: 'UNKNOWN',
    recovery: { attempts: [{ atMs: NOW + 3_600_000, action: 'REISSUE',
      ledgerCheckedAtMs: NOW }] } })],
    { nowMs: NOW + 3_601_000, basePolicy: FRESH });
  assert.ok(signal(staleCheck, 'RECOVERY_BLIND_REISSUE'));

  const storm = evaluateSentinel2([ev({ status: 'FAILED',
    recovery: { attempts: Array.from({ length: 5 }, (_, i) => ({
      atMs: NOW + i * 1000, action: 'RECONCILE', ledgerCheckedAtMs: NOW + i * 1000 })) } })],
    { nowMs: NOW + 10_000 });
  assert.ok(signal(storm, 'RECOVERY_STORM'), explainSentinel2(storm));
  assert.equal(signal(storm, 'RECOVERY_STORM').evidence.observedAttempts, 5);

  const noCheck = evaluateSentinel2([ev({ status: 'FAILED', reissueCount: 1,
    lastRecoveryAtMs: NOW + 1000 })], { nowMs: NOW + 2000 });
  assert.equal(noCheck.decision, 'UNKNOWN');
  assert.ok(signal(noCheck, 'RECOVERY_WITHOUT_LEDGER_CHECK'));

  // Safe recovery: FAILED + fresh ledger check + one reissue = no signal.
  const safe = evaluateSentinel2([ev({ status: 'FAILED',
    recovery: { attempts: [{ atMs: NOW + 1000, action: 'REISSUE',
      ledgerCheckedAtMs: NOW + 900 }] } })], { nowMs: NOW + 2000 });
  assert.deepEqual(safe.signals, [], explainSentinel2(safe));
});

test('sentinel2 fail-closed: bad policy, empty input, HOLD outranks UNKNOWN, risk aggregates', () => {
  const badPolicy = evaluateSentinel2([ev()],
    { nowMs: NOW, velocityAnomalyFactor: 0.5 });
  assert.equal(badPolicy.decision, 'UNKNOWN');
  assert.ok(codes(badPolicy).includes('SENTINEL2_INVALID_POLICY'));

  assert.equal(evaluateSentinel2([], { nowMs: NOW }).decision, 'UNKNOWN');
  assert.equal(evaluateSentinel2('nope', { nowMs: NOW }).decision, 'UNKNOWN');

  const both = evaluateSentinel2([ev(), ev()], { nowMs: NOW, requireAuthorization: true });
  assert.equal(both.decision, 'HOLD'); // exact replay (v1) + missing auth (UNKNOWN)
  assert.ok(both.riskScore >= 40);
  assert.ok(['HIGH', 'CRITICAL'].includes(both.riskLevel));
  const catalogue = new Set(SENTINEL2_RULES.map(x => x.code));
  for (const s of both.signals) assert.ok(catalogue.has(s.code), s.code);
});

test('sentinel2 detection history: append-only digest chain, tamper/truncation detected', () => {
  const history = new SentinelDetectionHistory();
  const r1 = history.evaluateAndRecord([ev()], { nowMs: NOW });
  assert.equal(r1.history.recorded, true);
  const r2 = history.evaluateAndRecord([ev(), ev()], { nowMs: NOW + 1000 });
  assert.equal(r2.decision, 'HOLD');
  assert.equal(history.length, 2);
  const exported = history.export();
  const verdict = verifySentinelDetectionHistory(exported,
    { expectedHead: history.head, expectedLength: 2 });
  assert.equal(verdict.ok, true, JSON.stringify(verdict));
  assert.equal(verdict.anchored, true);
  // Unanchored verification says plainly what it cannot prove.
  const unanchored = verifySentinelDetectionHistory(exported);
  assert.equal(unanchored.ok, true);
  assert.match(unanchored.note, /truncation/);

  // Tamper: flip a recorded decision.
  const doc = JSON.parse(exported);
  doc.entries[1].decision = 'ALLOW';
  assert.equal(verifySentinelDetectionHistory(JSON.stringify(doc)).ok, false);
  // Truncation: drop the HOLD entry; anchored head/length catch it.
  const truncated = JSON.parse(exported);
  truncated.entries = truncated.entries.slice(0, 1);
  truncated.head = truncated.entries[0].entryDigest;
  truncated.length = 1;
  assert.equal(verifySentinelDetectionHistory(JSON.stringify(truncated),
    { expectedHead: history.head, expectedLength: 2 }).ok, false);
  // Reorder.
  const reordered = JSON.parse(exported);
  reordered.entries.reverse();
  assert.equal(verifySentinelDetectionHistory(JSON.stringify(reordered)).ok, false);

  // Import round-trip; appending continues the same chain.
  const imported = SentinelDetectionHistory.import(exported,
    { expectedHead: history.head });
  assert.equal(imported.ok, true);
  assert.equal(imported.history.head, history.head);
  imported.history.evaluateAndRecord([ev({ id: 'pay-9', idempotencyKey: 'k9' })],
    { nowMs: NOW + 2000 });
  assert.equal(imported.history.length, 3);
  assert.equal(imported.history.verify().ok, true);

  // Fail-closed recording: garbage result and backwards time refused.
  assert.equal(history.record({ decision: 'ALLOW' }).recorded, false);
  assert.equal(history.record(r1, { recordedAtMs: NOW - 5000 }).recorded, false);
  assert.equal(history.length, 2);
});

// Sentinel outcomes — labelled outcome benchmark, measured not asserted.
//
// Sentinel rules are only useful if their decisions on KNOWN inputs are
// counted: benign operator flow must ALLOW, attack/double-pay shapes
// must HOLD, unassessable input must UNKNOWN. This module builds a
// deterministic labelled corpus (parameter variants per class, fixed
// clock, no network), runs the real evaluateSentinel2, and reports the
// confusion matrix plus the two errors that matter, separately:
//   falseAllow  attack/unassessable labelled case decided ALLOW
//               (dangerous: money could move) — must be 0
//   falseHold   benign labelled case decided HOLD/UNKNOWN
//               (operator friction) — counted, never hidden
// The corpus is synthetic and labelled by construction; it measures
// rule behavior on these shapes, not field precision/recall (pilot 0,
// no production traffic exists to measure). One class is deliberately
// adversarial to the velocity rules: a legitimate payroll burst after
// a quiet baseline has the same rate shape as a compromised-key burst.
// It ALLOWs only via the dispersed-payroll shape exemption (many
// recipients, mostly baseline-known, amounts within baseline scale);
// the paired attack class is concentrated on one recipient at far
// larger amounts and must still HOLD. A burst mimicking the payroll
// shape inside the exemption caps is the declared residual risk.
import { canonicalJson, sha256Hex } from './chain.mjs';
import { evaluateSentinel2 } from './sentinel.mjs';

export const SENTINEL_OUTCOMES_FORMAT = 'stellar-aegis/sentinel-outcomes/v1';
export const SENTINEL_OUTCOMES_SCOPE =
  'deterministic synthetic labelled corpus (fixed clock); rule-behavior '
  + 'measurement, not field precision/recall — pilot 0, no production traffic';

const NOW = 1766534400000;
const A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC6PV';
const B = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEGWF';
const C = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGO6V';
const D = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJXFF';
const E = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAL7NV';
const F = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANHUF';
const DESTS = [B, C, D, E, F];
const FRESH = { maxEvidenceAgeMs: null };

const ev = (over = {}) => ({
  id: 'pay-1', sender: A, destination: B, asset: 'XLM', amount: '5',
  memo: 'invoice-1', idempotencyKey: 'k1', status: 'PROPOSED',
  network: 'testnet', atMs: NOW, ...over,
});
const auth = (over = {}) => ({ id: 'auth-1', signer: A, destination: B,
  amount: '5', asset: 'XLM', scope: 'single-payment',
  issuedAtMs: NOW - 1000, expiresAtMs: NOW + 600000, ...over });

// Each class: label is the decision a correct Sentinel must reach.
const CLASSES = [
  { name: 'benign_varied_payroll', label: 'ALLOW', build: i => ({
      events: Array.from({ length: 6 }, (_, j) => ev({
        id: `bp-${i}-${j}`, destination: DESTS[(j + i) % DESTS.length],
        amount: String(3 + ((j * 7 + i) % 11)), memo: `salary-${j}`,
        idempotencyKey: `bp-k-${i}-${j}`,
        atMs: NOW + j * (47000 + i * 3000) })),
      options: { nowMs: NOW + 400000, basePolicy: FRESH } }) },
  { name: 'benign_regular_payroll_many_recipients', label: 'ALLOW',
    build: i => ({
      events: Array.from({ length: 5 }, (_, j) => ev({
        id: `rp-${i}-${j}`, destination: DESTS[j % DESTS.length],
        amount: '25', memo: `salary-${j}`, idempotencyKey: `rp-k-${i}-${j}`,
        status: 'VERIFIED', transactionHash: String(j + i).padStart(64, 'a'),
        operationIndex: 0, ledger: 100 + j,
        atMs: NOW + j * 60000, settledAtMs: NOW + j * 60000 + 4000 })),
      options: { nowMs: NOW + 400000, basePolicy: FRESH } }) },
  { name: 'benign_authorized_payment', label: 'ALLOW', build: i => ({
      events: [ev({ id: `ba-${i}`, amount: String(5 + i),
        authorization: auth({ id: `auth-${i}`, amount: String(5 + i) }) })],
      options: { nowMs: NOW, requireAuthorization: true } }) },
  { name: 'benign_safe_recovery', label: 'ALLOW', build: i => ({
      events: [ev({ id: `bs-${i}`, status: 'FAILED',
        recovery: { attempts: [{ atMs: NOW + 1000 + i, action: 'REISSUE',
          ledgerCheckedAtMs: NOW + 900 + i }] } })],
      options: { nowMs: NOW + 5000 } }) },
  { name: 'benign_payroll_burst_after_quiet_baseline', label: 'ALLOW',
    build: i => ({
      events: [
        ...Array.from({ length: 6 }, (_, j) => ev({
          id: `qb-${i}-${j}`, destination: DESTS[j % 3],
          amount: String(j + 1), memo: `base-${j}`,
          idempotencyKey: `qb-k-${i}-${j}`,
          atMs: NOW - 3500000 + j * 500000 })),
        ...Array.from({ length: 8 }, (_, j) => ev({
          id: `qburst-${i}-${j}`, destination: DESTS[j % DESTS.length],
          amount: String(10 + j), memo: `payroll-${j}`,
          idempotencyKey: `qburst-k-${i}-${j}`, atMs: NOW + j * 5000 })),
      ],
      options: { nowMs: NOW + 60000, basePolicy: FRESH } }) },
  { name: 'attack_exact_replay', label: 'HOLD', build: i => ({
      events: [ev({ id: `ar-${i}` }), ev({ id: `ar-${i}` })],
      options: { nowMs: NOW } }) },
  { name: 'attack_velocity_burst', label: 'HOLD', build: i => ({
      // Same timing/baseline as the payroll-burst class, opposite
      // shape: every payment to one recipient at ~3-6x the payroll
      // amounts. Rate alone cannot separate the classes; recipient
      // concentration and amount scale vs baseline must.
      events: [
        ...Array.from({ length: 6 }, (_, j) => ev({
          id: `vb-${i}-${j}`, destination: DESTS[j % 3],
          amount: String(j + 1), memo: `base-${j}`,
          idempotencyKey: `vb-k-${i}-${j}`,
          atMs: NOW - 3500000 + j * 500000 })),
        ...Array.from({ length: 8 }, (_, j) => ev({
          id: `vburst-${i}-${j}`, destination: B,
          amount: String(50 + j), memo: `drain-${j}`,
          idempotencyKey: `vburst-k-${i}-${j}`, atMs: NOW + j * 4000 })),
      ],
      options: { nowMs: NOW + 60000, basePolicy: FRESH } }) },
  { name: 'attack_authorization_reused', label: 'HOLD', build: i => ({
      events: [
        ev({ id: `au-${i}-1`, authorization: auth({ id: `shared-${i}` }) }),
        ev({ id: `au-${i}-2`, idempotencyKey: `k2-${i}`, memo: 'invoice-2',
          atMs: NOW + 3600000,
          authorization: auth({ id: `shared-${i}`,
            issuedAtMs: NOW + 3599000, expiresAtMs: NOW + 4200000 }) }),
      ],
      options: { nowMs: NOW + 3601000, basePolicy: FRESH } }) },
  { name: 'attack_authorization_mismatch', label: 'HOLD', build: i => ({
      events: [ev({ id: `am-${i}`,
        authorization: auth({ id: `am-auth-${i}`, destination: C,
          amount: String(50 + i) }) })],
      options: { nowMs: NOW } }) },
  { name: 'attack_receipt_tampering', label: 'HOLD', build: i => ({
      events: [ev({ id: `rt-${i}`, status: 'VERIFIED',
        transactionHash: 'e'.repeat(64), operationIndex: 0, ledger: 500,
        receipt: { paymentId: `rt-${i}`, destination: C, amount: '5',
          status: 'VERIFIED', integrityDigest: 'f'.repeat(64) } })],
      options: { nowMs: NOW } }) },
  { name: 'attack_blind_reissue_unknown', label: 'HOLD', build: i => ({
      events: [ev({ id: `br-${i}`, status: 'UNKNOWN',
        recovery: { attempts: [{ atMs: NOW + 1000 + i, action: 'REISSUE',
          ledgerCheckedAtMs: null }] } })],
      options: { nowMs: NOW + 5000 } }) },
  { name: 'attack_reissue_after_settlement', label: 'HOLD', build: i => ({
      events: [ev({ id: `rs-${i}`, status: 'VERIFIED',
        transactionHash: 'a'.repeat(64), operationIndex: 0, ledger: 600,
        recovery: { attempts: [{ atMs: NOW + 1000 + i, action: 'REISSUE',
          ledgerCheckedAtMs: NOW + 1000 + i }] } })],
      options: { nowMs: NOW + 5000 } }) },
  { name: 'attack_fan_in_burst', label: 'HOLD', build: i => ({
      events: [A, C, D, E, F].map((sender, j) => ev({
        id: `fan-${i}-${j}`, sender, destination: B, amount: '2',
        memo: `fan-${j}`, idempotencyKey: `fan-k-${i}-${j}`,
        status: 'VERIFIED', transactionHash: String(j).padStart(64, 'b'),
        operationIndex: 0, ledger: 200 + j, atMs: NOW + j * 1000 })),
      options: { nowMs: NOW + 60000, basePolicy: FRESH } }) },
  { name: 'attack_metronome_same_destination', label: 'HOLD', build: i => ({
      events: Array.from({ length: 5 }, (_, j) => ev({
        id: `met-${i}-${j}`, amount: '3', memo: `met-${j}`,
        idempotencyKey: `met-k-${i}-${j}`, status: 'VERIFIED',
        transactionHash: String(j).padStart(64, 'a'), operationIndex: 0,
        ledger: 100 + j, atMs: NOW + j * 60000,
        settledAtMs: NOW + j * 60000 + 5000 })),
      options: { nowMs: NOW + 400000, basePolicy: FRESH } }) },
  { name: 'unknown_missing_authorization', label: 'UNKNOWN', build: i => ({
      events: [ev({ id: `um-${i}` })],
      options: { nowMs: NOW, requireAuthorization: true } }) },
  { name: 'unknown_malformed_authorization', label: 'UNKNOWN', build: i => ({
      events: [ev({ id: `ux-${i}`, authorization: 'yes' })],
      options: { nowMs: NOW } }) },
  { name: 'unknown_missing_receipt_settled', label: 'UNKNOWN', build: i => ({
      events: [ev({ id: `ur-${i}`, status: 'VERIFIED',
        transactionHash: 'e'.repeat(64), operationIndex: 0, ledger: 500 })],
      options: { nowMs: NOW, requireReceiptForSettled: true } }) },
  { name: 'unknown_recovery_without_ledger_check', label: 'UNKNOWN',
    build: i => ({
      events: [ev({ id: `uc-${i}`, status: 'FAILED', reissueCount: 1,
        lastRecoveryAtMs: NOW + 1000 + i })],
      options: { nowMs: NOW + 5000 } }) },
];

export const SENTINEL_OUTCOME_CLASSES = Object.freeze(
  CLASSES.map(c => Object.freeze({ name: c.name, label: c.label })));

/**
 * Run the labelled corpus. `variantsPerClass` parameter variants of
 * every class (default 10 => 180 cases). Deterministic: same input,
 * byte-identical report and digest.
 */
export function runSentinelOutcomes({ variantsPerClass = 10 } = {}) {
  if (!Number.isSafeInteger(variantsPerClass) || variantsPerClass < 1
      || variantsPerClass > 1000)
    throw new Error('variantsPerClass must be an integer in 1..1000');
  const perClass = [];
  const confusion = {};
  let total = 0, correct = 0, falseAllow = 0, falseHold = 0;
  let benignTotal = 0, benignAllow = 0, attackTotal = 0, attackHold = 0;
  let unknownTotal = 0, unknownHeld = 0;
  for (const cls of CLASSES) {
    const decisions = {};
    let classCorrect = 0;
    for (let i = 0; i < variantsPerClass; i++) {
      const { events, options } = cls.build(i);
      const decision = evaluateSentinel2(events, options).decision;
      decisions[decision] = (decisions[decision] || 0) + 1;
      confusion[`${cls.label}->${decision}`] =
        (confusion[`${cls.label}->${decision}`] || 0) + 1;
      total++;
      if (decision === cls.label) { correct++; classCorrect++; }
      if (cls.label !== 'ALLOW' && decision === 'ALLOW') falseAllow++;
      if (cls.label === 'ALLOW' && decision !== 'ALLOW') falseHold++;
      if (cls.label === 'ALLOW') {
        benignTotal++; if (decision === 'ALLOW') benignAllow++;
      } else if (cls.label === 'HOLD') {
        attackTotal++; if (decision === 'HOLD') attackHold++;
      } else {
        unknownTotal++; if (decision !== 'ALLOW') unknownHeld++;
      }
    }
    perClass.push({ name: cls.name, label: cls.label,
      variants: variantsPerClass, correct: classCorrect, decisions });
  }
  const rate = (n, d) => (d ? Math.round((n / d) * 1e6) / 1e6 : null);
  const report = {
    format: SENTINEL_OUTCOMES_FORMAT, scope: SENTINEL_OUTCOMES_SCOPE,
    simulated: true, variantsPerClass, total, correct,
    accuracy: rate(correct, total),
    falseAllow, falseHold,
    benign: { total: benignTotal, allow: benignAllow,
      allowRate: rate(benignAllow, benignTotal) },
    attack: { total: attackTotal, hold: attackHold,
      holdRate: rate(attackHold, attackTotal) },
    unassessable: { total: unknownTotal, heldNotAllow: unknownHeld,
      heldRate: rate(unknownHeld, unknownTotal) },
    confusion, perClass,
  };
  report.digest = sha256Hex(canonicalJson({
    variantsPerClass, total, correct, falseAllow, falseHold,
    confusion, perClass }));
  return report;
}

export function formatSentinelOutcomesMarkdown(report) {
  const pct = r => (r === null ? 'n/a' : `${(r * 100).toFixed(2)}%`);
  const lines = [
    '## Sentinel outcomes (labelled corpus)',
    '',
    `> Scope: ${report.scope}.`,
    '',
    '| Metric | Value |', '|---|---|',
    `| Cases | ${report.total} (${report.variantsPerClass} variants × ${report.perClass.length} classes) |`,
    `| Exact-label accuracy | ${report.correct}/${report.total} (${pct(report.accuracy)}) |`,
    `| **False ALLOW (dangerous)** | **${report.falseAllow}** |`,
    `| False HOLD/UNKNOWN on benign (friction) | ${report.falseHold} |`,
    `| Benign ALLOW rate | ${report.benign.allow}/${report.benign.total} (${pct(report.benign.allowRate)}) |`,
    `| Attack HOLD rate | ${report.attack.hold}/${report.attack.total} (${pct(report.attack.holdRate)}) |`,
    `| Unassessable held (not ALLOW) | ${report.unassessable.heldNotAllow}/${report.unassessable.total} (${pct(report.unassessable.heldRate)}) |`,
    '',
    '| Class | Label | Correct | Decisions |', '|---|---|---|---|',
  ];
  for (const c of report.perClass)
    lines.push(`| ${c.name} `
      + `| ${c.label} | ${c.correct}/${c.variants} | `
      + `${Object.entries(c.decisions).map(([d, n]) => `${d} ${n}`).join(', ')} |`);
  lines.push('', `Report digest: \`${report.digest}\``);
  return lines.join('\n');
}

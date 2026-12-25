#!/usr/bin/env node
// Scale benchmark: identical deterministic SDP-shaped workloads through
// two paths.
//
//   (a) SDP-baseline (SIMULATION): mapSdpPayment + classifySdpOutcome
//       from src/ecosystem.mjs only. This models "map the SDP payment
//       and classify its claimed outcome, nothing more". It is NOT a
//       measurement of a real Stellar Disbursement Platform deployment
//       and makes no claim about SDP performance or weaknesses; SDP's
//       own bulk processing / retry / channel-account behaviour is
//       complementary infrastructure that this benchmark does not run.
//   (b) SDP+Praesidium: the same mapping, plus normalizePaymentInstruction,
//       evaluatePolicy (fingerprint-bound approval), CrossSystemIdempotencyGuard
//       reserve (in-memory DuplicateGuard), reconcileIndependent against
//       synthetic ledger evidence, and issue/verifyVerifiableReceipt.
//
// The delta between (a) and (b) is therefore the local CPU cost of the
// assurance layer on this machine — nothing more. Ledger evidence is
// synthetic and deterministic; no network, no keys, no submission.
//
// Usage:
//   node scripts/benchmark-scale.mjs [--json] [--write] [--out <path>]
//                                    [--sizes 1,10,100,500,1000]
//                                    [--target <instructions-per-size>]
// --write writes raw results to docs/PERFORMANCE-BENCHMARK.json
// (or --out <path> when given).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpus, totalmem } from 'node:os';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as S from '@stellar/stellar-sdk';
import {
  mapSdpPayment, classifySdpOutcome, normalizePaymentInstruction,
  evaluatePolicy, CrossSystemIdempotencyGuard, reconcileIndependent,
  issueVerifiableReceipt, verifyVerifiableReceipt,
} from '../src/ecosystem.mjs';

export const BENCH_KIND = 'stellar-praesidium/performance-benchmark/v1';
export const DEFAULT_SIZES = [1, 10, 100, 500, 1000];

// Deterministic PRNG (mulberry32) — same workload on every machine/run.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const sha256Hex = s => createHash('sha256').update(s).digest('hex');
// Deterministic valid StrKey from a label (no secret material involved).
const addr = label => S.StrKey.encodeEd25519PublicKey(
  createHash('sha256').update(`praesidium-bench/${label}`).digest());

export const BENCH_SENDER = addr('sender');
export const BENCH_ISSUER = addr('usdc-issuer');
export const BENCH_POLICY = Object.freeze({
  version: 'bench-scale-v1', maxPerTransaction: '1000',
  assetAllowlist: [`USDC:${BENCH_ISSUER}`], networkAllowlist: ['testnet'],
  requiredApprovals: 1, roleSeparation: true,
});

// One deterministic SDP-shaped workload of `size` payments.
// Mix (by index): 90% SUCCESS with tx id, 5% PENDING (UNKNOWN outcome),
// 5% FAILED. Amounts in (0, 1000] with 7-decimal precision.
export function buildWorkload(size) {
  const rnd = mulberry32(0x9e3779b9 ^ size);
  const payments = [];
  for (let i = 0; i < size; i++) {
    const kind = i % 20;
    const status = kind === 18 ? 'PENDING' : kind === 19 ? 'FAILED' : 'SUCCESS';
    const stroops = 1 + Math.floor(rnd() * 9_999_999_999); // <= 1000.0000000
    const amount = `${Math.floor(stroops / 10_000_000)}.${
      String(stroops % 10_000_000).padStart(7, '0')}`;
    payments.push({
      id: `bench-${size}-${i}`,
      amount,
      status,
      stellar_transaction_id: status === 'SUCCESS'
        ? sha256Hex(`praesidium-bench/tx/${size}/${i}`) : null,
      asset: { code: 'USDC', issuer: BENCH_ISSUER },
      receiver_wallet: { stellar_address: addr(`receiver/${i % 64}`),
        stellar_memo: `bench-${i}` },
      sender_address: BENCH_SENDER,
      external_payment_id: `bench-ext-${size}-${i}`,
    });
  }
  return payments;
}

// Synthetic ledger evidence matching the mapped instruction. Labelled
// synthetic: this is not Horizon data and proves nothing on-chain.
function syntheticEvidence(instruction, sdpPayment) {
  const base = { paymentIdentity: instruction.paymentIdentity,
    destination: instruction.destination, asset: instruction.asset,
    amount: instruction.amount,
    txHash: sdpPayment.stellar_transaction_id, ledger: 6_434_451,
    operationIndex: 0 };
  if (sdpPayment.status === 'SUCCESS') return { ...base, successful: true };
  if (sdpPayment.status === 'FAILED')
    return { ...base, successful: false, txHash: sha256Hex(
      `praesidium-bench/failed/${sdpPayment.id}`) };
  return { ...base, status: 'UNKNOWN', txHash: null }; // PENDING
}

function runBaselineOnce(payments, stats) {
  for (const p of payments) {
    try {
      const mapped = mapSdpPayment(p, { tenant: 'bench' });
      const outcome = classifySdpOutcome(p);
      if (!mapped.externalId || !outcome.outcome) stats.errors++;
      stats.outcomes[outcome.outcome] =
        (stats.outcomes[outcome.outcome] || 0) + 1;
    } catch { stats.errors++; }
    stats.processed++;
  }
}

function runPraesidiumOnce(payments, stats) {
  // Fresh guard per pass: identical ids across repetitions must not be
  // counted as duplicates; within a pass every id is unique by design.
  const guard = new CrossSystemIdempotencyGuard();
  for (const p of payments) {
    try {
      const mapped = mapSdpPayment(p, { tenant: 'bench' });
      const instruction = normalizePaymentInstruction(mapped);
      const decision = evaluatePolicy(BENCH_POLICY, instruction, {
        approvals: [{ approver: 'bench-approver',
          instructionFingerprint: instruction.fingerprint }],
        nowMs: 1_767_225_600_000,
      });
      const reservation = decision.decision === 'ALLOW'
        ? guard.reserveInstruction(instruction, 'bench-scale')
        : { reserved: false, outcome: 'policy_denied' };
      const evidence = syntheticEvidence(instruction, p);
      const { rows } = reconcileIndependent([instruction], [evidence]);
      const receipt = issueVerifiableReceipt({ instruction,
        reconciliation: rows[0],
        ledgerEvidence: evidence.successful ? evidence : null,
        issuedAtMs: 1_767_225_600_000 });
      const verdict = verifyVerifiableReceipt(receipt,
        evidence.successful ? evidence : null);
      if (decision.decision !== 'ALLOW' || !reservation.reserved
          || verdict.integrity !== 'VERIFIED') stats.errors++;
      if (!reservation.reserved) stats.duplicatesBlocked++;
      stats.outcomes[rows[0].status] =
        (stats.outcomes[rows[0].status] || 0) + 1;
    } catch { stats.errors++; }
    stats.processed++;
  }
}

const percentile = (sorted, q) => sorted.length
  ? sorted[Math.min(sorted.length - 1,
      Math.max(0, Math.ceil(q * sorted.length) - 1))] : null;
const round = (x, d = 4) => x == null ? null : Number(x.toFixed(d));

// Batch timing: each repetition is one full workload pass; the sample is
// pass-duration / size (per-instruction ms). Repetitions scale so every
// size processes roughly `targetInstructions` instructions per path.
function measurePath(runOnce, payments, targetInstructions) {
  const size = payments.length;
  const reps = Math.max(3, Math.ceil(targetInstructions / size));
  const stats = { processed: 0, errors: 0, duplicatesBlocked: 0, outcomes: {} };
  runOnce(payments, { processed: 0, errors: 0, duplicatesBlocked: 0,
    outcomes: {} }); // warmup pass, untimed, stats discarded
  globalThis.gc?.();
  const memBefore = process.memoryUsage();
  const samplesMsPerInstruction = [];
  const t0 = performance.now();
  for (let r = 0; r < reps; r++) {
    const start = performance.now();
    runOnce(payments, stats);
    samplesMsPerInstruction.push((performance.now() - start) / size);
  }
  const elapsedMs = performance.now() - t0;
  globalThis.gc?.();
  const memAfter = process.memoryUsage();
  const sorted = [...samplesMsPerInstruction].sort((a, b) => a - b);
  return {
    workloadSize: size,
    repetitions: reps,
    processed: stats.processed,
    errors: stats.errors,
    errorRate: round(stats.processed ? stats.errors / stats.processed : 0, 6),
    duplicatesBlocked: stats.duplicatesBlocked,
    outcomes: stats.outcomes,
    elapsedMs: round(elapsedMs, 3),
    throughputPerSec: round(stats.processed / (elapsedMs / 1000), 1),
    perInstructionMs: {
      p50: round(percentile(sorted, 0.50), 6),
      p95: round(percentile(sorted, 0.95), 6),
      p99: round(percentile(sorted, 0.99), 6),
      samples: sorted.length,
      method: 'batch timing: full-pass duration / workload size, one sample per repetition',
    },
    rssDeltaBytes: memAfter.rss - memBefore.rss,
    heapUsedDeltaBytes: memAfter.heapUsed - memBefore.heapUsed,
    memoryNote: 'process RSS/heapUsed change across the measured '
      + 'repetitions; includes V8 heap retention (gc forced only when '
      + 'node runs with --expose-gc), so it overstates live-set growth',
  };
}

// Recovery duration: UNKNOWN outcomes (PENDING, no final evidence) are
// reconciled first as UNRESOLVED_UNKNOWN, then re-reconciled once final
// successful evidence arrives. Measures local resolution cost only —
// real recovery latency is dominated by ledger/Horizon availability,
// which this benchmark does not measure.
function measureRecovery(size) {
  const payments = buildWorkload(size)
    .map(p => ({ ...p, status: 'PENDING', stellar_transaction_id: null }));
  const instructions = payments.map(p =>
    normalizePaymentInstruction(mapSdpPayment(p, { tenant: 'bench' })));
  const unknownEvidence = instructions.map(ins => ({
    paymentIdentity: ins.paymentIdentity, status: 'UNKNOWN' }));
  const finalEvidence = instructions.map((ins, i) => ({
    paymentIdentity: ins.paymentIdentity, successful: true,
    destination: ins.destination, asset: ins.asset, amount: ins.amount,
    txHash: sha256Hex(`praesidium-bench/recovery/${size}/${i}`),
    ledger: 6_434_451, operationIndex: 0 }));
  const t0 = performance.now();
  const first = reconcileIndependent(instructions, unknownEvidence);
  const t1 = performance.now();
  const resolved = reconcileIndependent(instructions, finalEvidence);
  const t2 = performance.now();
  return {
    workloadSize: size,
    unknownCount: first.summary.unresolved,
    resolvedSettledVerified: resolved.summary.settledVerified,
    unknownReconcileMs: round(t1 - t0, 3),
    resolutionReconcileMs: round(t2 - t1, 3),
    totalRecoveryMs: round(t2 - t0, 3),
    perInstructionRecoveryMs: round((t2 - t0) / size, 6),
    note: 'local reconcile cost only; excludes Horizon/RPC fetch latency',
  };
}

function environment() {
  let commit = 'unknown';
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'],
      { cwd: fileURLToPath(new URL('..', import.meta.url)),
        encoding: 'utf8' }).trim();
  } catch { /* not a git checkout; recorded honestly as unknown */ }
  const cpu = cpus();
  return {
    commit,
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    cpu: cpu[0]?.model || 'unknown',
    cpuCount: cpu.length,
    totalMemBytes: totalmem(),
    timestamp: new Date().toISOString(),
    reproductionCommand: 'npm run bench:scale -- --json',
  };
}

export function runBenchmark({ sizes = DEFAULT_SIZES,
    targetInstructions = 10_000 } = {}) {
  const results = sizes.map(size => {
    const payments = buildWorkload(size);
    return {
      workloadSize: size,
      baseline: measurePath(runBaselineOnce, payments, targetInstructions),
      praesidium: measurePath(runPraesidiumOnce, payments, targetInstructions),
      recovery: measureRecovery(size),
    };
  });
  return {
    kind: BENCH_KIND,
    evidenceType: 'SIMULATION',
    disclaimer: 'Baseline is mapSdpPayment+classifySdpOutcome only — a '
      + 'simulation of mapping/classification cost, NOT a measurement of '
      + 'a real SDP deployment and no claim about SDP performance or '
      + 'weaknesses. Ledger evidence is synthetic; no network was used. '
      + 'The delta is the local CPU cost of the Praesidium assurance '
      + 'layer (policy, idempotency reserve, reconciliation, receipt '
      + 'issue/verify) on the recorded environment.',
    workload: 'deterministic SDP-shaped payments (mulberry32 seed by '
      + 'size): 90% SUCCESS with tx id, 5% PENDING, 5% FAILED; '
      + 'amounts <=1000 USDC, 7-decimal precision',
    targetInstructionsPerSizePerPath: targetInstructions,
    environment: environment(),
    results,
  };
}

function printTable(report) {
  console.log('Praesidium scale benchmark — SIMULATION baseline '
    + '(map+classify only; not a measurement of SDP)');
  console.log(`commit ${report.environment.commit}  node `
    + `${report.environment.node}  ${report.environment.cpu} `
    + `x${report.environment.cpuCount}`);
  const head = ['size', 'path', 'thrpt/s', 'p50 ms', 'p95 ms', 'p99 ms',
    'errRate', 'rssDeltaKB'];
  console.log(head.join('\t'));
  for (const r of report.results) {
    for (const [name, m] of [['SDP-baseline(sim)', r.baseline],
        ['SDP+Praesidium', r.praesidium]]) {
      console.log([r.workloadSize, name, m.throughputPerSec,
        m.perInstructionMs.p50, m.perInstructionMs.p95,
        m.perInstructionMs.p99, m.errorRate,
        Math.round(m.rssDeltaBytes / 1024)].join('\t'));
    }
    console.log([r.workloadSize, 'UNKNOWN-recovery', '-',
      r.recovery.perInstructionRecoveryMs, '-', '-',
      `${r.recovery.unknownCount}->${r.recovery.resolvedSettledVerified}`,
      '-'].join('\t'));
  }
}

function main(argv) {
  const args = new Set(argv);
  const opt = name => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : null;
  };
  const sizes = opt('--sizes')
    ? opt('--sizes').split(',').map(Number).filter(n => n > 0)
    : DEFAULT_SIZES;
  const target = Number(opt('--target')) || 10_000;
  const report = runBenchmark({ sizes, targetInstructions: target });
  if (args.has('--write')) {
    const out = opt('--out') || fileURLToPath(
      new URL('../docs/PERFORMANCE-BENCHMARK.json', import.meta.url));
    writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
    console.error(`wrote ${out}`);
  }
  if (args.has('--json')) console.log(JSON.stringify(report, null, 2));
  else printTable(report);
  const failed = report.results.some(r =>
    r.baseline.errors > 0 || r.praesidium.errors > 0
    || r.recovery.resolvedSettledVerified !== r.workloadSize);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1]
    && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2));
}

// Benchmark V2 — before/after pairs for the V2 surfaces, measured on
// this machine in this run. Nothing here is extrapolated or copied
// from older docs (the one historical reference is labelled as such).
//
// Pairs (same fixture, same process, back to back):
//   validate : validateAssurance alone (pre-V2)
//              vs validateAssurance + Sentinel single-event (V2)
//   proof    : verifyReceipt integrity check (pre-V2)
//              vs verifyProof Merkle inclusion, 1024 leaves (V2)
//   recovery : assessFailoverSafety alone
//              vs planFailover + evidence build/verify (V2 composition)
// Plus standalone: Sentinel 100-event batch, reconcile 1000 intents.
//
// "After" is expected to cost MORE — it does strictly more work. The
// point is quantifying the overhead, not claiming a speedup.
// No network, no Horizon, no PostgreSQL, no signing.
// Usage: node demo/bench-v2.mjs [--quick] [--json] [--write]
//   --write regenerates docs/BENCHMARKS-V2.md from the actual run.
import os from 'node:os';
import { execSync } from 'node:child_process';
import { writeFile, readFile } from 'node:fs/promises';
import * as S from '@stellar/stellar-sdk';
import { validateAssurance } from '../src/assurance.mjs';
import { evaluateSentinel, evaluateSentinel2 } from '../src/sentinel.mjs';
import { sealReceipt, verifyReceipt } from '../src/evidence-receipt.mjs';
import { buildProofBatch, getProof, verifyProof,
  exportPublicVerificationPackage,
  verifyPublicVerificationPackageStaged } from '../src/proof-network.mjs';
import { runDistributed2Sweep } from '../src/distributed2.mjs';
import { runSentinelOutcomes } from '../src/sentinel-outcomes.mjs';
import {
  assessFailoverSafety, planFailover, reconcileAfterFailover,
  buildRecoveryEvidence, verifyRecoveryEvidence,
} from '../src/recovery-intelligence.mjs';

const NOW = 1766534400000;
const enc = b => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, b & 0xff));
const SRC = enc(21), DST = enc(22);

function fixtures() {
  const acct = { exists: true, sequence: '100', balanceXlm: '1000',
    subentryCount: 0, balances: {} };
  const input = { sender: SRC, destination: DST, asset: 'XLM',
    amount: '25', memo: 'bench', networkPassphrase: S.Networks.TESTNET,
    expectedNetwork: 'testnet', feeStroops: 100, sequence: '101',
    timebounds: { minTime: 0, maxTime: NOW / 1000 + 300 },
    idempotencyKey: 'bench-1' };
  const evidence = { fetchedAtMs: NOW, senderAccount: acct,
    destAccount: acct };
  const event = { id: 'bench-1', sender: SRC, destination: DST,
    asset: 'XLM', amount: '25', memo: 'bench',
    idempotencyKey: 'bench-1', status: 'PROPOSED', network: 'testnet',
    atMs: NOW };
  const events100 = Array.from({ length: 100 }, (_, i) => ({
    id: `bench-${i}`, sender: SRC, destination: enc(i + 1), asset: 'XLM',
    amount: String(10 + i), memo: `m${i}`, idempotencyKey: `bench-${i}`,
    status: 'PROPOSED', network: 'testnet', atMs: NOW + i * 1000,
    sequence: String(101 + i),
  }));
  const receipt = sealReceipt({
    paymentId: 'bench-1', sender: SRC, destination: DST, asset: 'XLM',
    amount: '25', memo: 'bench', idempotencyKey: 'bench-1',
    preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
    status: 'UNKNOWN', transactionHash: null, operationIndex: null,
    ledger: null, ledgerVerificationResult: 'not_proven',
    recoveryActions: [], reconciliationResult: 'unknown_not_submitted',
    issuedAtMs: NOW, evidenceFetchedAtMs: NOW, evidenceFreshnessMs: 600000,
  });
  const batch = buildProofBatch(
    Array.from({ length: 1024 }, (_, i) =>
      ({ subjectId: `bench-${i}`, payload: { n: i } })),
    { batchId: 'bench-v2', network: 'testnet', createdAtMs: NOW });
  if (!batch.ok) throw new Error(`proof batch fixture failed: ${batch.errors}`);
  const proof = getProof(batch, 517);
  const node = (id, role, extra = {}) => ({ id, role, epoch: 3, voter: true,
    appliedLsn: 100, reachable: role !== 'primary',
    lastHeartbeatMs: role === 'primary' ? NOW - 60000 : NOW,
    clockOffsetMs: 0, ...extra });
  const cluster = {
    fetchedAtMs: NOW, committedLsn: 100, highestSeenEpoch: 3,
    nodes: [node('n0', 'primary', { fenced: true }), node('n1', 'standby'),
      node('n2', 'standby'), node('n3', 'standby'), node('n4', 'standby')],
    fencing: { primaryId: 'n0', token: 4,
      acknowledgedBy: ['n1', 'n2', 'n3'], issuedAtMs: NOW },
    reservations: [], ledgerEvidence: null,
  };
  const expected = Array.from({ length: 1000 }, (_, i) => ({
    idempotencyKey: `k${i}`, destination: DST, asset: 'XLM',
    amount: '10' }));
  const ledgerPayments = Array.from({ length: 500 }, (_, i) => ({
    idempotencyKey: `k${i}`, hash: 'ab'.repeat(32), destination: DST,
    asset: 'XLM', amount: '10', successful: true }));
  const pkg = exportPublicVerificationPackage(batch, { exportedAtMs: NOW });
  if (!pkg.ok) throw new Error(`proof package fixture failed: ${pkg.errors}`);
  return { input, evidence, event, events100, receipt, batch, proof, pkg,
    cluster, expected, ledgerPayments };
}

// Each workload: run() performs ONE operation and returns a number
// (sink, so the JIT cannot delete the work). check() runs once.
function workloads(fx, quick) {
  const scale = quick ? 0.2 : 1;
  const n = x => Math.max(5, Math.round(x * scale));
  return [
    { name: 'validate_before', pair: 'validate', side: 'before',
      unit: 'payment', batch: 500, batches: n(30),
      check: () => validateAssurance(fx.input, fx.evidence,
        { nowMs: NOW }).verdict === 'GO',
      run: () => validateAssurance(fx.input, fx.evidence,
        { nowMs: NOW }).fingerprint.length },
    { name: 'validate_after_v2_sentinel', pair: 'validate', side: 'after',
      unit: 'payment', batch: 500, batches: n(30),
      check: () => evaluateSentinel([fx.event],
        { nowMs: NOW, expectedNetwork: 'testnet' }).decision === 'ALLOW',
      run: () => validateAssurance(fx.input, fx.evidence,
        { nowMs: NOW }).fingerprint.length
        + evaluateSentinel([fx.event],
          { nowMs: NOW, expectedNetwork: 'testnet' })
          .evidence.verdictDigest.length },
    { name: 'sentinel_batch_100', pair: null, side: null,
      unit: 'batch of 100 events', batch: 20, batches: n(30),
      check: () => evaluateSentinel(fx.events100,
        { nowMs: NOW + 100000, expectedNetwork: 'testnet' })
        .evidence.evaluatedCount === 100,
      run: () => evaluateSentinel(fx.events100,
        { nowMs: NOW + 100000, expectedNetwork: 'testnet' })
        .evidence.verdictDigest.length },
    { name: 'proof_verify_before_receipt', pair: 'proof', side: 'before',
      unit: 'receipt', batch: 1000, batches: n(30),
      check: () => verifyReceipt(fx.receipt).ok,
      run: () => (verifyReceipt(fx.receipt).ok ? 1 : 0) },
    { name: 'proof_verify_after_merkle1024', pair: 'proof', side: 'after',
      unit: 'proof (10 Merkle steps)', batch: 1000, batches: n(30),
      check: () => verifyProof(fx.proof,
        { expectedBatchRoot: fx.batch.batchRoot, payload: { n: 517 } }).ok,
      run: () => (verifyProof(fx.proof,
        { expectedBatchRoot: fx.batch.batchRoot, payload: { n: 517 } }).ok
        ? 1 : 0) },
    { name: 'recovery_before_assess', pair: 'recovery', side: 'before',
      unit: 'cluster assessment', batch: 200, batches: n(30),
      check: () => assessFailoverSafety(fx.cluster,
        { nowMs: NOW }).verdict === 'PROMOTE',
      run: () => assessFailoverSafety(fx.cluster,
        { nowMs: NOW }).candidates.length },
    { name: 'recovery_after_plan_evidence', pair: 'recovery', side: 'after',
      unit: 'plan+evidence+verify', batch: 200, batches: n(30),
      check: () => {
        const plan = planFailover(fx.cluster, { nowMs: NOW });
        return plan.verdict === 'PROMOTE' && verifyRecoveryEvidence(
          buildRecoveryEvidence(plan.assessment, { nowMs: NOW })).ok;
      },
      run: () => {
        const plan = planFailover(fx.cluster, { nowMs: NOW });
        const ev = buildRecoveryEvidence(plan.assessment, { nowMs: NOW });
        return plan.steps.length
          + (verifyRecoveryEvidence(ev).ok ? 1 : 0);
      } },
    { name: 'sentinel2_batch_100', pair: null, side: null,
      unit: 'batch of 100 events', batch: 20, batches: n(30),
      check: () => evaluateSentinel2(fx.events100,
        { nowMs: NOW + 100000, basePolicy: { maxEvidenceAgeMs: null } })
        .evidence.eventCount === 100,
      run: () => evaluateSentinel2(fx.events100,
        { nowMs: NOW + 100000, basePolicy: { maxEvidenceAgeMs: null } })
        .evidence.verdictDigest.length },
    { name: 'sentinel_outcomes_180', pair: null, side: null,
      unit: 'labelled corpus (180 cases)', batch: 2, batches: n(10),
      check: () => runSentinelOutcomes().falseAllow === 0,
      run: () => runSentinelOutcomes().correct },
    { name: 'proof_staged_package_1024', pair: null, side: null,
      unit: 'package (1024 leaves, 8 stages)', batch: 5, batches: n(20),
      check: () => verifyPublicVerificationPackageStaged(fx.pkg.json,
        { expectedBatchRoot: fx.pkg.batchRoot }).status === 'VERIFIED',
      run: () => verifyPublicVerificationPackageStaged(fx.pkg.json,
        { expectedBatchRoot: fx.pkg.batchRoot }).stages.length },
    { name: 'distributed2_sweep_12', pair: null, side: null,
      unit: 'sweep (12 runs)', batch: 1, batches: n(10),
      check: () => runDistributed2Sweep({ seeds: ['bench'],
        nodeCounts: [3, 5], payoutCounts: [20] }).ok,
      run: () => runDistributed2Sweep({ seeds: ['bench'],
        nodeCounts: [3, 5], payoutCounts: [20] }).totalRuns },
    { name: 'recovery_reconcile_1000', pair: null, side: null,
      unit: 'batch of 1000 intents', batch: 10, batches: n(20),
      check: () => reconcileAfterFailover(fx.expected, fx.ledgerPayments,
        { nowMs: NOW, ledgerCheckedAtMs: NOW }).summary.settled === 500,
      run: () => reconcileAfterFailover(fx.expected, fx.ledgerPayments,
        { nowMs: NOW, ledgerCheckedAtMs: NOW }).rows.length },
  ];
}

const pct = (sorted, p) =>
  sorted[Math.min(sorted.length - 1, Math.ceil(p / 100 * sorted.length) - 1)];

function measure(w) {
  if (!w.check()) throw new Error(`workload ${w.name} correctness check failed`);
  let sink = 0;
  for (let b = 0; b < 5; b++) // warmup, discarded
    for (let i = 0; i < w.batch; i++) sink += w.run();
  globalThis.gc?.();
  const memBefore = process.memoryUsage();
  const perOpMs = [];
  for (let b = 0; b < w.batches; b++) {
    const t0 = performance.now();
    for (let i = 0; i < w.batch; i++) sink += w.run();
    perOpMs.push((performance.now() - t0) / w.batch);
  }
  const memAfter = process.memoryUsage();
  perOpMs.sort((a, b) => a - b);
  const p50 = pct(perOpMs, 50);
  return {
    name: w.name, pair: w.pair, side: w.side, unit: w.unit,
    batch: w.batch, batches: w.batches, sink,
    p50Us: p50 * 1000, p95Us: pct(perOpMs, 95) * 1000,
    p99Us: pct(perOpMs, 99) * 1000,
    minUs: perOpMs[0] * 1000, maxUs: perOpMs[perOpMs.length - 1] * 1000,
    throughputPerS: Math.round(1000 / p50),
    heapDeltaKiB: Math.round((memAfter.heapUsed - memBefore.heapUsed) / 1024),
    rssDeltaKiB: Math.round((memAfter.rss - memBefore.rss) / 1024),
  };
}

export async function runBenchV2({ quick = false } = {}) {
  const fx = fixtures();
  const results = workloads(fx, quick).map(measure);
  let commit = 'unknown';
  try {
    commit = execSync('git rev-parse --short HEAD',
      { cwd: new URL('..', import.meta.url), encoding: 'utf8' }).trim();
  } catch { /* labelled unknown, never invented */ }
  let sdkVersion = 'unknown';
  try {
    const pkg = JSON.parse(await readFile(
      new URL('../package.json', import.meta.url), 'utf8'));
    sdkVersion = pkg.dependencies?.['@stellar/stellar-sdk'] ?? 'unknown';
  } catch { /* labelled unknown */ }
  const cpus = os.cpus();
  return {
    generatedAt: new Date().toISOString(), commit, quick,
    env: {
      cpu: cpus[0]?.model ?? 'unknown', coresVisible: cpus.length,
      ramGiB: Math.round(os.totalmem() / 2 ** 30 * 10) / 10,
      platform: `${os.platform()} ${os.arch()} ${os.release()}`,
      node: process.version, sdkVersion,
    },
    results,
  };
}

const fmt = x => x >= 100 ? x.toFixed(1) : x >= 10 ? x.toFixed(2) : x.toFixed(3);

export function formatBenchV2Markdown(r) {
  const rows = r.results.map(x =>
    `| ${x.name} | ${x.unit} | ${x.batch} × ${x.batches} | ${fmt(x.p50Us)} `
    + `| ${fmt(x.p95Us)} | ${fmt(x.p99Us)} | ${x.throughputPerS.toLocaleString('en-US')} `
    + `| ${x.heapDeltaKiB} | ${x.rssDeltaKiB} |`).join('\n');
  const pairLines = ['validate', 'proof', 'recovery'].map(pair => {
    const before = r.results.find(x => x.pair === pair && x.side === 'before');
    const after = r.results.find(x => x.pair === pair && x.side === 'after');
    const ratio = after.p50Us / before.p50Us;
    return `- **${pair}**: before p50 ${fmt(before.p50Us)} µs → after `
      + `${fmt(after.p50Us)} µs (${ratio.toFixed(2)}× the before cost; `
      + 'the after path does strictly more work — this is overhead '
      + 'quantified, not a speedup claim).';
  }).join('\n');
  return `# Benchmarks V2 — before/after (validate / sentinel / proof / recovery)

Generated by \`node demo/bench-v2.mjs --write\` from an actual run on
the machine below; re-run it to refresh. Companion to
docs/BENCHMARKS.md, docs/BENCHMARKS-TOP5.md, docs/BENCHMARKS-ELITE.md.

## Environment (this run)

- Date (UTC): ${r.generatedAt}
- Commit: \`${r.commit}\` (working tree may carry uncommitted files)
- CPU: ${r.env.cpu} (${r.env.coresVisible} cores visible), RAM ${r.env.ramGiB} GiB
- Platform: ${r.env.platform}
- Node ${r.env.node}, @stellar/stellar-sdk ${r.env.sdkVersion}
${r.quick ? '- **Quick mode**: reduced batch counts; indicative only.\n' : ''}
## Methodology

Deterministic offline fixtures (fixed clock, testnet passphrase,
simulated account evidence). Each workload runs a correctness check
once, 5 warmup batches (discarded), then the measured batches below,
timed with \`performance.now()\`; per-operation latency = batch time /
batch size; p50/p95/p99 are nearest-rank percentiles over batches.
Throughput = 1 / p50 latency. Memory = \`process.memoryUsage()\`
heapUsed/RSS delta across the measured batches (GC forced first only
when Node runs with \`--expose-gc\`; deltas are indicative and can be
negative after a collection). Workloads:

- \`validate_before\`: \`validateAssurance\` alone (pre-V2 surface).
- \`validate_after_v2_sentinel\`: same + \`evaluateSentinel\` on the
  single payment event (V2 composition).
- \`sentinel_batch_100\`: \`evaluateSentinel\` over 100 distinct events.
- \`proof_verify_before_receipt\`: \`verifyReceipt\` integrity check.
- \`proof_verify_after_merkle1024\`: \`verifyProof\` Merkle inclusion
  (1024-leaf batch, 10 steps, expected root + payload binding).
- \`recovery_before_assess\`: \`assessFailoverSafety\` (5-node cluster).
- \`recovery_after_plan_evidence\`: \`planFailover\` + recovery
  evidence build + standalone verify.
- \`recovery_reconcile_1000\`: \`reconcileAfterFailover\`, 1000 intents
  vs 500 ledger payments.
- \`sentinel2_batch_100\`: \`evaluateSentinel2\` over 100 events
  (v1 + 22-signal 2.0 layer).
- \`sentinel_outcomes_180\`: full labelled outcomes corpus
  (180 cases; false-ALLOW must stay 0 — checked before measuring).
- \`proof_staged_package_1024\`: 8-stage verification of a public
  package over a 1024-leaf batch, anchored to the expected root.
- \`distributed2_sweep_12\`: Distributed 2.0 sweep, 12 fault runs
  (1 seed × 3/5 nodes × 20 payouts × 6 scenarios) + reconciliation
  benchmark; invariant gate must pass before measuring.

## Results (microseconds per operation unless unit says batch)

| Workload | Unit | Batch × batches | p50 | p95 | p99 | ops/s @ p50 | heap Δ KiB | RSS Δ KiB |
|---|---|---:|---:|---:|---:|---:|---:|---:|
${rows}

## Before/after reading

${pairLines}

Historical reference (not a same-run comparison): docs/BENCHMARKS-TOP5.md
recorded \`validateAssurance\` ×1000 median 7.49 ms on 24 Dec 2026
(≈7.49 µs/payment, CPU labelled AMD EPYC 9D25 there). Compare with
\`validate_before\` p50 above only as an order-of-magnitude sanity
check — different run, possibly different host load.

## Honest limits

- Local deterministic decision cost only. These numbers say nothing
  about Horizon/RPC latency, signing UX, submission, PostgreSQL
  arbitration latency, or production throughput/capacity (pilot 0,
  no production deployment).
- Shared VM: p95/p99 include scheduler/GC noise from neighbouring
  work; treat tails as indicative, not an SLO. Re-run on quiet,
  dedicated hardware before quoting capacity.
- Staged package verification scales with the proofs/receipts the
  package carries (this fixture: all 1024 proofs + 1024 receipts,
  each Merkle-verified); a single-proof package costs ~one
  \`proof_verify_after_merkle1024\`, not the full-package number.
- Sentinel cost grows with batch size and rule interactions;
  \`sentinel_batch_100\` is one point, not a scaling curve. Proof
  verify grows logarithmically in batch size (10 steps at 1024
  leaves); proof *building* is not measured here.
- Memory deltas over short batches are dominated by GC timing; they
  bound gross leaks in these loops, not steady-state footprint.
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const quick = process.argv.includes('--quick');
  runBenchV2({ quick }).then(async r => {
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify(r, null, 2));
    } else {
      for (const x of r.results) {
        console.log(`${x.name} p50_us=${fmt(x.p50Us)} p95_us=${fmt(x.p95Us)} `
          + `p99_us=${fmt(x.p99Us)} ops_per_s=${x.throughputPerS} `
          + `heap_delta_kib=${x.heapDeltaKiB} rss_delta_kib=${x.rssDeltaKiB}`);
      }
    }
    if (process.argv.includes('--write')) {
      const path = new URL('../docs/BENCHMARKS-V2.md', import.meta.url);
      await writeFile(path, formatBenchV2Markdown(r));
      console.log('wrote docs/BENCHMARKS-V2.md');
    }
  }).catch(e => { console.error(e.message); process.exit(1); });
}

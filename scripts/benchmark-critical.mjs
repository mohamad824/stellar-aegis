// Benchmark — critical paths, measured in this run on this machine.
//
//   npm run bench:critical              print table
//   npm run bench:critical -- --json    machine-readable
//   npm run bench:critical -- --write   regenerate
//     docs/BENCHMARKS-CRITICAL.json + docs/BENCHMARKS-CRITICAL.md
//     from the actual run (environment recorded in both)
//
// Paths: validateAssurance (pre-signing verdict), duplicate-guard
// reserve (exactly-once), sentinel batch decision, receipt
// seal+verify (evidence), reconciliation of 1,000 intents.
// Per workload: warmup discarded, then batches timed with
// performance.now(); per-op latency = batch time / batch size;
// p50/p95/p99 are nearest-rank percentiles over batches (batching
// keeps timer resolution from dominating microsecond operations).
// Throughput = ops/sec at the median batch. Memory = process RSS
// delta + sampled peak during the workload. Error rate = unexpected
// exceptions / ops attempted (expected refusals, e.g. a blocked
// duplicate, are results, not errors, and are counted separately
// where they occur). No network, no Horizon, no PostgreSQL, no
// signing: these numbers bound local decision cost on the recorded
// environment; they are not production capacity, not end-to-end
// payment latency, and not a Stellar network claim.
import os from 'node:os';
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import * as S from '@stellar/stellar-sdk';
import { validateAssurance } from '../src/assurance.mjs';
import { DuplicateGuard, MemoryGuardStore } from '../src/engines/guard.mjs';
import { evaluateSentinel } from '../src/sentinel.mjs';
import { sealReceipt, verifyReceipt } from '../src/evidence-receipt.mjs';
import { reconcileIndependent } from '../src/ecosystem.mjs';

const enc = b => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, b & 0xff));
const SRC = enc(41), DST = enc(42), NOW = 1766534400000;

export function percentile(sorted, p) {
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export function environment() {
  let commit = 'unknown';
  try { commit = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim(); }
  catch { /* recorded as unknown, never guessed */ }
  const cpu = os.cpus()[0];
  return { commit, at: new Date().toISOString(),
    node: process.version, platform: `${os.platform()} ${os.arch()}`,
    osRelease: os.release(), cpuModel: cpu?.model ?? 'unknown',
    cpuCount: os.cpus().length,
    totalMemMiB: Math.round(os.totalmem() / 1048576),
    label: 'single-host local measurement; shared VM noise possible; '
      + 'not production capacity' };
}

function workloads() {
  const acct = { exists: true, sequence: '100', balanceXlm: '1000',
    subentryCount: 0, balances: {} };
  const input = { sender: SRC, destination: DST, asset: 'XLM',
    amount: '25', memo: 'bench-critical',
    networkPassphrase: S.Networks.TESTNET, expectedNetwork: 'testnet',
    feeStroops: 100, sequence: '101',
    timebounds: { minTime: 0, maxTime: NOW / 1000 + 300 },
    idempotencyKey: 'bench-critical-1' };
  const evidence = { fetchedAtMs: NOW, senderAccount: acct,
    destAccount: acct };
  const events100 = Array.from({ length: 100 }, (_, i) => ({
    id: `bench-${i}`, sender: SRC, destination: enc(i + 1), asset: 'XLM',
    amount: String(10 + i), memo: `m${i}`, idempotencyKey: `bench-${i}`,
    status: 'PROPOSED', network: 'testnet', atMs: NOW + i * 1000,
    sequence: String(101 + i) }));
  const receiptInput = {
    paymentId: 'bench-critical-1', sender: SRC, destination: DST,
    asset: 'XLM', amount: '25', memo: 'bench-critical',
    idempotencyKey: 'bench-critical-1', preflightVerdict: 'GO',
    finalGateResult: 'READY FOR HUMAN SIGNING', status: 'UNKNOWN',
    transactionHash: null, operationIndex: null, ledger: null,
    ledgerVerificationResult: 'not_proven', recoveryActions: [],
    reconciliationResult: 'unknown_not_submitted', issuedAtMs: NOW,
    evidenceFetchedAtMs: NOW, evidenceFreshnessMs: 600000 };
  const intents1000 = Array.from({ length: 1000 }, (_, i) => ({
    paymentIdentity: `pay-${i}`, destination: DST, asset: 'XLM',
    amount: '10' }));
  const ledger500 = Array.from({ length: 500 }, (_, i) => ({
    paymentIdentity: `pay-${i}`, status: 'SETTLED', successful: true,
    destination: DST, asset: 'XLM', amount: '10',
    txHash: 'ab'.repeat(32), ledger: 123456, operationIndex: 0 }));
  let reserveSeq = 0;
  return [
    { name: 'validate_assurance', unit: 'verdict', batch: 1000, batches: 50,
      run: () => validateAssurance(input, evidence, { nowMs: NOW }).verdict },
    { name: 'duplicate_guard_reserve', unit: 'reservation',
      batch: 1000, batches: 50,
      // Fresh key per op: measures the accept path. The blocked
      // duplicate path is correctness-tested, not benchmarked here.
      run: () => new DuplicateGuard(new MemoryGuardStore()).reserve(
        { sender: SRC, destination: DST, asset: 'XLM', amount: '25',
          memo: 'bench', idempotencyKey: `bench-${reserveSeq++}` },
        'bench').reserved },
    { name: 'sentinel_batch_100', unit: 'batch_of_100_events',
      batch: 20, batches: 50,
      run: () => evaluateSentinel(events100,
        { nowMs: NOW + 200000, expectedNetwork: 'testnet' }).decision },
    { name: 'receipt_seal_verify', unit: 'seal+verify',
      batch: 500, batches: 50,
      run: () => verifyReceipt(sealReceipt(receiptInput)).ok },
    { name: 'reconcile_1000_intents', unit: 'batch_of_1000_intents',
      batch: 5, batches: 30,
      run: () => reconcileIndependent(intents1000, ledger500)
        .rows.length },
  ];
}

export function runBenchmark({ quick = false } = {}) {
  const results = [];
  for (const w of workloads()) {
    const batches = quick ? Math.min(5, w.batches) : w.batches;
    let sink = null, errors = 0, attempted = 0;
    const rssBefore = process.memoryUsage().rss;
    let peakRss = rssBefore;
    const runOnce = () => {
      attempted++;
      try { sink = w.run(); } catch { errors++; }
    };
    for (let i = 0; i < w.batch; i++) runOnce(); // warmup, discarded
    attempted = 0; errors = 0;
    const perOpUs = [];
    const started = performance.now();
    for (let b = 0; b < batches; b++) {
      const t0 = performance.now();
      for (let i = 0; i < w.batch; i++) runOnce();
      perOpUs.push(((performance.now() - t0) * 1000) / w.batch);
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
    }
    const wallMs = performance.now() - started;
    if (sink === null || sink === undefined)
      throw new Error(`benchmark sink empty for ${w.name}`);
    perOpUs.sort((a, b) => a - b);
    const p50 = percentile(perOpUs, 50);
    results.push({ name: w.name, unit: w.unit, batch: w.batch, batches,
      totalOps: w.batch * batches,
      p50Us: round(p50), p95Us: round(percentile(perOpUs, 95)),
      p99Us: round(percentile(perOpUs, 99)),
      throughputOpsPerSecAtP50: Math.round(1e6 / p50),
      wallMs: round(wallMs, 1),
      rssDeltaMiB: round((process.memoryUsage().rss - rssBefore) / 1048576),
      peakRssMiB: round(peakRss / 1048576),
      errors, errorRate: attempted ? errors / attempted : 0 });
  }
  return { kind: 'stellar-praesidium/benchmark-critical',
    environment: environment(),
    method: 'warmup discarded; per-op latency = batch time / batch '
      + 'size; p50/p95/p99 nearest-rank over batches; throughput at '
      + 'p50; memory = RSS delta/peak sampled per batch; error rate '
      + '= unexpected exceptions / ops attempted',
    limits: 'no network/Horizon/PostgreSQL/signing; local decision '
      + 'cost on the recorded environment only; not production '
      + 'capacity or end-to-end payment latency',
    results };
}

export function renderBenchmarkMd(report, { commit } = {}) {
  const e = report.environment;
  const rows = report.results.map(r =>
    `| ${r.name} (${r.unit}) | ${r.totalOps} | ${r.p50Us} | ${r.p95Us} `
    + `| ${r.p99Us} | ${r.throughputOpsPerSecAtP50} | ${r.rssDeltaMiB} `
    + `| ${r.peakRssMiB} | ${r.errors} (${r.errorRate}) |`).join('\n');
  return `# Benchmarks — critical paths (actual run)

<!-- docs-consistency: v1
status: current
commit: ${commit ?? e.commit.slice(0, 7)}
timestamp: ${e.at}
reproduction: npm run bench:critical -- --write
result: critical-path p50/p95/p99/throughput/memory/error measured in the recorded run; environment in body; pilot 0, not production capacity
validation: operator-run
-->

Measured ${e.at} at commit \`${e.commit}\` on Node ${e.node},
${e.platform} (kernel ${e.osRelease}), ${e.cpuModel} × ${e.cpuCount},
${e.totalMemMiB} MiB RAM. ${e.label}.

Method: ${report.method}.

| Workload | Ops | p50 µs/op | p95 µs/op | p99 µs/op | ops/s @p50 | RSS Δ MiB | peak RSS MiB | errors (rate) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
${rows}

Limits: ${report.limits}. Machine-readable companion:
docs/BENCHMARKS-CRITICAL.json (same run). Earlier benchmark sets:
docs/BENCHMARKS.md, docs/BENCHMARKS-V2.md, docs/BENCHMARKS-ELITE.md
(historical snapshots, not this run). Pilot 0, independent
reviewer 0, not production-ready.
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const report = runBenchmark({ quick: process.argv.includes('--quick') });
  if (process.argv.includes('--write')) {
    writeFileSync(new URL('../docs/BENCHMARKS-CRITICAL.json',
      import.meta.url), JSON.stringify(report, null, 2) + '\n');
    writeFileSync(new URL('../docs/BENCHMARKS-CRITICAL.md',
      import.meta.url), renderBenchmarkMd(report));
    console.log('wrote docs/BENCHMARKS-CRITICAL.json + .md '
      + `(${report.environment.at}, commit `
      + `${report.environment.commit.slice(0, 7)})`);
  }
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`env: Node ${report.environment.node} `
      + `${report.environment.cpuModel} x${report.environment.cpuCount} `
      + `${report.environment.totalMemMiB}MiB commit `
      + report.environment.commit.slice(0, 7));
    for (const r of report.results)
      console.log(`${r.name.padEnd(26)} p50=${r.p50Us}us `
        + `p95=${r.p95Us}us p99=${r.p99Us}us `
        + `thr=${r.throughputOpsPerSecAtP50}/s rssΔ=${r.rssDeltaMiB}MiB `
        + `peak=${r.peakRssMiB}MiB errors=${r.errors}/${r.totalOps}`);
    console.log(report.limits);
  }
  process.exit(report.results.every(r => r.errors === 0) ? 0 : 1);
}

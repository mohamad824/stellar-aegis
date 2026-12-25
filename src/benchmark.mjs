// Benchmarks — local, in-memory, deterministic fixtures.
//
// Scenarios: 100 concurrent reservations (same-key race + distinct
// keys), reconciliation at 1,000 and 5,000 records, receipt batch
// (seal + verify), recovery planning, and batch analysis at 5,000
// records. Each scenario reports median / p95 / p99 latency per
// iteration and throughput, plus the environment it ran in.
//
// Honest scope: single process, in-memory guard store, synthetic
// records, no network/Horizon, no PostgreSQL. These numbers describe
// this JS layer on this machine — not production capacity, not
// multi-host behaviour, and not ledger throughput.
import { createHash } from 'node:crypto';
import { cpus, platform, arch, totalmem } from 'node:os';
import * as S from '@stellar/stellar-sdk';
import { DuplicateGuard, MemoryGuardStore } from './engines/guard.mjs';
import { reconcile } from './engines/reconciler.mjs';
import { analyzeBatch } from './batch.mjs';
import { recoveryPlan } from './engines/planner.mjs';
import { sealReceipt, verifyReceipt } from './evidence-receipt.mjs';

const address = i => S.StrKey.encodeEd25519PublicKey(
  createHash('sha256').update(`aegis-bench-${i}`).digest());
const SENDER = address(0);
const ISSUER = address(1);
const ASSET = `AEGUSD:${ISSUER}`;

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}
export function summarize(samplesMs, recordsPerIteration) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const median = percentile(sorted, 50);
  return {
    iterations: samplesMs.length,
    recordsPerIteration,
    medianMs: +median.toFixed(3),
    p95Ms: +percentile(sorted, 95).toFixed(3),
    p99Ms: +percentile(sorted, 99).toFixed(3),
    minMs: +sorted[0].toFixed(3),
    maxMs: +sorted[sorted.length - 1].toFixed(3),
    throughputPerSec: median > 0
      ? Math.round(recordsPerIteration / (median / 1000)) : null,
  };
}

async function timeIterations(repeats, fn) {
  const samples = [];
  let last;
  for (let i = 0; i < repeats; i++) {
    const t0 = performance.now();
    last = await fn(i);
    samples.push(performance.now() - t0);
  }
  return { samples, last };
}

const payouts = n => Array.from({ length: n }, (_, i) => ({
  id: `row-${i}`, sender: SENDER, destination: address(1000 + i),
  asset: ASSET, amount: '10', memo: 'bench', idempotencyKey: `bench-${i}`,
}));

export async function runBenchmarks({ quick = false } = {}) {
  const reps = quick
    ? { concurrent: 3, r1000: 3, r5000: 2, receipt: 2, recovery: 2, batch: 2 }
    : { concurrent: 20, r1000: 20, r5000: 10, receipt: 10, recovery: 10, batch: 5 };
  const sizes = quick ? { small: 200, large: 500 } : { small: 1000, large: 5000 };
  const scenarios = [];

  // 100 concurrent reservations, SAME sender + idempotency key:
  // exactly one may win; the other 99 must be refused.
  {
    const { samples, last } = await timeIterations(reps.concurrent, async () => {
      const guard = new DuplicateGuard(new MemoryGuardStore());
      const payout = { sender: SENDER, destination: address(2), asset: ASSET,
        amount: '10', memo: 'bench', idempotencyKey: 'race-1' };
      const results = await Promise.all(Array.from({ length: 100 },
        async () => guard.reserve(payout, 'bench')));
      return results.filter(r => r.reserved).length;
    });
    scenarios.push({ name: 'concurrent_reserve_same_key', records: 100,
      ...summarize(samples, 100), winners: last,
      note: 'exactly 1 winner required; in-memory store, single process' });
  }
  // 100 concurrent reservations, distinct keys: all may win.
  {
    const { samples, last } = await timeIterations(reps.concurrent, async () => {
      const guard = new DuplicateGuard(new MemoryGuardStore());
      const results = await Promise.all(payouts(100)
        .map(async p => guard.reserve(p, 'bench')));
      return results.filter(r => r.reserved).length;
    });
    scenarios.push({ name: 'concurrent_reserve_distinct_keys', records: 100,
      ...summarize(samples, 100), winners: last,
      note: 'all 100 distinct keys should reserve' });
  }
  // Reconciliation at 1,000 / 5,000 records (half settled on-chain).
  for (const [label, n, r] of [['reconcile_1000', sizes.small, reps.r1000],
                               ['reconcile_5000', sizes.large, reps.r5000]]) {
    const expected = payouts(n);
    const onchain = expected.filter((_, i) => i % 2 === 0)
      .map(p => ({ ...p, successful: true, hash: `h-${p.id}` }));
    const { samples, last } = await timeIterations(r, () => reconcile(expected, onchain, []));
    scenarios.push({ name: label, records: n, ...summarize(samples, n),
      summary: last.summary, note: 'one-to-one matching, half settled fixture' });
  }
  // Receipt batch: seal + independently verify 1,000 receipts.
  {
    const n = sizes.small;
    const base = { sender: SENDER, destination: address(2), asset: ASSET,
      amount: '10', memo: 'bench', preflightVerdict: 'GO',
      finalGateResult: 'READY FOR HUMAN SIGNING', status: 'UNKNOWN',
      transactionHash: null, operationIndex: null, ledger: null,
      ledgerVerificationResult: 'not_proven', recoveryActions: [],
      reconciliationResult: 'missing', issuedAtMs: 1000,
      evidenceFetchedAtMs: 900, evidenceFreshnessMs: 60000 };
    const { samples, last } = await timeIterations(reps.receipt, () => {
      let ok = 0;
      for (let i = 0; i < n; i++) {
        const sealed = sealReceipt({ ...base, paymentId: `pay-${i}`,
          idempotencyKey: `pay-${i}` });
        if (verifyReceipt(sealed, sealed.integrityDigest).ok) ok++;
      }
      return ok;
    });
    scenarios.push({ name: 'receipt_batch_seal_verify', records: n,
      ...summarize(samples, n), verified: last,
      note: 'SHA-256 canonical receipt seal + verify per record' });
  }
  // Recovery planning for a 1,000-payment failed batch (unsigned XDR
  // chunked at 100 ops/tx by the planner).
  {
    const n = sizes.small;
    const diag = { hash: 'bench-fixture', memo: 'bench', source: SENDER,
      operations: payouts(n).map((p, i) => ({ index: i, type: 'payment',
        class: 'op_no_trust', destination: p.destination, asset: ASSET,
        amount: p.amount })) };
    const sequences = { [SENDER]: '100' };
    for (const op of diag.operations) sequences[op.destination] = '100';
    const { samples, last } = await timeIterations(reps.recovery,
      () => recoveryPlan(diag, { sequences }));
    scenarios.push({ name: 'recovery_plan_1000_payments', records: n,
      ...summarize(samples, n), steps: last.steps.length,
      note: 'unsigned XDR construction included; nothing signed/submitted' });
  }
  // Batch analysis at 5,000 records.
  {
    const n = sizes.large;
    const rows = payouts(n);
    const onchain = rows.filter((_, i) => i % 2 === 0)
      .map(p => ({ ...p, successful: true, hash: `h-${p.id}` }));
    const { samples, last } = await timeIterations(reps.batch,
      () => analyzeBatch(rows, onchain, [], []));
    scenarios.push({ name: 'analyze_batch_5000', records: n,
      ...summarize(samples, n), summary: last.summary,
      note: 'reconciliation + duplicate scan + recovery grouping' });
  }

  return {
    generatedAt: new Date().toISOString(),
    quick,
    environment: {
      node: process.version, platform: platform(), arch: arch(),
      cpu: cpus()[0]?.model ?? 'unknown', cpuCount: cpus().length,
      totalMemoryGiB: +(totalmem() / 1024 ** 3).toFixed(1),
    },
    scope: 'Single process, in-memory guard store, synthetic deterministic records, no network/Horizon/PostgreSQL. JS-layer numbers on this machine only — not production capacity or multi-host behaviour.',
    scenarios,
  };
}

export function formatBenchmarkMarkdown(result) {
  const e = result.environment;
  const lines = [
    '# Benchmarks — Stellar Praesidium (JS layer)',
    '',
    `Generated: ${result.generatedAt} · \`node bin/aegis.mjs benchmark\``,
    '',
    '## Environment',
    '',
    `- Node: ${e.node}`,
    `- Platform: ${e.platform} / ${e.arch}`,
    `- CPU: ${e.cpu} (${e.cpuCount} cores visible)`,
    `- Memory: ${e.totalMemoryGiB} GiB total`,
    '',
    '## Scope (honest limits)',
    '',
    result.scope,
    'Latency is per iteration (one full scenario run); throughput is',
    'records/sec derived from the median latency.',
    '',
    '## Results',
    '',
    '| Scenario | Records | Iterations | Median (ms) | p95 (ms) | p99 (ms) | Throughput (records/s) | Check |',
    '|---|---:|---:|---:|---:|---:|---:|---|',
  ];
  for (const s of result.scenarios) {
    const check = s.winners != null ? `${s.winners} winner(s)`
      : s.verified != null ? `${s.verified} verified`
      : s.steps != null ? `${s.steps} steps`
      : s.summary ? Object.entries(s.summary).map(([k, v]) => `${k}=${v}`).join(', ')
      : '';
    lines.push(`| ${s.name} | ${s.records} | ${s.iterations} | ${s.medianMs} | ${s.p95Ms} | ${s.p99Ms} | ${s.throughputPerSec} | ${check} |`);
  }
  lines.push('', '## Notes', '');
  for (const s of result.scenarios) lines.push(`- ${s.name}: ${s.note}`);
  lines.push('');
  return lines.join('\n');
}

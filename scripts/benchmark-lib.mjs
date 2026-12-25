// Shared benchmark statistics (26 Dec 2026, Top5-gaps elimination).
//
// Method contract (docs/PERFORMANCE-METHODOLOGY.md): every request is
// timed individually with performance.now() — never batch time divided
// by batch size — warmup samples are discarded, each workload runs
// several repeated runs, and the raw per-request samples are published
// so any percentile can be recomputed by a reviewer. Percentiles are
// nearest-rank. Variance is population variance of the raw samples.
import os from 'node:os';
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const RESULTS_PATH = new URL('../docs/PERFORMANCE-RESULTS.json', import.meta.url);

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

export function summarizeSamples(samplesMs) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return { count: 0, p50Ms: null, p95Ms: null, p99Ms: null,
    meanMs: null, varianceMs2: null, stddevMs: null, minMs: null, maxMs: null };
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  const variance = sorted.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  const r = (x, d = 4) => Math.round(x * 10 ** d) / 10 ** d;
  return { count: n, p50Ms: r(percentile(sorted, 50)), p95Ms: r(percentile(sorted, 95)),
    p99Ms: r(percentile(sorted, 99)), meanMs: r(mean), varianceMs2: r(variance, 6),
    stddevMs: r(Math.sqrt(variance)), minMs: r(sorted[0]), maxMs: r(sorted[n - 1]) };
}

export function benchEnvironment() {
  let commit = 'unknown';
  try { commit = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim(); }
  catch { /* recorded as unknown, never guessed */ }
  const cpu = os.cpus()[0];
  return { commit, at: new Date().toISOString(), node: process.version,
    platform: `${os.platform()} ${os.arch()}`, osRelease: os.release(),
    cpuModel: cpu?.model ?? 'unknown', cpuCount: os.cpus().length,
    totalMemMiB: Math.round(os.totalmem() / 1048576),
    label: 'single-host operator-run measurement; shared VM noise possible; '
      + 'not production capacity, not end-to-end payment latency' };
}

// Time fn(i) per request across `runs` repeated runs. fn may be async.
// Errors are counted, never converted into samples.
export async function runRepeated({ runs = 3, perRun = 100, warmup = 10, fn }) {
  for (let i = 0; i < warmup; i++) { try { await fn(-1 - i); } catch { /* warmup */ } }
  const runResults = [];
  let errors = 0, attempted = 0;
  for (let run = 0; run < runs; run++) {
    const samples = [];
    for (let i = 0; i < perRun; i++) {
      attempted++;
      const t0 = performance.now();
      try { await fn(run * perRun + i); samples.push(performance.now() - t0); }
      catch { errors++; }
    }
    runResults.push({ run, rawSamplesMs: samples.map(x => Math.round(x * 10000) / 10000),
      summary: summarizeSamples(samples) });
  }
  const all = runResults.flatMap(r => r.rawSamplesMs);
  const runP50s = runResults.map(r => r.summary.p50Ms).filter(x => x != null);
  return { runs: runResults, combined: summarizeSamples(all),
    runToRunP50VarianceMs2: runP50s.length > 1
      ? summarizeSamples(runP50s).varianceMs2 : null,
    attempted, errors, errorRate: attempted ? errors / attempted : null };
}

// Merge one section into docs/PERFORMANCE-RESULTS.json, preserving the
// other sections. The file always states what the baseline is NOT.
export function writeResultsSection(section, data) {
  let doc = {};
  if (existsSync(RESULTS_PATH)) {
    try { doc = JSON.parse(readFileSync(RESULTS_PATH, 'utf8')); } catch { doc = {}; }
  }
  doc.kind = 'stellar-praesidium/performance-results';
  doc.validation = 'operator-run';
  doc.pilot = 0;
  doc.independentReviewer = 0;
  doc.baselineNote = 'The mapping-only baseline is a SIMULATION of local '
    + 'SDP-shaped record mapping (mapSdpPayment + classifySdpOutcome). '
    + 'It is NOT a measurement of the Stellar Disbursement Platform, '
    + 'claims no SDP weakness, and must never be quoted as SDP performance.';
  doc.methodology = 'docs/PERFORMANCE-METHODOLOGY.md';
  doc.sections = { ...(doc.sections ?? {}), [section]: data };
  doc.updatedAt = new Date().toISOString();
  writeFileSync(RESULTS_PATH, JSON.stringify(doc, null, 2) + '\n');
  return doc;
}

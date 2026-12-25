#!/usr/bin/env node
// Network benchmark — per-request read-only Horizon testnet latency.
//
//   node scripts/benchmark-network.mjs [--quick] [--write] [--json]
//
// Classification: REAL TESTNET (read-only GETs against Horizon
// testnet; nothing signed or submitted). Latency includes this
// host's internet path and Horizon's indexer — it is NOT Stellar
// ledger finality and NOT end-to-end payment latency. If the network
// is unreachable the status is UNVERIFIED_NETWORK with the error and
// zero fabricated samples (failures are counted, never timed as
// successes).
import { benchEnvironment, runRepeated, writeResultsSection } from './benchmark-lib.mjs';

export const HORIZON_TESTNET = 'https://horizon-testnet.stellar.org';
// S1 happy-path hash from docs/TESTNET-EVIDENCE.json (real testnet tx,
// ledger 6418737) — read back, never re-submitted.
export const KNOWN_TX_HASH = '01352c1cbae2ec1ffbb11472a2f69eff4695032512323bc49c2e86d924fa3133';

export async function runNetworkBenchmark({ quick = false, fetchFn = fetch,
  baseUrl = HORIZON_TESTNET, timeoutMs = 8000 } = {}) {
  const get = async path => {
    const r = await fetchFn(`${baseUrl}${path}`,
      { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${path}`);
    await r.text();
  };
  const runs = quick ? 2 : 3, perRun = quick ? 5 : 10;
  const workloads = [];
  for (const w of [
    { name: 'horizon_root', unit: 'one GET / (Horizon testnet root)', path: '/' },
    { name: 'horizon_tx_readback', unit: 'one GET /transactions/<known S1 hash> (ledger proof read-back)',
      path: `/transactions/${KNOWN_TX_HASH}` },
  ]) {
    const r = await runRepeated({ runs, perRun, warmup: 1, fn: () => get(w.path) });
    workloads.push({ name: w.name, unit: w.unit, ...r });
  }
  const anySamples = workloads.some(w => w.combined.count > 0);
  return { classification: 'REAL TESTNET', validation: 'operator-run',
    status: anySamples ? 'MEASURED' : 'UNVERIFIED_NETWORK',
    ...(anySamples ? {} : { reason: 'no successful Horizon response; zero samples fabricated, outcome stays UNVERIFIED' }),
    environment: benchEnvironment(), horizon: baseUrl,
    method: `per-request timing of read-only GETs, ${runs} repeated runs x ${perRun} requests, ${timeoutMs}ms timeout, raw samples published, failures counted as errors`,
    limits: 'internet path + Horizon indexer latency from this host; not Stellar finality, not submission latency, not production capacity',
    workloads };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const data = await runNetworkBenchmark({ quick: process.argv.includes('--quick') });
  if (process.argv.includes('--write')) writeResultsSection('network', data);
  if (process.argv.includes('--json')) console.log(JSON.stringify(data, null, 2));
  else {
    console.log(`network benchmark: ${data.status} [${data.classification}] ${data.horizon}`);
    for (const w of data.workloads)
      console.log(`${w.name}: p50=${w.combined.p50Ms}ms p95=${w.combined.p95Ms}ms p99=${w.combined.p99Ms}ms errors=${w.errors}/${w.attempted}`);
  }
}

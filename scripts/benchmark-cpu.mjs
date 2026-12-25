#!/usr/bin/env node
// CPU benchmark — per-request latency of the local decision paths.
//
//   node scripts/benchmark-cpu.mjs [--quick] [--write] [--json]
//
// Classification: LOCAL INTEGRATION (real engines, one host, no
// network, no PostgreSQL, no signing). Each request is timed
// individually; raw samples + p50/p95/p99 + variance over repeated
// runs are published (docs/PERFORMANCE-METHODOLOGY.md). The
// mapping-only baseline is a SIMULATION of SDP-shaped record mapping,
// NOT a measurement of SDP itself.
import * as S from '@stellar/stellar-sdk';
import { validateAssurance } from '../src/assurance.mjs';
import { DuplicateGuard, MemoryGuardStore } from '../src/engines/guard.mjs';
import { sealReceipt, verifyReceipt } from '../src/evidence-receipt.mjs';
import { reconcileIndependent, mapSdpPayment, classifySdpOutcome } from '../src/ecosystem.mjs';
import { benchEnvironment, runRepeated, writeResultsSection } from './benchmark-lib.mjs';

const enc = b => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, b & 0xff));
const SRC = enc(41), DST = enc(42), NOW = 1766534400000;

export async function runCpuBenchmark({ quick = false } = {}) {
  const runs = quick ? 2 : 3, perRun = quick ? 30 : 200;
  const acct = { exists: true, sequence: '100', balanceXlm: '1000', subentryCount: 0, balances: {} };
  const input = { sender: SRC, destination: DST, asset: 'XLM', amount: '25',
    memo: 'bench-cpu', networkPassphrase: S.Networks.TESTNET,
    expectedNetwork: 'testnet', feeStroops: 100, sequence: '101',
    timebounds: { minTime: 0, maxTime: NOW / 1000 + 300 }, idempotencyKey: 'bench-cpu-1' };
  const evidence = { fetchedAtMs: NOW, senderAccount: acct, destAccount: acct };
  const guard = new DuplicateGuard(new MemoryGuardStore());
  let seq = 0;
  const receiptInput = { paymentId: 'bench-cpu-1', sender: SRC, destination: DST,
    asset: 'XLM', amount: '25', memo: 'bench-cpu', idempotencyKey: 'bench-cpu-1',
    preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
    status: 'UNKNOWN', transactionHash: null, operationIndex: null, ledger: null,
    ledgerVerificationResult: 'not_proven', recoveryActions: [],
    reconciliationResult: 'unknown_not_submitted', issuedAtMs: NOW,
    evidenceFetchedAtMs: NOW, evidenceFreshnessMs: 600000 };
  const intents = Array.from({ length: 100 }, (_, i) => ({
    paymentIdentity: `pay-${i}`, destination: DST, asset: 'XLM', amount: '10' }));
  const ledger = Array.from({ length: 50 }, (_, i) => ({
    paymentIdentity: `pay-${i}`, status: 'SETTLED', successful: true,
    destination: DST, asset: 'XLM', amount: '10', txHash: 'ab'.repeat(32),
    ledger: 123456, operationIndex: 0 }));
  const sdpRecord = { id: 'pay-1', amount: '10.0000000',
    asset: { code: 'XLM', issuer: '' }, status: 'SUCCESS',
    stellar_transaction_id: 'ab'.repeat(32),
    receiver_wallet: { stellar_address: DST } };

  const workloads = [
    { name: 'validate_assurance', unit: 'one pre-signing verdict (VALIDATE)',
      fn: () => validateAssurance(input, evidence, { nowMs: NOW }).verdict },
    { name: 'duplicate_guard_reserve', unit: 'one exactly-once reservation (PROTECT, fresh key, accept path)',
      fn: () => guard.reserve({ sender: SRC, destination: DST, asset: 'XLM',
        amount: '25', memo: 'bench', idempotencyKey: `bench-cpu-${seq++}` }, 'bench').reserved },
    { name: 'receipt_seal_verify', unit: 'one receipt seal + verify (VERIFY)',
      fn: () => verifyReceipt(sealReceipt(receiptInput)).ok },
    { name: 'reconcile_100_intents', unit: 'one reconciliation of 100 intents vs 50 ledger rows (RECOVER/VERIFY)',
      fn: () => reconcileIndependent(intents, ledger).rows.length },
    { name: 'baseline_mapping_only_simulation',
      unit: 'one SDP-shaped record map + classify (SIMULATION baseline; NOT SDP, no SDP weakness claimed)',
      fn: () => classifySdpOutcome(mapSdpPayment(sdpRecord)).outcome },
  ];
  const results = [];
  for (const w of workloads) {
    const r = await runRepeated({ runs, perRun, warmup: 10, fn: w.fn });
    results.push({ name: w.name, unit: w.unit, ...r });
  }
  return { classification: 'LOCAL INTEGRATION', validation: 'operator-run',
    environment: benchEnvironment(),
    method: `per-request performance.now() timing, warmup 10 discarded, ${runs} repeated runs x ${perRun} requests, nearest-rank p50/p95/p99, population variance, raw samples published`,
    limits: 'local decision cost on the recorded environment only; not production capacity, not end-to-end payment latency, no Horizon/PostgreSQL/signing included',
    workloads: results };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const quick = process.argv.includes('--quick');
  const data = await runCpuBenchmark({ quick });
  if (process.argv.includes('--write')) writeResultsSection('cpu', data);
  if (process.argv.includes('--json')) console.log(JSON.stringify(data, null, 2));
  else for (const w of data.workloads)
    console.log(`${w.name}: p50=${w.combined.p50Ms}ms p95=${w.combined.p95Ms}ms p99=${w.combined.p99Ms}ms var=${w.combined.varianceMs2} errors=${w.errors}/${w.attempted} [${data.classification}]`);
}

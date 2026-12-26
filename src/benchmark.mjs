// Benchmarks — local, deterministic fixtures, one command:
//   npm run bench            (full run, prints the table)
//   npm run bench -- --write (also regenerates docs/BENCHMARKS.md)
//   npm run bench:check      (quick run + loose regression ceilings)
//
// Scenarios cover the critical paths, including the P0/P1 surfaces:
// validate/gate verdict, duplicate-guard reserve (same-key race +
// distinct keys), signing gate (reserve + verifyBeforeSigning +
// one-time consume with shared burn registry), Ed25519 signed
// certificate issue/verify, authenticated approval + signed policy
// verify, persistent recovery track/reconcile (file-backed, fsync),
// dual-Horizon corroboration (injected fake fetch — no network),
// REST reserve through the tenant/idempotency handler (in-process,
// no socket), evidence bundle verify, reconciliation, receipt
// seal/verify, recovery planning, and batch analysis. Each scenario
// reports p50 / p95 / p99 latency per iteration (one warmup
// iteration excluded) and throughput, plus the environment it ran
// in (Node, CPU, OS, commit SHA, timestamp).
//
// Honest scope: operator-run, single process, synthetic records,
// in-memory guard store except where a scenario says file-backed,
// no real network/Horizon/PostgreSQL. These numbers describe this
// JS layer on this machine — not production capacity, not an SLO,
// not multi-host behaviour, and not ledger throughput.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { cpus, platform, arch, totalmem, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import * as S from '@stellar/stellar-sdk';
import { DuplicateGuard, MemoryGuardStore, reservePlan }
  from './engines/guard.mjs';
import { reconcile } from './engines/reconciler.mjs';
import { analyzeBatch } from './batch.mjs';
import { recoveryPlan, buildUnsigned, verifyBeforeSigning }
  from './engines/planner.mjs';
import { sealReceipt, verifyReceipt } from './evidence-receipt.mjs';
import { validateAssurance } from './assurance.mjs';
import { generateOperatorKeyPair, issueSignedCertificate,
  verifySignedCertificate, issueApproval, verifyApproval,
  signPolicy, verifySignedPolicy, policyDigestOf }
  from './operator-auth.mjs';
import { consumeSigningAuthorization } from './signing-gate.mjs';
import { FileSigningBurnRegistry, MemorySigningBurnRegistry }
  from './shared-registry.mjs';
import { PersistentRecoveryAutopilot } from './persistent-recovery.mjs';
import { fetchDualLedgerEvidence } from './dual-horizon.mjs';
import { createRestHandler } from './rest.mjs';
import { buildEvidenceBundle, verifyEvidence } from './verifier.mjs';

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
    p50Ms: +median.toFixed(3),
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
  // One warmup iteration (JIT, module caches) is run and discarded
  // so p50/p95/p99 describe steady state, not first-call cost.
  await fn(-1);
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
    ? { concurrent: 3, r1000: 3, r5000: 2, receipt: 2, recovery: 2, batch: 2,
        critical: 3 }
    : { concurrent: 20, r1000: 20, r5000: 10, receipt: 10, recovery: 10, batch: 5,
        critical: 20 };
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

  // ---- Critical paths incl. P0/P1 surfaces (25 Dec 2026) ----
  // Fixtures are synthetic and labelled per scenario; the operator
  // keypair below is generated in-process for the run and discarded
  // (never written to disk, never a production key).
  const NOW = 1_800_000_000_000;
  const DST = address(2);
  const acctEv = { exists: true, sequence: '100', balanceXlm: '1000',
    subentryCount: 1, balances: {} };
  // Validate/gate verdict: 1,000 deterministic GO validations.
  {
    const input = { sender: SENDER, destination: DST, asset: 'XLM',
      amount: '10', memo: 'bench', networkPassphrase: S.Networks.TESTNET,
      expectedNetwork: 'testnet', feeStroops: 100, sequence: '101',
      timebounds: { minTime: 0, maxTime: NOW / 1000 + 300 },
      idempotencyKey: 'bench-validate' };
    const evidence = { fetchedAtMs: NOW, senderAccount: acctEv,
      destAccount: acctEv };
    const { samples, last } = await timeIterations(reps.critical, () => {
      let go = 0;
      for (let i = 0; i < 1000; i++)
        if (validateAssurance(input, evidence, { nowMs: NOW })
          .verdict === 'GO') go++;
      return go;
    });
    scenarios.push({ name: 'validate_assurance_1000', records: 1000,
      ...summarize(samples, 1000), verified: last,
      note: 'deterministic GO verdicts from fixture evidence; no network' });
  }
  const kp = generateOperatorKeyPair();
  // P0 signed certificate: Ed25519 issue + independent verify.
  {
    const { samples, last } = await timeIterations(reps.critical, () => {
      let ok = 0;
      for (let i = 0; i < 200; i++) {
        const cert = issueSignedCertificate(
          { txHash: 'a'.repeat(64), network: 'testnet', ledger: 777,
            reservationId: `bench-${i}`, asset: 'XLM', amount: '10',
            destination: DST, status: 'SETTLEMENT_VERIFIED',
            evidenceHash: 'b'.repeat(64), verifiedAtMs: NOW },
          { signer: { issuerId: 'bench-operator',
              privateKey: kp.privateKeyPem } });
        if (verifySignedCertificate(cert,
          { trustedIssuers: { 'bench-operator': kp.publicKeyHex },
            nowMs: NOW }).result === 'VERIFIED') ok++;
      }
      return ok;
    });
    scenarios.push({ name: 'signed_certificate_issue_verify_200',
      records: 200, ...summarize(samples, 200), verified: last,
      note: 'Ed25519 sign + pinned-issuer verify per certificate (P0)' });
  }
  // P0 authenticated approval + signed policy: issue + verify both.
  {
    const policy = { maxAmount: '100', assets: ['XLM'] };
    const digest = policyDigestOf(policy);
    const { samples, last } = await timeIterations(reps.critical, (iter) => {
      let ok = 0;
      for (let i = 0; i < 200; i++) {
        const approval = issueApproval(
          { approverId: 'alice', subjectFingerprint: 'f'.repeat(64),
            policyDigest: digest, issuedAtMs: NOW,
            expiresAtMs: NOW + 60000, nonce: `bench-${iter}-${i}` },
          { privateKey: kp.privateKeyPem });
        const signed = signPolicy(policy,
          { signerId: 'alice', privateKey: kp.privateKeyPem,
            issuedAtMs: NOW });
        if (verifyApproval(approval,
              { trustedApprovers: { alice: kp.publicKeyHex },
                subjectFingerprint: 'f'.repeat(64),
                policyDigest: digest, nowMs: NOW }).ok
            && verifySignedPolicy(signed,
              { trustedPolicySigners: { alice: kp.publicKeyHex },
                nowMs: NOW }).ok) ok++;
      }
      return ok;
    });
    scenarios.push({ name: 'approval_policy_issue_verify_200',
      records: 200, ...summarize(samples, 200), verified: last,
      note: 'Ed25519 approval + signed policy, both verified (P0)' });
  }
  // Signing gate: build unsigned XDR + reserve + verifyBeforeSigning
  // + one-time consume against the shared burn registry interface.
  let benchSeq = 900000;
  const mkPlan = () => {
    const seq = String(benchSeq += 10);
    return { memo: 'salary', networkPassphrase: S.Networks.PUBLIC,
      steps: [{ step: 1, action: 'sender_reissues_payments',
        signer: SENDER, sequenceUsed: seq,
        xdr: buildUnsigned({ source: SENDER, sequence: seq,
          memo: 'salary', networkPassphrase: S.Networks.PUBLIC,
          operations: [S.Operation.payment({ destination: DST,
            asset: S.Asset.native(), amount: '5' })] }),
        payments: [{ destination: DST, asset: 'XLM', amount: '5',
          memo: 'salary', sender: SENDER,
          idempotencyKey: `bench-gate-${seq}` }] }] };
  };
  const gateStates = {
    [SENDER]: { exists: true, xlm: 100, balances: {}, trustlines: {},
      subentryCount: 1 },
    [DST]: { exists: true, xlm: 10, balances: {}, trustlines: {},
      subentryCount: 1 } };
  {
    const burn = new MemorySigningBurnRegistry();
    const { samples, last } = await timeIterations(reps.critical, () => {
      let ok = 0;
      for (let i = 0; i < 50; i++) {
        const plan = mkPlan();
        const guard = new DuplicateGuard(new MemoryGuardStore());
        const res = reservePlan(plan, guard, 'bench');
        const gate = verifyBeforeSigning(plan, { guard,
          reservationIds: res.reservationIds,
          currentSequences: { [SENDER]: plan.steps[0].sequenceUsed },
          states: gateStates });
        if (gate.ok && consumeSigningAuthorization(gate,
          { xdr: plan.steps[0].xdr, burnRegistry: burn }).ok) ok++;
      }
      return ok;
    });
    scenarios.push({ name: 'signing_gate_reserve_verify_consume_50',
      records: 50, ...summarize(samples, 50), verified: last,
      note: 'unsigned XDR build + reserve + final gate + one-time consume (in-memory burn registry)' });
  }
  const benchDir = mkdtempSync(join(tmpdir(), 'praesidium-bench-'));
  try {
    // P1 shared signing-burn registry, file-backed (lock + fsync).
    {
      let run = 0;
      const { samples, last } = await timeIterations(reps.critical, () => {
        const registry = new FileSigningBurnRegistry(
          { file: join(benchDir, `burn-${run++}.json`) });
        let ok = 0;
        for (let i = 0; i < 100; i++)
          if (registry.burn(`bench|${i}`)) ok++;
        return ok;
      });
      scenarios.push({ name: 'shared_burn_registry_file_100',
        records: 100, ...summarize(samples, 100), verified: last,
        note: 'cross-process file burn registry: lock + atomic write + fsync per burn (P1)' });
    }
    // P0 persistent recovery: track 50 UNKNOWN + reconcile all from
    // injected ledger lookup, every mutation fsynced to disk.
    {
      let run = 0;
      const { samples, last } = await timeIterations(reps.critical,
        async () => {
          const autopilot = new PersistentRecoveryAutopilot(
            { file: join(benchDir, `autopilot-${run++}.json`),
              lookup: async () => ({ successful: true }) });
          for (let i = 0; i < 50; i++)
            autopilot.track(`case-${i}`, { hash: `hash-${i}` });
          const results = await autopilot.resumeAll();
          return results.filter(r => r.state === 'CONFIRMED').length;
        });
      scenarios.push({ name: 'persistent_recovery_track_reconcile_50',
        records: 50, ...summarize(samples, 50), verified: last,
        note: 'file-backed autopilot, hash-chained audit, fsync per mutation; lookup injected, no network (P0)' });
    }
  } finally {
    rmSync(benchDir, { recursive: true, force: true });
  }
  // P1 dual-Horizon corroboration with injected fake fetch (the
  // agreement logic only; real Horizon latency is not measured).
  {
    const hash = 'a'.repeat(64);
    const tx = { hash, successful: true, ledger: 777,
      source_account: SENDER, memo: 'm1', memo_type: 'text',
      operation_count: 1,
      created_at: new Date(NOW - 60000).toISOString() };
    const op = { type: 'payment', source_account: SENDER, to: DST,
      asset_type: 'native', amount: '10.0000000' };
    const fakeFetch = async url => ({ ok: true, status: 200,
      json: async () => url.includes('/operations')
        ? { _embedded: { records: [op] }, _links: {} } : tx });
    const sources = [
      { name: 'horizon-a', baseUrl: 'https://horizon-a.example',
        fetchFn: fakeFetch },
      { name: 'horizon-b', baseUrl: 'https://horizon-b.example',
        fetchFn: fakeFetch }];
    const { samples, last } = await timeIterations(reps.critical,
      async () => {
        let ok = 0;
        for (let i = 0; i < 100; i++) {
          const r = await fetchDualLedgerEvidence(hash,
            { network: 'testnet', nowMs: NOW, sources });
          if (r.ok && r.label === 'DUAL_SOURCE_AGREE') ok++;
        }
        return ok;
      });
    scenarios.push({ name: 'dual_horizon_corroborate_100', records: 100,
      ...summarize(samples, 100), verified: last,
      note: 'two-source agreement logic with injected fake fetch; no network, Horizon latency excluded (P1)' });
  }
  // REST reserve through the tenant + idempotency handler, in-process
  // (handler cost only; HTTP transport excluded and labelled).
  {
    const plans = Array.from({ length: 100 * (reps.critical + 1) },
      () => mkPlan());
    let offset = 0;
    const { samples, last } = await timeIterations(reps.critical,
      async () => {
        const handle = createRestHandler(
          { tenants: { alpha: { apiKey: 'bench-alpha-key' } },
            tenantRateLimit: false });
        let ok = 0;
        for (let i = 0; i < 100; i++) {
          const r = await handle({ method: 'POST', path: '/v1/reserve',
            headers: { authorization: 'Bearer bench-alpha-key',
              'idempotency-key': `bench-rest-${offset}` },
            body: { plan: plans[offset++] } });
          if (r.status === 200) ok++;
        }
        return ok;
      });
    scenarios.push({ name: 'rest_reserve_tenant_idempotent_100',
      records: 100, ...summarize(samples, 100), verified: last,
      note: 'tenant auth + idempotency + reserve via handler in-process; HTTP transport excluded (P1)' });
  }
  // Evidence verify: 100-receipt hash-chained bundle, verified 10x.
  {
    const receipts = Array.from({ length: 100 }, (_, i) => sealReceipt(
      { paymentId: `bench-${i}`, sender: SENDER, destination: DST,
        asset: 'XLM', amount: '10', memo: 'bench',
        idempotencyKey: `bench-${i}`, preflightVerdict: 'GO',
        finalGateResult: 'READY FOR HUMAN SIGNING', status: 'UNKNOWN',
        transactionHash: null, operationIndex: null, ledger: null,
        ledgerVerificationResult: 'not_proven', recoveryActions: [],
        reconciliationResult: 'missing', issuedAtMs: NOW,
        evidenceFetchedAtMs: NOW, evidenceFreshnessMs: 60000 }));
    const bundle = buildEvidenceBundle(receipts,
      { network: 'testnet', exportedAtMs: NOW });
    const { samples, last } = await timeIterations(reps.critical, () => {
      let verified = 0;
      for (let i = 0; i < 10; i++)
        if (verifyEvidence(bundle, { network: 'testnet', nowMs: NOW, expectedHead: bundle.headDigest })
          .status === 'VERIFIED') verified += 100;
      return verified;
    });
    scenarios.push({ name: 'evidence_bundle_verify_100x10', records: 1000,
      ...summarize(samples, 1000), verified: last,
      note: 'standalone verifier over 100-receipt bundle x10; records = receipt verifications' });
  }

  let commit = 'unknown';
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'],
      { encoding: 'utf8' }).trim();
  } catch { /* tarball / no git: labelled unknown, never invented */ }
  return {
    generatedAt: new Date().toISOString(),
    quick,
    environment: {
      node: process.version, platform: platform(), arch: arch(),
      osRelease: release(),
      cpu: cpus()[0]?.model ?? 'unknown', cpuCount: cpus().length,
      totalMemoryGiB: +(totalmem() / 1024 ** 3).toFixed(1),
      commit,
    },
    scope: 'Operator-run, single process, synthetic deterministic fixtures, in-memory guard store except file-backed scenarios labelled as such, no real network/Horizon/PostgreSQL (dual-Horizon uses injected fake fetch; REST is handler-only, no socket). JS-layer numbers on this machine only — not production capacity, not an SLO, not multi-host behaviour.',
    scenarios,
  };
}

// Loose regression ceilings (p95 ms per iteration, full-size
// scenarios): roughly an order of magnitude above observed local
// p95, so shared-runner variance does not flake CI, while a gross
// algorithmic regression (e.g. accidental O(n^2)) still trips.
// These are smoke ceilings, not performance targets or SLOs.
export const BENCH_P95_CEILINGS_MS = Object.freeze({
  concurrent_reserve_same_key: 500,
  concurrent_reserve_distinct_keys: 1000,
  reconcile_1000: 2000,
  reconcile_5000: 10000,
  receipt_batch_seal_verify: 5000,
  recovery_plan_1000_payments: 10000,
  analyze_batch_5000: 10000,
  validate_assurance_1000: 2000,
  signed_certificate_issue_verify_200: 5000,
  approval_policy_issue_verify_200: 5000,
  signing_gate_reserve_verify_consume_50: 5000,
  shared_burn_registry_file_100: 5000,
  persistent_recovery_track_reconcile_50: 5000,
  dual_horizon_corroborate_100: 2000,
  rest_reserve_tenant_idempotent_100: 5000,
  evidence_bundle_verify_100x10: 5000,
});

export function checkBenchmarks(result) {
  const failures = [];
  for (const s of result.scenarios) {
    const ceiling = BENCH_P95_CEILINGS_MS[s.name];
    if (ceiling != null && s.p95Ms > ceiling)
      failures.push(`${s.name}: p95 ${s.p95Ms}ms > loose ceiling ${ceiling}ms`);
    // Correctness checks ride along: a fast wrong answer fails too.
    if (s.name === 'concurrent_reserve_same_key' && s.winners !== 1)
      failures.push(`${s.name}: winners=${s.winners}, expected exactly 1`);
    if (s.verified != null && s.verified !== s.records)
      failures.push(`${s.name}: verified=${s.verified}, expected ${s.records}`);
  }
  return { ok: failures.length === 0, failures };
}

export function formatBenchmarkMarkdown(result) {
  const e = result.environment;
  const lines = [
    '# Benchmarks — Stellar Praesidium (JS layer, critical paths)',
    '',
    '<!-- docs-consistency: v1',
    'status: current',
    `commit: ${e.commit}`,
    `timestamp: ${result.generatedAt}`,
    'reproduction: npm run bench -- --write',
    'result: p50/p95/p99 + throughput table in body from run at stated timestamp (operator-run)',
    'validation: operator-run',
    '-->',
    '',
    `Generated: ${result.generatedAt} · \`npm run bench -- --write\``,
    '(equivalently `node bin/praesidium.mjs benchmark --write`).',
    'Operator-run on the machine below; pilot 0, independent',
    'reviewer 0. Regenerate rather than quoting stale numbers.',
    '',
    '## Environment',
    '',
    `- Node: ${e.node}`,
    `- Platform: ${e.platform} / ${e.arch} (OS release ${e.osRelease})`,
    `- CPU: ${e.cpu} (${e.cpuCount} cores visible)`,
    `- Memory: ${e.totalMemoryGiB} GiB total`,
    `- Commit: ${e.commit} (HEAD at run time)`,
    `- Timestamp: ${result.generatedAt}`,
    '',
    '## Scope (honest limits)',
    '',
    result.scope,
    'Latency is per iteration (one full scenario run of `Records`',
    'records, one warmup iteration excluded); throughput is',
    'records/sec derived from the p50 latency. The Check column is',
    'the correctness assertion that ran with the timing (winners /',
    'verified count) — a fast wrong answer would show here.',
    '`npm run bench:check` re-runs quick mode against loose p95',
    'regression ceilings (order-of-magnitude smoke bounds, not SLOs);',
    'it runs in the manual/weekly Performance workflow, never as a',
    'gate on the main CI, so runner variance cannot redden pushes.',
    ...(result.quick
      ? ['Quick mode shrinks some batch sizes; the Records column is',
         'authoritative, scenario names keep their full-size labels.']
      : []),
    '',
    '## Results',
    '',
    '| Scenario | Records | Iterations | p50 (ms) | p95 (ms) | p99 (ms) | Throughput (records/s) | Check |',
    '|---|---:|---:|---:|---:|---:|---:|---|',
  ];
  for (const s of result.scenarios) {
    const check = s.winners != null ? `${s.winners} winner(s)`
      : s.verified != null ? `${s.verified} verified`
      : s.steps != null ? `${s.steps} steps`
      : s.summary ? Object.entries(s.summary).map(([k, v]) => `${k}=${v}`).join(', ')
      : '';
    lines.push(`| ${s.name} | ${s.records} | ${s.iterations} | ${s.p50Ms} | ${s.p95Ms} | ${s.p99Ms} | ${s.throughputPerSec} | ${check} |`);
  }
  lines.push('', '## Notes', '');
  for (const s of result.scenarios) lines.push(`- ${s.name}: ${s.note}`);
  lines.push('');
  return lines.join('\n');
}

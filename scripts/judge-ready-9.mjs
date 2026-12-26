// Judge-Ready 9.0 consolidation (2026-12-26). Honest self-validation:
// concurrency ladder, structured failure simulation (incl. backup/restore
// and simulated disk-full fail-closed), and resource benchmark with
// p50/p95/p99 + CPU/memory. Local evidence only — not production SLOs,
// not independent validation, not a customer pilot.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { DuplicateGuard } from '../src/engines/guard.mjs';
import { CrossSystemIdempotencyGuard, normalizePaymentInstruction }
  from '../src/ecosystem.mjs';
import { SqliteChainStore } from '../src/hashchain-store.mjs';

const mk = id => normalizePaymentInstruction({
  externalSystem: 'marketplace', externalId: id, sender: 'GSENDER',
  destination: 'GSELLER', asset: 'USDC:GISSUER', amount: '25',
  network: 'testnet', initiatedBy: 'initiator-1' });
const pct = (sorted, q) => sorted[Math.min(sorted.length - 1,
  Math.floor(q * sorted.length))];
const hash = o => createHash('sha256').update(JSON.stringify(o)).digest('hex');

export async function concurrencyLadder(levels = [1, 8, 32, 100, 200]) {
  const rows = [];
  for (const n of levels) {
    const guard = new CrossSystemIdempotencyGuard(new DuplicateGuard());
    const ins = mk(`ladder-${n}`);
    const results = await Promise.all(Array.from({ length: n }, async () => {
      await new Promise(r => setImmediate(r));
      return guard.reserveInstruction(ins);
    }));
    const winners = results.filter(r => r.reserved).length;
    rows.push({ clients: n, winners, duplicatesRejected: n - winners,
      pass: winners === 1 });
  }
  return rows;
}

// Full-record restore verification: every record, transaction count and
// hash-chain must match the acknowledged originals. Returns computed
// metrics only — a tampered/truncated restore yields pass=false.
export function verifyRestoredRecords(expected, restoredStore) {
  const actual = restoredStore.all();
  const v = restoredStore.verify({ expectedLength: expected.length,
    expectedHead: expected.length ? expected[expected.length - 1].hash : null });
  const recordMismatches = [];
  for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
    const norm = e => e == null ? null : JSON.stringify(
      [e.index, e.prevHash, e.hash, e.type, e.payload, e.atMs, e.expiresAtMs ?? null]);
    if (norm(expected[i]) !== norm(actual[i]))
      recordMismatches.push(i);
  }
  const txIds = actual.map(e => e.payload?.txId).filter(Boolean);
  const duplicateSettlements = txIds.length - new Set(txIds).size;
  const present = new Set(txIds);
  const lostAcknowledgedWrites = expected
    .map(e => e.payload?.txId).filter(id => id && !present.has(id)).length;
  return { pass: v.ok === true && recordMismatches.length === 0
      && actual.length === expected.length
      && duplicateSettlements === 0 && lostAcknowledgedWrites === 0,
    verifyOk: v.ok === true, verifyErrors: v.errors ?? [],
    expectedRecords: expected.length, actualRecords: actual.length,
    transactionCount: txIds.length, recordMismatches,
    duplicateSettlements, lostAcknowledgedWrites,
    head: restoredStore.head().hash };
}

export function failureSimulation() {
  const scenarios = [];
  // Every scenario MUST supply pass + metrics computed from actual results;
  // no manual PASS, no default-zero metrics.
  const record = (name, environment, injected, expected, actual, computed) => {
    if (typeof computed?.pass !== 'boolean'
      || !Number.isInteger(computed.duplicateSettlements)
      || !Number.isInteger(computed.lostAcknowledgedWrites))
      throw new Error(`scenario ${name}: pass/metrics must be computed from actual results`);
    const s = { name, environment, injectedFailure: injected, expected, actual, ...computed };
    s.evidenceHash = hash(s); scenarios.push(s); return s;
  };
  const dir = mkdtempSync(join(tmpdir(), 'praesidium-jr9-'));
  const dbPath = join(dir, 'chain.db');
  const store = new SqliteChainStore(dbPath);
  const acknowledged = [];
  for (let i = 0; i < 5; i++)
    acknowledged.push(store.append('settlement',
      { txId: `tx-${i}`, amount: '25', destination: 'GSELLER' }, 1000 + i));
  const headBefore = store.head().hash; store.close();
  // Backup / restore (in-process, SQLite file copy).
  const backupPath = join(dir, 'chain-backup.db');
  copyFileSync(dbPath, backupPath);
  const restored = new SqliteChainStore(backupPath);
  const rv = verifyRestoredRecords(acknowledged, restored);
  restored.close();
  record('backup-restore', 'in-process (SQLite file copy)',
    'primary store replaced by backup copy',
    'all records, transaction count and hash-chain identical to acknowledged originals',
    `records=${rv.actualRecords}/${rv.expectedRecords} tx=${rv.transactionCount} verifyOk=${rv.verifyOk} mismatches=${rv.recordMismatches.length} headMatch=${rv.head === headBefore}`,
    { ...rv, pass: rv.pass && rv.head === headBefore });
  // Simulated disk-full / store outage: reservation must fail closed.
  const broken = new CrossSystemIdempotencyGuard({
    reserve() { throw new Error('ENOSPC: no space left on device (simulated)'); } });
  const r = broken.reserveInstruction(mk('disk-full'));
  record('disk-full-simulated', 'simulation (injected ENOSPC throw)',
    'durable store throws ENOSPC (simulated)',
    'fail closed, nothing reserved',
    `reserved=${r.reserved} outcome=${r.outcome}`,
    { pass: r.reserved === false && r.outcome === 'store_unavailable',
      duplicateSettlements: r.reserved ? 1 : 0,
      lostAcknowledgedWrites: 0 });
  // Crash/restart: a real child process appends acknowledged records then
  // is SIGKILLed without close(); the parent reopens and asserts every
  // acknowledged record, count and hash-chain from actual store contents.
  const crashPath = join(dir, 'crash.db');
  const ackPath = join(dir, 'crash-ack.json');
  const childCode = `
    import { SqliteChainStore } from ${JSON.stringify(new URL('../src/hashchain-store.mjs', import.meta.url).href)};
    import { writeFileSync } from 'node:fs';
    const store = new SqliteChainStore(process.argv[1]);
    const acked = [];
    for (let i = 0; i < 4; i++)
      acked.push(store.append('settlement',
        { txId: 'crash-tx-' + i, amount: '10', destination: 'GSELLER' }, 2000 + i));
    writeFileSync(process.argv[2], JSON.stringify(acked));
    process.kill(process.pid, 'SIGKILL');`;
  const child = spawnSync(process.execPath,
    ['--input-type=module', '-e', childCode, crashPath, ackPath],
    { encoding: 'utf8' });
  const acked = JSON.parse(readFileSync(ackPath, 'utf8'));
  const reopened = new SqliteChainStore(crashPath);
  const cv = verifyRestoredRecords(acked, reopened);
  reopened.close();
  record('crash-restart-reopen', 'in-process (child SIGKILL, SQLite reopen)',
    'writer process SIGKILLed after acknowledged appends, store reopened',
    'every acknowledged record survives; count and hash-chain verify',
    `childSignal=${child.signal} records=${cv.actualRecords}/${cv.expectedRecords} tx=${cv.transactionCount} verifyOk=${cv.verifyOk} mismatches=${cv.recordMismatches.length}`,
    { ...cv, pass: child.signal === 'SIGKILL' && cv.pass });
  return scenarios;
}

export function benchmark(iterations = 2000) {
  const guard = new CrossSystemIdempotencyGuard(new DuplicateGuard());
  for (let i = 0; i < 200; i++) guard.reserveInstruction(mk(`warm-${i}`));
  const cpu0 = process.cpuUsage(); const rss0 = process.memoryUsage().rss;
  const samples = [];
  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) {
    const s = performance.now();
    guard.reserveInstruction(mk(`bench-${i}`));
    samples.push(performance.now() - s);
  }
  const wallMs = performance.now() - t0;
  const cpu = process.cpuUsage(cpu0);
  samples.sort((a, b) => a - b);
  return { iterations, operation: 'idempotent reservation (in-process guard)',
    p50Ms: +pct(samples, 0.5).toFixed(4), p95Ms: +pct(samples, 0.95).toFixed(4),
    p99Ms: +pct(samples, 0.99).toFixed(4),
    throughputPerSec: Math.round(iterations / (wallMs / 1000)),
    cpuUserMs: +(cpu.user / 1000).toFixed(1),
    cpuSystemMs: +(cpu.system / 1000).toFixed(1),
    rssDeltaMiB: +((process.memoryUsage().rss - rss0) / 1048576).toFixed(2),
    note: 'Local benchmark, single VM; not a production SLO.' };
}

export async function runJudgeReady9() {
  const concurrency = await concurrencyLadder();
  const failures = failureSimulation();
  const bench = benchmark();
  const pass = concurrency.every(r => r.pass) && failures.every(s => s.pass);
  return { generatedAt: new Date().toISOString(),
    classification: 'AUTHOR-RUN SELF-VALIDATION (not independent, not pilot)',
    concurrency, failures, benchmark: bench, pass };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runJudgeReady9();
  if (process.argv.includes('--write')) {
    writeFileSync(new URL('../docs/JUDGE-READY-9-RESULTS.json', import.meta.url),
      JSON.stringify(result, null, 2) + '\n');
  }
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.pass ? 0 : 1);
}

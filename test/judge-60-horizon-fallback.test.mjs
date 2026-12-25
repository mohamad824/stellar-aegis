// Judge 60-second path + Horizon timeout/fallback regression tests.
// A slow Horizon must never hang the judge path, never substitute
// data, and never be labelled fresh/PASS: it degrades to
// HORIZON_UNAVAILABLE_STALE / UNKNOWN. All fetchers here are local
// fakes (hanging, erroring, OK) — no external network is contacted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fetchWithTimeout, probeHorizon, fetchAccountEvidence,
  HORIZON_UNAVAILABLE_LABEL } from '../src/horizon.mjs';
import { detectTx } from '../src/engines/detector.mjs';
import { fetchLedgerEvidence } from '../src/engines/settlement.mjs';
import { runJudge60, JUDGE_BUDGET_MS, JUDGE60_OPENING }
  from '../scripts/judge-60.mjs';

const hanging = () => new Promise(() => {}); // ignores AbortSignal
const HASH = 'ab'.repeat(32);

test('fetchWithTimeout stops waiting on a signal-ignoring hanging fetch', async () => {
  const t0 = performance.now();
  await assert.rejects(
    fetchWithTimeout(hanging, 'https://horizon.invalid/', { timeoutMs: 60 }),
    e => e.name === 'TimeoutError' && e.code === 'horizon_timeout'
      && /HORIZON_UNAVAILABLE_STALE/.test(e.message));
  assert.ok(performance.now() - t0 < 2000, 'deadline enforced promptly');
});

test('probeHorizon: hanging/error Horizon -> unavailable/stale, no data; OK -> fresh', async () => {
  const slow = await probeHorizon({ fetchFn: hanging, timeoutMs: 60 });
  assert.equal(slow.status, 'unavailable');
  assert.equal(slow.label, HORIZON_UNAVAILABLE_LABEL);
  assert.equal(slow.fresh, false);
  assert.equal(slow.stale, true);
  assert.equal(slow.outcome, 'horizon_timeout');
  assert.match(slow.detail, /no data substituted/);

  const down = await probeHorizon({
    fetchFn: async () => ({ ok: false, status: 503 }), timeoutMs: 1000 });
  assert.equal(down.status, 'unavailable');
  assert.equal(down.label, HORIZON_UNAVAILABLE_LABEL);
  assert.equal(down.httpStatus, 503);

  const fresh = await probeHorizon({
    fetchFn: async () => ({ ok: true, status: 200 }), timeoutMs: 1000 });
  assert.equal(fresh.status, 'fresh');
  assert.equal(fresh.label, 'HORIZON_FRESH');
  assert.equal(fresh.stale, false);
  assert.match(fresh.detail, /reachability only/);
});

test('detectTx hanging Horizon -> UNKNOWN unavailable, never safe to retry', async () => {
  const r = await detectTx(HASH, { fetchFn: hanging, timeoutMs: 60 });
  assert.equal(r.state, 'UNKNOWN');
  assert.equal(r.safeToRetry, false);
  assert.equal(r.evidenceStatus, 'unavailable');
  assert.equal(r.label, HORIZON_UNAVAILABLE_LABEL);
  assert.equal(r.outcome, 'horizon_timeout');
  assert.match(r.detail, /DO NOT retry\/reissue/);
});

test('fetchAccountEvidence hanging Horizon -> exists UNKNOWN + stale label', async () => {
  const r = await fetchAccountEvidence('G'.padEnd(56, 'A'), hanging,
    1766534400000, { timeoutMs: 60 });
  assert.equal(r.exists, null);
  assert.equal(r.evidenceStatus, 'unavailable');
  assert.equal(r.label, HORIZON_UNAVAILABLE_LABEL);
  assert.equal(r.stale, true);
  assert.deepEqual(r.balances, []);
});

test('fetchLedgerEvidence hanging fetchFn -> horizon_timeout + stale label, no proof', async () => {
  const r = await fetchLedgerEvidence(HASH,
    { network: 'testnet', fetchFn: hanging, timeoutMs: 60 });
  assert.equal(r.ok, false);
  assert.equal(r.outcome, 'horizon_timeout');
  assert.equal(r.label, HORIZON_UNAVAILABLE_LABEL);
  assert.equal(r.stale, true);
  assert.match(r.detail, /never settle or reissue/);
});

test('judge-60 offline: OK, <60s, no PG/Rust, Horizon labelled not-contacted', async () => {
  const r = await runJudge60({ offline: true });
  assert.equal(r.ok, true);
  assert.equal(r.withinBudget, true);
  assert.ok(r.totalMs < JUDGE_BUDGET_MS, `totalMs ${r.totalMs}`);
  assert.equal(r.requiresPostgres, false);
  assert.equal(r.requiresRust, false);
  assert.deepEqual(r.demo.counts, { PASS: 8, FAIL: 0, UNVERIFIED: 1 });
  assert.equal(r.horizon.label, 'HORIZON_NOT_CONTACTED_OFFLINE');
});

test('judge-60 slow Horizon: probe capped, stale label, run still OK <60s', async () => {
  const t0 = performance.now();
  const r = await runJudge60({ fetchFn: hanging, probeTimeoutMs: 80 });
  assert.equal(r.ok, true);
  assert.equal(r.horizon.status, 'unavailable');
  assert.equal(r.horizon.label, HORIZON_UNAVAILABLE_LABEL);
  assert.ok(performance.now() - t0 < 10000, 'slow Horizon cannot stall judge path');
  assert.ok(r.totalMs < JUDGE_BUDGET_MS);
});

test('judge-60 CLI --offline exits 0 and prints budget + honest labels', () => {
  const run = spawnSync(process.execPath,
    ['scripts/judge-60.mjs', '--offline'],
    { cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 55000 });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /judge 60-second path \(Node only; no PostgreSQL, no Rust/);
  assert.match(run.stdout, /HORIZON_NOT_CONTACTED_OFFLINE/);
  assert.match(run.stdout, /Judge path: OK in .*s \(budget 60s\)/);
  assert.match(run.stdout, /UNVERIFIED is not a pass/);
});

test('README judge path is at the top and package.json exposes npm run judge', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const judgeAt = readme.indexOf('## Judge path — 60 seconds');
  assert.ok(judgeAt > 0 && judgeAt < readme.indexOf('## Why Praesidium exists'),
    'judge path documented before positioning');
  assert.match(readme.slice(judgeAt, judgeAt + 1200), /npm run judge/);
  assert.match(readme.slice(judgeAt, judgeAt + 1200), /HORIZON_UNAVAILABLE_STALE/);
  assert.match(readme.slice(judgeAt, judgeAt + 1200), /No PostgreSQL, no Rust/);
  const pkg = JSON.parse(readFileSync(
    new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts.judge, 'node scripts/judge-60.mjs');
});

test('judge-60 opening: problem -> financial risk -> solution -> benefit', async () => {
  const lines = [];
  const r = await runJudge60({ offline: true, log: l => lines.push(l) });
  assert.equal(r.ok, true);
  const opening = lines.slice(1, 1 + JUDGE60_OPENING.length).join('\n');
  assert.deepEqual(lines.slice(1, 1 + JUDGE60_OPENING.length), JUDGE60_OPENING);
  const at = (re) => { const m = opening.match(re); assert.ok(m, re); return m.index; };
  assert.ok(at(/^Problem:/m) < at(/^Financial risk:/m));
  assert.ok(at(/^Financial risk:/m) < at(/^Solution:/m));
  assert.ok(at(/^Solution:/m) < at(/^Benefit:/m));
  // Financial risk names the real costs; scan numbers stay labelled.
  assert.match(opening, /paid twice/);
  assert.match(opening, /support tickets/);
  assert.match(opening, /audit trail/);
  assert.match(opening, /154, 174 and 205 payout-relevant failures/);
  assert.match(opening, /operator-run daily scan of public mainnet data/i);
  assert.match(opening, /trading failures excluded/);
  assert.match(opening, /not a pilot or customer claim/);
  assert.match(opening, /VALIDATE .*PROTECT .*RECOVER .*VERIFY/);
  assert.match(opening, /never signs or submits/);
  assert.match(opening, /Pilot 0, independent reviewer 0/);
});

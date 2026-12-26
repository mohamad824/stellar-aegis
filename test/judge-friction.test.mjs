// Judge-friction fixes (26 Dec 2026): one-command PostgreSQL,
// Horizon source fallback + stale-cache honesty, guided x402/SDP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fetchLedgerEvidenceWithFallback, createEvidenceCache }
  from '../src/horizon-fallback.mjs';
import { investigateHorizonTransaction } from '../assets/payment-demo.mjs';
import { assessGuidedSetup } from '../src/guided-setup.mjs';

const HASH = 'a'.repeat(64);
const txBody = { hash: HASH, ledger: 123, successful: true,
  source_account: 'G' + 'A'.repeat(55), operation_count: 0 };
const okRes = body => ({ ok: true, status: 200, json: async () => body });
const opsRes = () => okRes({ _embedded: { records: [] }, _links: {} });
const fetchFor = handler => async url => handler(String(url));

test('compose pins the same PostgreSQL digest as CI, loopback only', () => {
  const compose = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8');
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const digest = compose.match(/postgres:17@(sha256:[0-9a-f]{64})/)[1];
  assert.ok(ci.includes(digest), 'compose digest must equal CI digest');
  assert.match(compose, /127\.0\.0\.1:5432:5432/);
  assert.match(compose, /healthcheck/);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts['test:postgres:docker'], 'node scripts/pg-docker.mjs');
  assert.equal(pkg.scripts['setup:guided'], 'node scripts/guided-setup.mjs');
});

test('fallback: primary down, second operator answers, labelled', async () => {
  const fetchFn = fetchFor(url => {
    if (url.includes('horizon-testnet.stellar.org')) throw new Error('down');
    return url.includes('/operations') ? opsRes() : okRes(txBody);
  });
  const r = await fetchLedgerEvidenceWithFallback(HASH, { fetchFn });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'tatum-testnet');
  assert.equal(r.fallbackUsed, true);
  assert.equal(r.singleSource, true);
});

test('fallback: all down + cache = UNVERIFIED_STALE_CACHE, never ok', async () => {
  const cache = createEvidenceCache();
  const up = fetchFor(url => url.includes('/operations') ? opsRes() : okRes(txBody));
  const first = await fetchLedgerEvidenceWithFallback(HASH,
    { fetchFn: up, cache, nowMs: 1000 });
  assert.equal(first.ok, true);
  const down = fetchFor(() => { throw new Error('down'); });
  const r = await fetchLedgerEvidenceWithFallback(HASH,
    { fetchFn: down, cache, nowMs: 61000 });
  assert.equal(r.ok, false);
  assert.equal(r.outcome, 'unverified_stale_cache');
  assert.equal(r.label, 'UNVERIFIED_STALE_CACHE');
  assert.equal(r.cacheAgeMs, 60000);
  assert.match(r.detail, /NOT a fresh verification/);
});

test('fallback: all 404 stays not_found UNVERIFIED; mismatch tries next', async () => {
  const nf = fetchFor(() => ({ ok: false, status: 404, json: async () => ({}) }));
  const r = await fetchLedgerEvidenceWithFallback(HASH, { fetchFn: nf });
  assert.equal(r.ok, false); assert.equal(r.outcome, 'not_found');
  const fetchFn = fetchFor(url => {
    if (url.includes('horizon-testnet.stellar.org'))
      return okRes({ ...txBody, hash: 'b'.repeat(64) });
    return url.includes('/operations') ? opsRes() : okRes(txBody);
  });
  const r2 = await fetchLedgerEvidenceWithFallback(HASH, { fetchFn });
  assert.equal(r2.ok, true); assert.equal(r2.source, 'tatum-testnet');
});

test('dashboard investigation falls back and labels stale cache', async () => {
  const cache = new Map();
  const fetchFn = async url => {
    if (String(url).includes('horizon-testnet.stellar.org')) throw new Error('down');
    return okRes(txBody);
  };
  const r = await investigateHorizonTransaction(HASH, { fetchFn, cache, nowMs: 5000 });
  assert.equal(r.state, 'settled');
  assert.match(r.reason, /fallback source/);
  const down = async () => { throw new Error('down'); };
  const r2 = await investigateHorizonTransaction(HASH,
    { fetchFn: down, cache, nowMs: 65000 });
  assert.equal(r2.state, 'inconclusive');
  assert.equal(r2.label, 'UNVERIFIED_STALE_CACHE');
  assert.match(r2.reason, /not a fresh verification/);
});

test('guided setup: honest readiness, SDP without tenant is NOT RUN', () => {
  const ready = assessGuidedSetup({ nodeMajor: 22, depsInstalled: true,
    horizonReachable: true, facilitatorReachable: true, sdpBaseUrl: null });
  assert.equal(ready.x402Ready, true);
  assert.equal(ready.sdpReady, false);
  assert.match(ready.steps.find(s => s.id === 'sdp-tenant').detail, /NOT RUN/);
  assert.ok(ready.nextCommands.some(c => c.includes('x402:live')));
  const missing = assessGuidedSetup({ nodeMajor: 18, depsInstalled: false,
    horizonReachable: false, facilitatorReachable: null });
  assert.equal(missing.ready, false);
  assert.ok(missing.nextCommands.some(c => c.includes('npm ci')));
});

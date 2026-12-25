// Two-runner chaos transport/verdict units. Regression context:
// real dispatch run 51718280289 — bore.pub:7835 timed out from
// the runner (11 restarts, tunnel never listening, standby
// 600s timeout), and both runner VMs reported the SAME
// image-baked hostname (runnervmdxvd2) and machine-id hash while
// boot_id and egress IP differed (172.182.209.51 vs
// 20.171.16.145). Transport is now cloudflared quick tunnels;
// distinct-VM = boot_id + egress. Rendezvous regression: run
// 51721358419 proved the tunnels work on the runner but
// ACTIONS_RESULTS_URL/ACTIONS_CACHE_URL/ACTIONS_RUNTIME_TOKEN
// are missing from run-step env (actions only), so the cache
// rendezvous failed; rendezvous is now a GitHub API issue
// (deterministic title, seq+1 body update, close+redact).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseQuickTunnelHostname, isDistinctVm, rendezvousIssueTitle,
  rendezvousBackend, formatRendezvousBody, parseRendezvousBody,
  publishRendezvous, fetchRendezvous, pollRendezvous,
  closeRendezvous, verdictFromEvidence, fencingEpochDecision,
  TRANSPORT_CLOUDFLARED,
  TRANSPORT_DIRECT,
} from '../scripts/physical-multihost-chaos.mjs';

test('parseQuickTunnelHostname reads cloudflared banner', () => {
  const banner = [
    '2026-12-25T03:50:34Z INF Requesting new quick Tunnel on ' +
      'trycloudflare.com...',
    '2026-12-25T03:50:36Z INF |  https://brave-otter-1234.' +
      'trycloudflare.com  |',
  ].join('\n');
  assert.equal(parseQuickTunnelHostname(banner),
    'brave-otter-1234.trycloudflare.com');
  assert.equal(parseQuickTunnelHostname('no tunnel here'), null);
  assert.equal(
    parseQuickTunnelHostname('https://example.com/x'), null);
});

test('rendezvous issue title is deterministic run/attempt', () => {
  assert.equal(rendezvousIssueTitle('51721358419', '1'),
    'praesidium-physical-chaos-rendezvous-51721358419-1');
  assert.notEqual(rendezvousIssueTitle('51721358419', '1'),
    rendezvousIssueTitle('51721358419', '2'));
});

test('rendezvous backend: file > github-issue > none', () => {
  assert.equal(rendezvousBackend(
    { PRAESIDIUM_CHAOS_RENDEZVOUS_FILE: '/tmp/x' }), 'file');
  assert.equal(rendezvousBackend({
    PRAESIDIUM_GITHUB_TOKEN: 'tok',
    PRAESIDIUM_GITHUB_REPOSITORY: 'owner/repo' }), 'github-issue');
  // Cache-service env alone must NOT select a backend: run
  // 51721358419 proved those vars never reach run steps.
  assert.equal(rendezvousBackend({
    ACTIONS_RESULTS_URL: 'https://example.invalid',
    ACTIONS_RUNTIME_TOKEN: 'tok' }), null);
  assert.equal(rendezvousBackend({
    PRAESIDIUM_GITHUB_TOKEN: 'tok',
    PRAESIDIUM_GITHUB_REPOSITORY: 'not-a-repo' }), null);
  assert.equal(rendezvousBackend({}), null);
});

const payload0 = { seq: 0, transport: TRANSPORT_CLOUDFLARED,
  pgHostname: 'pg-one.trycloudflare.com',
  controlHostname: 'ctl-one.trycloudflare.com',
  publishedAt: '2026-12-25T04:00:00.000Z' };

test('rendezvous body format/parse round-trips; rejects junk', () => {
  assert.deepEqual(
    parseRendezvousBody(formatRendezvousBody(payload0)), payload0);
  assert.equal(parseRendezvousBody('no marker'), null);
  assert.equal(parseRendezvousBody(null), null);
  const wrap = obj => formatRendezvousBody(obj);
  assert.equal(parseRendezvousBody(wrap(
    { ...payload0, seq: -1 })), null);
  assert.equal(parseRendezvousBody(wrap(
    { ...payload0, seq: 1.5 })), null);
  assert.equal(parseRendezvousBody(wrap(
    { ...payload0, pgHostname: 'evil.example.com' })), null);
  assert.equal(parseRendezvousBody(
    '<!-- praesidium-physical-chaos-rendezvous v1 -->\n\n' +
    '```json\n{not json}\n```'), null);
  // Redacted tombstone body left by closeRendezvous.
  assert.equal(parseRendezvousBody(
    '<!-- praesidium-physical-chaos-rendezvous v1 -->\n\n' +
    'Rendezvous closed and redacted.'), null);
});

const hostA = { hostname: 'runnervmdxvd2',
  machineIdSha256: 'a'.repeat(64), bootId: 'boot-a',
  egressIp: '172.182.209.51' };
const hostB = { hostname: 'runnervmdxvd2',
  machineIdSha256: 'a'.repeat(64), bootId: 'boot-b',
  egressIp: '20.171.16.145' };

test('isDistinctVm: identical hostname/machine-id still distinct ' +
  'when boot_id + egress differ (run 51718280289 shape)', () => {
  assert.equal(isDistinctVm(hostA, hostB), true);
  assert.equal(isDistinctVm(hostA, { ...hostB, bootId: 'boot-a' }),
    false);
  assert.equal(isDistinctVm(hostA,
    { ...hostB, egressIp: hostA.egressIp }), false);
  assert.equal(isDistinctVm(hostA, { ...hostB, egressIp: null }),
    false);
  assert.equal(isDistinctVm(null, hostB), false);
});

function evidence(host, transport = TRANSPORT_CLOUDFLARED) {
  return { transport, host, pgVersion: '16.10',
    summary: { ok: true, failed: [], duplicate: 0, lostAcked: 0,
      partitionCycles: 3, lostSyncAcked: 0,
      syncAckedKeys: Array.from({ length: 10 },
        (_, i) => `phys-acked-${i}`),
      fencingEpoch: { initial: 1, afterFailover: 2,
        staleRefused: true, oldPrimaryEpoch: 1 },
      oldTimeline: 1, newTimeline: 2, doneReceived: true,
      standbyOk: true } };
}

test('verdict passes with image-baked hostname/machine-id match', () => {
  const v = verdictFromEvidence(evidence(hostA), evidence(hostB));
  assert.equal(v.ok, true, JSON.stringify(v.failed));
});

test('fencingEpochDecision: current ok, stale/future/invalid refused',
  () => {
    assert.deepEqual(fencingEpochDecision(2, 2),
      { ok: true, reason: 'FENCING_EPOCH_CURRENT' });
    assert.equal(fencingEpochDecision(2, 1).reason,
      'FENCING_EPOCH_STALE');
    assert.equal(fencingEpochDecision(1, 2).reason,
      'FENCING_EPOCH_FUTURE');
    assert.equal(fencingEpochDecision(1, 0).ok, false);
    assert.equal(fencingEpochDecision(null, 1).ok, false);
    assert.equal(fencingEpochDecision(1, 'x').ok, false);
  });

test('verdict fails without partition cycles / acked ledger / epoch',
  () => {
    const weak = evidence(hostB);
    weak.summary = { ...weak.summary, partitionCycles: 1 };
    assert.equal(verdictFromEvidence(evidence(hostA), weak).ok,
      false);
    const lostSync = evidence(hostB);
    lostSync.summary = { ...lostSync.summary, lostSyncAcked: 1 };
    assert.equal(verdictFromEvidence(evidence(hostA), lostSync).ok,
      false);
    const noEpoch = evidence(hostB);
    noEpoch.summary = { ...noEpoch.summary, fencingEpoch: null };
    assert.equal(verdictFromEvidence(evidence(hostA), noEpoch).ok,
      false);
  });

test('verdict fails on same egress, same boot, or direct smoke ' +
  'transport', () => {
  assert.equal(verdictFromEvidence(evidence(hostA),
    evidence({ ...hostB, egressIp: hostA.egressIp })).ok, false);
  assert.equal(verdictFromEvidence(evidence(hostA),
    evidence({ ...hostB, bootId: hostA.bootId })).ok, false);
  assert.equal(verdictFromEvidence(
    evidence(hostA, TRANSPORT_DIRECT),
    evidence(hostB, TRANSPORT_DIRECT)).ok, false);
});

test('rendezvous file backend round-trips seq 0 and rotation ' +
  'seq 1; unpublished seq is null', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chaos-rendezvous-'));
  const env = { PRAESIDIUM_CHAOS_RENDEZVOUS_FILE:
    join(dir, 'rendezvous.json') };
  assert.equal(await fetchRendezvous(0, { env }), null);
  await publishRendezvous(0, { seq: 0,
    pgHostname: 'pg-one.trycloudflare.com',
    controlHostname: 'ctl-one.trycloudflare.com' }, { env });
  await publishRendezvous(1, { seq: 1,
    pgHostname: 'pg-two.trycloudflare.com',
    controlHostname: 'ctl-one.trycloudflare.com' }, { env });
  assert.equal((await fetchRendezvous(0, { env })).pgHostname,
    'pg-one.trycloudflare.com');
  assert.equal((await fetchRendezvous(1, { env })).pgHostname,
    'pg-two.trycloudflare.com');
  assert.equal(await fetchRendezvous(2, { env }), null);
});

// In-memory GitHub Issues API stand-in. Records every call so
// tests can assert method/path/auth and that the token never
// lands in an issue title/body/comment.
function fakeGitHub() {
  const calls = [];
  let issue = null, nextNumber = 41;
  const respond = (status, obj) => ({ ok: status < 300, status,
    text: async () => JSON.stringify(obj) });
  const fetchImpl = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ method, url, headers: opts.headers, body });
    const path = new URL(url).pathname;
    if (method === 'GET' && path.endsWith('/issues'))
      return respond(200,
        issue && issue.state === 'open' ? [{ ...issue }] : []);
    if (method === 'POST' && path.endsWith('/issues')) {
      issue = { number: nextNumber++, title: body.title,
        body: body.body, state: 'open' };
      return respond(201, { ...issue });
    }
    const m = path.match(/\/issues\/(\d+)(\/comments)?$/);
    if (m && issue && Number(m[1]) === issue.number) {
      if (method === 'GET') return respond(200, { ...issue });
      if (method === 'PATCH') {
        Object.assign(issue, body);
        return respond(200, { ...issue });
      }
      if (method === 'POST' && m[2])
        return respond(201, { id: 1, body: body.body });
    }
    return respond(404, { message: 'Not Found' });
  };
  return { calls, fetchImpl, get issue() { return issue; } };
}
const ghEnv = runId => ({
  PRAESIDIUM_GITHUB_TOKEN: 'test-token-SECRET',
  PRAESIDIUM_GITHUB_REPOSITORY: 'owner/repo',
  PRAESIDIUM_GITHUB_API_URL: 'https://api.github.test',
  PRAESIDIUM_CHAOS_RUN_ID: runId,
  PRAESIDIUM_CHAOS_RUN_ATTEMPT: '1' });

test('github-issue rendezvous: publish seq 0 creates issue, ' +
  'seq 1 updates body + comment, fetch gates on seq', async () => {
  const gh = fakeGitHub();
  const env = ghEnv('90000000001');
  const deps = { env, fetchImpl: gh.fetchImpl };
  assert.equal(await fetchRendezvous(0, deps), null);
  assert.equal(await publishRendezvous(0, payload0, deps),
    'github-issue');
  assert.equal(gh.issue.title,
    'praesidium-physical-chaos-rendezvous-90000000001-1');
  assert.deepEqual(parseRendezvousBody(gh.issue.body), payload0);
  const create = gh.calls.find(c => c.method === 'POST' &&
    c.url.endsWith('/issues'));
  assert.equal(create.headers.authorization,
    'Bearer test-token-SECRET');
  assert.ok(!JSON.stringify(create.body)
    .includes('test-token-SECRET'));
  assert.deepEqual(await fetchRendezvous(0, deps), payload0);
  assert.equal(await fetchRendezvous(1, deps), null);

  const payload1 = { ...payload0, seq: 1,
    pgHostname: 'pg-two.trycloudflare.com' };
  await publishRendezvous(1, payload1, deps);
  assert.deepEqual(parseRendezvousBody(gh.issue.body), payload1);
  const comment = gh.calls.find(c => c.method === 'POST' &&
    c.url.endsWith('/comments'));
  assert.match(comment.body.body, /seq 1/);
  assert.ok(!comment.body.body.includes('trycloudflare'));
  assert.deepEqual(await fetchRendezvous(1, deps), payload1);
  // Body always holds the latest publish: asking for seq 0
  // after rotation returns seq 1 (watcher skip-ahead).
  assert.deepEqual(await fetchRendezvous(0, deps), payload1);
});

test('pollRendezvous waits for the issue to appear, survives ' +
  'transient API errors, redacts token from errors', async () => {
  const gh = fakeGitHub();
  const env = ghEnv('90000000002');
  let failures = 0;
  const flaky = async (url, opts) => {
    if (failures++ === 0)
      return { ok: false, status: 403,
        text: async () => JSON.stringify({ message:
          'rate limited for test-token-SECRET' }) };
    return gh.fetchImpl(url, opts);
  };
  const errors = [];
  let sleeps = 0;
  const got = await pollRendezvous(0,
    { env, fetchImpl: flaky, timeoutMs: 60000, intervalMs: 1,
      onError: e => errors.push(e.message),
      sleepImpl: async () => {
        if (++sleeps === 2)
          await publishRendezvous(0, payload0,
            { env, fetchImpl: gh.fetchImpl });
      } });
  assert.deepEqual(got, payload0);
  assert.equal(errors.length, 1);
  assert.ok(!errors[0].includes('test-token-SECRET'),
    errors[0]);
  assert.match(errors[0], /HTTP 403/);
});

test('pollRendezvous times out when rendezvous never appears',
  async () => {
    const gh = fakeGitHub();
    await assert.rejects(
      pollRendezvous(0, { env: ghEnv('90000000003'),
        fetchImpl: gh.fetchImpl, timeoutMs: 20, intervalMs: 5 }),
      /timeout waiting for rendezvous seq 0/);
  });

test('closeRendezvous closes issue and redacts body; fetch ' +
  'then returns null', async () => {
  const gh = fakeGitHub();
  const env = ghEnv('90000000004');
  const deps = { env, fetchImpl: gh.fetchImpl };
  await publishRendezvous(0, payload0, deps);
  assert.equal(await closeRendezvous(deps), 'github-issue');
  assert.equal(gh.issue.state, 'closed');
  assert.ok(!gh.issue.body.includes('trycloudflare'));
  assert.equal(parseRendezvousBody(gh.issue.body), null);
  assert.equal(await fetchRendezvous(0, deps), null);
  // Idempotent: closing again with no open issue is a no-op.
  assert.equal(await closeRendezvous(deps), 'github-issue');
});

test('publishRendezvous API error never leaks the token',
  async () => {
    const env = ghEnv('90000000005');
    const fetchImpl = async () => ({ ok: false, status: 401,
      text: async () => JSON.stringify({ message:
        'Bad credentials test-token-SECRET' }) });
    await assert.rejects(
      publishRendezvous(0, payload0, { env, fetchImpl }),
      e => !e.message.includes('test-token-SECRET') &&
        /HTTP 401/.test(e.message));
  });

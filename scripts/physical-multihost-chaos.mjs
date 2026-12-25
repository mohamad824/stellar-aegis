#!/usr/bin/env node
// Physical multi-host chaos: TWO separate GitHub-hosted runner VMs.
//
// HONEST TOPOLOGY LABEL: primary and standby run as two parallel
// jobs on two separate GitHub-hosted runner VMs (separate kernels,
// disks and network namespaces), each with its own PostgreSQL 16.
// GitHub does NOT guarantee chassis/rack/AZ anti-affinity between
// the two VMs, so this is "two separate VMs", never "two failure
// domains guaranteed". The primary's PostgreSQL sits behind the
// local TcpProxy from scripts/multihost-chaos.mjs (sever = hard
// partition) and is exposed to the standby runner through a
// cloudflared quick tunnel (account-less trycloudflare hostname,
// TCP origin). A second quick tunnel carries an HMAC-signed
// control endpoint (partition on/off, kill-pg, restart fenced,
// fence-hba, stop, status, probe-write, done) that stays
// reachable while the replication/app path is partitioned. The
// random trycloudflare hostnames are communicated to the standby
// job through a GitHub API issue rendezvous (deterministic title
// scoped to run_id + run_attempt; see publishRendezvous below).
// The Actions cache service cannot serve this: run 51721358419
// proved the tunnels work but ACTIONS_RESULTS_URL /
// ACTIONS_CACHE_URL / ACTIONS_RUNTIME_TOKEN are missing from
// `run:` step env (injected only for actions).
// Cloudflare is an untrusted third-party transport: PostgreSQL
// traffic is hostssl + SCRAM (sslmode=require, no CA pinning —
// see docs), control requests and responses are HMAC-SHA256
// signed with the repo secret, and the database only ever holds
// synthetic chaos reservations. (The previous bore.pub transport
// failed in real dispatch run 51718280289: bore.pub:7835 timed
// out from the runner, 11 restarts, tunnel never listening,
// standby timed out after 600s — see
// docs/TWO-RUNNER-CHAOS-20261225.md.)
// Promotion is manual (pg_ctl promote); no Patroni/etcd/STONITH,
// no quorum, no production failover automation is claimed.
// Strengthened 25 Dec 2026 over run 51722520659 (13/13): S3 is now
// 3 repeated bidirectional partition cycles, S1E/S4E/S5 add
// application-layer fencing-epoch checks (stale/future writers
// refused, epoch bumped at promotion, old-primary divergence
// recorded), and S4 audits a synchronous-acknowledged-writes
// ledger separately from ambiguous attempts. Failover-back is
// proven only in the one-host harness (scripts/multihost-chaos.mjs
// S8): the tunnel topology here is one-directional, so no two-VM
// failback is claimed.
//
// Roles: --role primary | standby | verdict
// Secret: PRAESIDIUM_CHAOS_PG_PASSWORD (repo secret; DB password
// for replicator/app/postgres roles and HMAC key for control).
// The secret value is never logged or written to evidence.
// See docs/TWO-RUNNER-CHAOS-20261225.md.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createServer, connect as netConnect } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync,
  existsSync, readFileSync, chmodSync, rmSync, renameSync }
  from 'node:fs';
import { tmpdir, hostname } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const sha256 = s => createHash('sha256').update(s).digest('hex');
// Transport: cloudflared quick tunnels in CI. The
// 'direct' mode (PRAESIDIUM_CHAOS_TRANSPORT=direct plus a
// rendezvous file) exists only for local two-process smoke on one
// host; evidence records the transport and the verdict requires
// 'cloudflared-quick-tunnel' on both sides, so a local smoke can
// never be presented as a two-runner pass.
export const TRANSPORT_CLOUDFLARED = 'cloudflared-quick-tunnel';
export const TRANSPORT_DIRECT = 'direct-local-smoke';
function transportMode() {
  return process.env.PRAESIDIUM_CHAOS_TRANSPORT === 'direct'
    ? TRANSPORT_DIRECT : TRANSPORT_CLOUDFLARED;
}
const cloudflaredBin = () =>
  process.env.PRAESIDIUM_CHAOS_CLOUDFLARED_BIN || 'cloudflared';

// Quick-tunnel hostname as printed by `cloudflared tunnel --url
// tcp://127.0.0.1:<port>` ("https://<words>.trycloudflare.com").
export function parseQuickTunnelHostname(text) {
  const m = String(text).match(
    /https:\/\/([a-z0-9][a-z0-9-]*\.trycloudflare\.com)/i);
  return m ? m[1].toLowerCase() : null;
}

// Distinct-VM criterion. Real dispatch run 51718280289 proved
// GitHub runner hostname (runnervmdxvd2 on BOTH jobs) and
// /etc/machine-id are image-baked and identical across runner
// VMs, so they are recorded as evidence only, never required to
// differ. Two separate VM boots are proven by distinct boot_id
// (per-boot kernel UUID) plus distinct public egress IPs
// (172.182.209.51 vs 20.171.16.145 in that run).
export function isDistinctVm(a, b) {
  return !!a?.bootId && !!b?.bootId && a.bootId !== b.bootId &&
    !!a?.egressIp && !!b?.egressIp && a.egressIp !== b.egressIp;
}

// ---------- rendezvous via the GitHub API (issue)
// Quick-tunnel hostnames are random, so the primary publishes
// them where the parallel standby job can read them: a GitHub
// issue with a deterministic title scoped to run_id +
// run_attempt, whose body carries the JSON payload
// {seq, pgHostname, controlHostname}. A restarted cloudflared
// gets a fresh hostname, so the primary PATCHes the issue body
// at seq+1 (plus a hostname-free comment as an audit trail) and
// the standby watcher polls for seq+1 and re-points its
// `cloudflared access tcp` listeners. At the end of the run the
// primary closes the issue and redacts the body in the same
// PATCH (cleanup; the closed issue itself remains in the repo).
//
// Why not the Actions cache service: real dispatch run
// 51721358419 proved the quick tunnels work on the runner
// (trycloudflare hostname issued, tunnel registered) but
// ACTIONS_RESULTS_URL / ACTIONS_CACHE_URL /
// ACTIONS_RUNTIME_TOKEN are MISSING from `run:` step env — they
// are injected only for actions, not for plain run steps — so
// cache rendezvous publish failed and the primary exited. The
// workflow therefore passes the job token explicitly as
// PRAESIDIUM_GITHUB_TOKEN (plus PRAESIDIUM_GITHUB_REPOSITORY /
// PRAESIDIUM_GITHUB_API_URL) with per-job permissions
// issues:write (primary) / issues:read (standby) — narrower
// than contents:write, and closable/redactable for cleanup.
// The token is never logged and is stripped from error text.
// PRAESIDIUM_CHAOS_RENDEZVOUS_FILE selects a local file backend
// for smoke tests.
export function rendezvousIssueTitle(runId, runAttempt) {
  return `praesidium-physical-chaos-rendezvous-${runId}-` +
    `${runAttempt}`;
}
const RENDEZVOUS_MARKER =
  '<!-- praesidium-physical-chaos-rendezvous v1 -->';
export function rendezvousBackend(env = process.env) {
  if (env.PRAESIDIUM_CHAOS_RENDEZVOUS_FILE) return 'file';
  if (env.PRAESIDIUM_GITHUB_TOKEN &&
      /^[\w.-]+\/[\w.-]+$/
        .test(env.PRAESIDIUM_GITHUB_REPOSITORY || ''))
    return 'github-issue';
  return null;
}
export function formatRendezvousBody(payload) {
  return [RENDEZVOUS_MARKER, '',
    'Ephemeral rendezvous for the two-runner chaos workflow ' +
    '(cloudflared quick-tunnel hostnames only; no secrets). ' +
    'Closed and redacted by the primary job at the end of ' +
    'the run.',
    '', '```json', JSON.stringify(payload, null, 2), '```', '']
    .join('\n');
}
// Strict parse: marker + fenced JSON + integer seq + either
// trycloudflare hostnames (CI) or host:port endpoints (direct
// local smoke). Anything else (incl. the redacted tombstone
// body) parses to null, so a closed rendezvous can never be
// mistaken for a live one.
export function parseRendezvousBody(text) {
  if (typeof text !== 'string' ||
      !text.includes(RENDEZVOUS_MARKER)) return null;
  const m = text.match(/```json\s*\n([\s\S]*?)\n```/);
  if (!m) return null;
  let payload;
  try { payload = JSON.parse(m[1]); } catch { return null; }
  if (!payload || !Number.isInteger(payload.seq) ||
      payload.seq < 0) return null;
  const hostOk = h => typeof h === 'string' &&
    /^[a-z0-9][a-z0-9-]*\.trycloudflare\.com$/i.test(h);
  const epOk = e => typeof e === 'string' &&
    /^[\w.-]+:\d{1,5}$/.test(e);
  if (!((hostOk(payload.pgHostname) &&
         hostOk(payload.controlHostname)) ||
        (epOk(payload.pgEndpoint) &&
         epOk(payload.controlEndpoint)))) return null;
  return payload;
}
function githubRendezvousConfig(env) {
  const token = env.PRAESIDIUM_GITHUB_TOKEN || '';
  const repo = env.PRAESIDIUM_GITHUB_REPOSITORY || '';
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new Error('no rendezvous backend: ' +
      'PRAESIDIUM_GITHUB_TOKEN + PRAESIDIUM_GITHUB_REPOSITORY ' +
      '(owner/repo) missing from job env (and no ' +
      'PRAESIDIUM_CHAOS_RENDEZVOUS_FILE for local smoke)');
  const api = (env.PRAESIDIUM_GITHUB_API_URL ||
    'https://api.github.com').replace(/\/+$/, '');
  const [owner, name] = repo.split('/');
  return { token, api, owner, name,
    title: rendezvousIssueTitle(
      env.PRAESIDIUM_CHAOS_RUN_ID || '0',
      env.PRAESIDIUM_CHAOS_RUN_ATTEMPT || '1') };
}
async function githubApi(cfg, fetchImpl, method, path, bodyObj) {
  const r = await fetchImpl(`${cfg.api}${path}`, { method,
    headers: { authorization: `Bearer ${cfg.token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(bodyObj === undefined ? {}
        : { 'content-type': 'application/json' }) },
    body: bodyObj === undefined ? undefined
      : JSON.stringify(bodyObj),
    signal: AbortSignal.timeout(30000) });
  const text = await r.text();
  let obj = null;
  try { obj = JSON.parse(text); } catch {}
  if (!r.ok) {
    // Defensive: the token must never reach logs/evidence, even
    // if an API error message were to echo it back.
    const msg = String(obj?.message || '')
      .split(cfg.token).join('[redacted]').slice(0, 200);
    throw new Error(`github api ${method} ${path}: ` +
      `HTTP ${r.status} ${msg}`);
  }
  return obj;
}
// Issue number learned by this process (primary: on create;
// standby: on first discovery), keyed so a different
// run/attempt/repo never reuses it.
let rendezvousIssueCache = null;
const rendezvousCacheKey = cfg =>
  `${cfg.api}/${cfg.owner}/${cfg.name}/${cfg.title}`;
async function findRendezvousIssue(cfg, fetchImpl) {
  const cached = rendezvousIssueCache;
  if (cached && cached.key === rendezvousCacheKey(cfg)) {
    const issue = await githubApi(cfg, fetchImpl, 'GET',
      `/repos/${cfg.owner}/${cfg.name}/issues/${cached.number}`);
    return issue && !issue.pull_request ? issue : null;
  }
  // Newest first: the rendezvous issue is created during this
  // run, so it sits on the first page unless >300 newer issues
  // appeared mid-run. Exact-title match, PRs excluded.
  for (let page = 1; page <= 3; page++) {
    const issues = await githubApi(cfg, fetchImpl, 'GET',
      `/repos/${cfg.owner}/${cfg.name}/issues?state=open` +
      `&sort=created&direction=desc&per_page=100&page=${page}`);
    if (!Array.isArray(issues) || issues.length === 0)
      return null;
    const hit = issues.find(i => i && !i.pull_request &&
      i.title === cfg.title);
    if (hit) {
      rendezvousIssueCache = { key: rendezvousCacheKey(cfg),
        number: hit.number };
      return hit;
    }
    if (issues.length < 100) return null;
  }
  return null;
}
export async function publishRendezvous(seq, payload,
    { env = process.env, fetchImpl = fetch } = {}) {
  const backend = rendezvousBackend(env);
  if (backend === 'file') {
    const path = `${env.PRAESIDIUM_CHAOS_RENDEZVOUS_FILE}.${seq}`;
    writeFileSync(`${path}.tmp`,
      Buffer.from(JSON.stringify(payload), 'utf8'));
    renameSync(`${path}.tmp`, path);
    return backend;
  }
  if (backend === 'github-issue') {
    const cfg = githubRendezvousConfig(env);
    const body = formatRendezvousBody(payload);
    const existing = await findRendezvousIssue(cfg, fetchImpl)
      .catch(() => null);
    let number;
    if (existing?.number) {
      number = existing.number;
      await githubApi(cfg, fetchImpl, 'PATCH',
        `/repos/${cfg.owner}/${cfg.name}/issues/${number}`,
        { body });
    } else {
      const created = await githubApi(cfg, fetchImpl, 'POST',
        `/repos/${cfg.owner}/${cfg.name}/issues`,
        { title: cfg.title, body });
      number = created?.number;
      if (!number) throw new Error(
        'github api create rendezvous issue: no issue number ' +
        'in response');
      rendezvousIssueCache = { key: rendezvousCacheKey(cfg),
        number };
    }
    if (seq > 0) {
      // Audit-trail comment for a hostname rotation; carries no
      // hostnames. Best-effort: the PATCHed body above is the
      // authoritative rendezvous the standby polls.
      await githubApi(cfg, fetchImpl, 'POST',
        `/repos/${cfg.owner}/${cfg.name}/issues/${number}` +
        '/comments',
        { body: `Rendezvous seq ${seq} published ` +
          '(tunnel hostname rotation).' }).catch(() => {});
    }
    return backend;
  }
  throw new Error('no rendezvous backend: ' +
    'PRAESIDIUM_GITHUB_TOKEN + PRAESIDIUM_GITHUB_REPOSITORY ' +
    'missing from job env (and no ' +
    'PRAESIDIUM_CHAOS_RENDEZVOUS_FILE for local smoke)');
}
// Returns the published payload once its seq is >= the
// requested seq (the issue body always holds the latest
// publish, so a watcher that missed an intermediate rotation
// jumps straight to the newest hostnames), or null if the
// rendezvous has not reached that seq yet.
export async function fetchRendezvous(seq,
    { env = process.env, fetchImpl = fetch } = {}) {
  const backend = rendezvousBackend(env);
  if (backend === 'file') {
    const path = `${env.PRAESIDIUM_CHAOS_RENDEZVOUS_FILE}.${seq}`;
    try { return JSON.parse(readFileSync(path, 'utf8')); }
    catch { return null; }
  }
  if (backend === 'github-issue') {
    const cfg = githubRendezvousConfig(env);
    const issue = await findRendezvousIssue(cfg, fetchImpl);
    if (!issue) return null;
    const payload = parseRendezvousBody(issue.body);
    return payload && payload.seq >= seq ? payload : null;
  }
  throw new Error('no rendezvous backend: ' +
    'PRAESIDIUM_GITHUB_TOKEN + PRAESIDIUM_GITHUB_REPOSITORY ' +
    'missing from job env (and no ' +
    'PRAESIDIUM_CHAOS_RENDEZVOUS_FILE for local smoke)');
}
// Poll until the rendezvous reaches seq (standby start).
// Transient API errors are reported via onError and retried;
// only the timeout is fatal.
export async function pollRendezvous(seq,
    { env = process.env, fetchImpl = fetch, timeoutMs = 600000,
      intervalMs = 5000, sleepImpl = sleep, onError = null } = {}) {
  const t0 = Date.now();
  let lastErr = null;
  for (;;) {
    try {
      const payload = await fetchRendezvous(seq,
        { env, fetchImpl });
      if (payload) return payload;
    } catch (e) {
      lastErr = e;
      if (onError) onError(e);
    }
    if (Date.now() - t0 >= timeoutMs)
      throw new Error(`timeout waiting for rendezvous seq ` +
        `${seq} (${timeoutMs}ms)` +
        (lastErr ? `; last error: ${lastErr.message}` : ''));
    await sleepImpl(intervalMs);
  }
}
// Cleanup (primary, end of run): close the rendezvous issue
// and redact its body in the same PATCH so the tunnel
// hostnames do not linger in the open issue. No-op for the
// file backend or when no issue was ever created.
export async function closeRendezvous(
    { env = process.env, fetchImpl = fetch } = {}) {
  const backend = rendezvousBackend(env);
  if (backend !== 'github-issue') return backend;
  const cfg = githubRendezvousConfig(env);
  const issue = await findRendezvousIssue(cfg, fetchImpl);
  if (!issue?.number) return backend;
  await githubApi(cfg, fetchImpl, 'PATCH',
    `/repos/${cfg.owner}/${cfg.name}/issues/${issue.number}`,
    { state: 'closed', state_reason: 'completed',
      body: `${RENDEZVOUS_MARKER}\n\nRendezvous closed and ` +
        'redacted at the end of the two-runner chaos run.' });
  rendezvousIssueCache = null;
  return backend;
}

export function signControl(secret, ts, method, path, body) {
  return createHmac('sha256', secret)
    .update(`${ts}.${method}.${path}.${sha256(body)}`).digest('hex');
}
export function verifyControl(secret, ts, method, path, body, sig,
    nowMs = Date.now()) {
  if (!/^\d+$/.test(String(ts)) || !/^[0-9a-f]{64}$/.test(String(sig)))
    return false;
  if (Math.abs(nowMs - Number(ts)) > 120000) return false;
  const expected = signControl(secret, ts, method, path, body);
  return timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
}
export function signBody(secret, body) {
  return createHmac('sha256', secret).update(body).digest('hex');
}

export function summarizeChecks(checks) {
  const failed = checks.filter(c => !c.ok);
  return { total: checks.length, passed: checks.length - failed.length,
    failed: failed.map(c => c.name), ok: failed.length === 0 };
}

// Split-brain fencing epoch (25 Dec 2026 strengthening): a singleton
// epoch row replicated with the guard schema. Writers present the
// epoch they believe is current; promotion bumps the epoch on the
// new primary, so a stale writer (old epoch) is refused even if it
// can still reach a writable server, and a writer from the future
// (epoch ahead of the server) is refused rather than trusted. This
// is application-layer fencing evidence, not STONITH/consensus: an
// unfenced old primary that never learns the new epoch still holds
// epoch 1 locally (S5 records that divergence), which is why
// read-only restart + hba fence + stop remain mandatory.
export const FENCING_EPOCH_SQL = `
CREATE TABLE IF NOT EXISTS praesidium_fencing_epoch (
  id INT PRIMARY KEY CHECK (id = 1),
  epoch BIGINT NOT NULL CHECK (epoch >= 1)
);
INSERT INTO praesidium_fencing_epoch (id, epoch) VALUES (1, 1)
  ON CONFLICT (id) DO NOTHING;`;
export function fencingEpochDecision(currentEpoch, presentedEpoch) {
  const current = Number(currentEpoch), presented = Number(presentedEpoch);
  if (!Number.isInteger(current) || current < 1
      || !Number.isInteger(presented) || presented < 1)
    return { ok: false, reason: 'FENCING_EPOCH_INVALID' };
  if (presented < current)
    return { ok: false, reason: 'FENCING_EPOCH_STALE' };
  if (presented > current)
    return { ok: false, reason: 'FENCING_EPOCH_FUTURE' };
  return { ok: true, reason: 'FENCING_EPOCH_CURRENT' };
}

// Pure verdict over the two evidence documents (unit-testable).
export function verdictFromEvidence(primary, standby) {
  const checks = [];
  const check = (name, ok, detail = '') =>
    checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 400) });
  check('primary evidence present', !!primary);
  check('standby evidence present', !!standby);
  if (primary && standby) {
    check('primary checks all pass', primary.summary?.ok === true,
      JSON.stringify(primary.summary?.failed ?? []));
    check('standby checks all pass', standby.summary?.ok === true,
      JSON.stringify(standby.summary?.failed ?? []));
    const ph = primary.host ?? {}, sh = standby.host ?? {};
    // Run 51718280289: hostname + machine-id are image-baked and
    // identical across GitHub runner VMs (recorded only, below);
    // distinct boot_id + distinct egress IP prove separate VMs.
    check('distinct boot_ids (separate VM boots)',
      !!ph.bootId && !!sh.bootId && ph.bootId !== sh.bootId,
      `primary=${ph.bootId} standby=${sh.bootId}`);
    check('distinct egress IPs (separate runner VMs)',
      !!ph.egressIp && !!sh.egressIp && ph.egressIp !== sh.egressIp,
      `primary=${ph.egressIp} standby=${sh.egressIp}`);
    check('hostname + machine-id hash recorded both sides ' +
      '(image-baked, may match; not a distinctness criterion)',
      !!ph.hostname && !!sh.hostname &&
      !!ph.machineIdSha256 && !!sh.machineIdSha256,
      `primary=${ph.hostname}/${String(ph.machineIdSha256)
        .slice(0, 12)} standby=${sh.hostname}/` +
      `${String(sh.machineIdSha256).slice(0, 12)}`);
    check('transport = cloudflared quick tunnels both sides',
      primary.transport === TRANSPORT_CLOUDFLARED &&
      standby.transport === TRANSPORT_CLOUDFLARED,
      `primary=${primary.transport} standby=${standby.transport}`);
    check('PostgreSQL 16 on both runners',
      /^16\./.test(primary.pgVersion ?? '') &&
      /^16\./.test(standby.pgVersion ?? ''),
      `primary=${primary.pgVersion} standby=${standby.pgVersion}`);
    check('duplicate reservations = 0',
      standby.summary?.duplicate === 0,
      `duplicate=${standby.summary?.duplicate}`);
    check('lost acknowledged reservations = 0',
      standby.summary?.lostAcked === 0,
      `lostAcked=${standby.summary?.lostAcked}`);
    check('repeated bidirectional partition cycles >= 3',
      Number(standby.summary?.partitionCycles) >= 3,
      `partitionCycles=${standby.summary?.partitionCycles}`);
    check('lost synchronous-acknowledged writes = 0 (acked ledger)',
      standby.summary?.lostSyncAcked === 0
        && (standby.summary?.syncAckedKeys?.length ?? 0) >= 10,
      `lostSyncAcked=${standby.summary?.lostSyncAcked} ` +
      `syncAcked=${standby.summary?.syncAckedKeys?.length}`);
    check('fencing epoch bumped at promotion, stale writer refused',
      standby.summary?.fencingEpoch?.initial === 1
        && standby.summary?.fencingEpoch?.afterFailover === 2
        && standby.summary?.fencingEpoch?.staleRefused === true
        && standby.summary?.fencingEpoch?.oldPrimaryEpoch === 1,
      JSON.stringify(standby.summary?.fencingEpoch));
    check('promoted timeline > old primary timeline',
      Number(standby.summary?.newTimeline) >
        Number(standby.summary?.oldTimeline),
      `old=${standby.summary?.oldTimeline} ` +
      `new=${standby.summary?.newTimeline}`);
    check('primary received standby done(ok)',
      primary.summary?.doneReceived === true &&
      primary.summary?.standbyOk === true);
  }
  return { ...summarizeChecks(checks), checks,
    topology: 'two separate GitHub-hosted runner VMs; chassis/AZ ' +
      'anti-affinity NOT guaranteed by GitHub' };
}

// ---------- shared harness helpers
function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++)
    if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[++i];
  return args;
}
function requireSecret() {
  const secret = process.env.PRAESIDIUM_CHAOS_PG_PASSWORD || '';
  if (!/^[A-Za-z0-9._~+/=-]{32,256}$/.test(secret))
    throw new Error('PRAESIDIUM_CHAOS_PG_PASSWORD missing or not ' +
      '32-256 chars of [A-Za-z0-9._~+/=-] (repo secret required; ' +
      'value never printed)');
  return secret;
}
async function hostEvidence() {
  const read = p => { try { return readFileSync(p, 'utf8').trim(); }
    catch { return null; } };
  const machineId = read('/etc/machine-id');
  let egressIp = null;
  for (let round = 0; round < 2 && !egressIp; round++)
    for (const url of ['https://api.ipify.org?format=json',
                       'https://checkip.amazonaws.com',
                       'https://icanhazip.com']) {
      try {
        const r = await fetch(url,
          { signal: AbortSignal.timeout(5000) });
        const t = (await r.text()).trim();
        const ip = url.includes('ipify') ? JSON.parse(t).ip : t;
        if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip ?? '')) {
          egressIp = ip; break;
        }
      } catch {}
    }
  return { hostname: hostname(),
    machineIdSha256: machineId ? sha256(machineId) : null,
    bootId: read('/proc/sys/kernel/random/boot_id'),
    egressIp, platform: process.platform, arch: process.arch,
    node: process.version };
}
class Evidence {
  constructor(role, outPath, transport) {
    this.outPath = outPath;
    this.doc = { schemaVersion: 2, role, startedAt: nowIso(),
      runId: process.env.PRAESIDIUM_CHAOS_RUN_ID ?? null,
      runAttempt: process.env.PRAESIDIUM_CHAOS_RUN_ATTEMPT ?? null,
      topology: 'two separate GitHub-hosted runner VMs; chassis/AZ ' +
        'anti-affinity NOT guaranteed',
      transport, tunnels: null, host: null, pgVersion: null,
      snapshots: [], events: [], checks: [], summary: null };
  }
  event(name, detail = '') {
    this.doc.events.push({ at: nowIso(), name,
      detail: String(detail).slice(0, 400) });
    console.log(`[${this.doc.role}] ${name}${detail ? ' — ' + detail : ''}`);
    this.flush();
  }
  check(name, ok, detail = '') {
    this.doc.checks.push({ name, ok: !!ok,
      detail: String(detail).slice(0, 400) });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}` +
      `${detail ? ' — ' + detail : ''}`);
    this.flush();
    return !!ok;
  }
  snapshot(label, data) {
    this.doc.snapshots.push({ at: nowIso(), label, ...data });
    this.flush();
  }
  finish(extraSummary = {}) {
    this.doc.summary = { ...summarizeChecks(this.doc.checks),
      ...extraSummary };
    this.doc.finishedAt = nowIso();
    this.flush();
    return this.doc.summary;
  }
  flush() {
    if (!this.outPath) return;
    try {
      mkdirSync(dirname(this.outPath), { recursive: true });
      writeFileSync(this.outPath, JSON.stringify(this.doc, null, 2));
    } catch {}
  }
}
async function waitFor(label, fn, timeoutMs, stepMs = 1000) {
  const t0 = Date.now();
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch {}
    if (Date.now() - t0 > timeoutMs)
      throw new Error(`timeout waiting for ${label} (${timeoutMs}ms)`);
    await sleep(stepMs);
  }
}
function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port; s.close(() => res(p));
    });
  });
}
function pgBinDir() {
  const candidates = [process.env.PRAESIDIUM_PG_BIN,
    '/usr/lib/postgresql/16/bin'];
  for (const d of candidates)
    if (d && existsSync(join(d, 'initdb')) &&
        existsSync(join(d, 'pg_ctl')) && existsSync(join(d, 'postgres')))
      return d;
  throw new Error('PostgreSQL 16 binaries not found ' +
    '(set PRAESIDIUM_PG_BIN or apt install postgresql-16)');
}
function runCmd(cmd, args, { env = {}, allowFail = false } = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', ...env }, timeout: 300000 });
  if (r.status !== 0 && !allowFail)
    throw new Error(`${cmd} ${args.join(' ')} failed: ` +
      `${(r.stderr || r.stdout || '').slice(-1500)}`);
  return r;
}
const sqlLiteral = s => `'${String(s).replaceAll("'", "''")}'`;

// pg + guard store are imported lazily so --role verdict needs no
// npm install and helper imports stay stdlib-only.
let pgMod = null, storeMod = null;
async function loadPg() {
  if (!pgMod) {
    pgMod = (await import('pg')).default;
    storeMod = await import('../src/stores/postgres-store.mjs');
  }
  return { pg: pgMod, ...storeMod };
}
// A checked-out pg client whose socket dies (tunnel drop, proxy
// sever, server crash) emits 'error' on the Client, not the
// Pool; without a listener Node crashes the whole role instead
// of the in-flight query rejecting as ambiguous/fail-closed.
function guardPool(pool) {
  pool.on('error', () => {});
  pool.on('connect', client => client.on('error', () => {}));
  return pool;
}
function poolConfig({ host, port, user, password, database = 'praesidium',
    ssl, sync = 'local', timeoutMs = 20000 }) {
  return { host, port, user, password, database, max: 2,
    ssl: ssl ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: Math.min(Math.max(timeoutMs, 5000), 15000),
    query_timeout: timeoutMs,
    options: `-c synchronous_commit=${sync} ` +
      `-c statement_timeout=${timeoutMs} -c lock_timeout=${timeoutMs}` };
}
// One reserve attempt through the real guard store; never throws.
// No ack => ambiguous: caller retries the SAME idempotency key.
async function reserveOnce(conn, key, { sync = 'remote_apply',
    timeoutMs = 20000, label = 'app' } = {}) {
  const { pg, PostgresGuardStore, AsyncDuplicateGuard } = await loadPg();
  const pool = new pg.Pool(poolConfig({ ...conn, sync, timeoutMs }));
  guardPool(pool);
  const attempt = (async () => {
    const guard = new AsyncDuplicateGuard(new PostgresGuardStore(pool));
    const r = await guard.reserve(
      { sender: 'G' + 'A'.repeat(55), destination: 'G' + 'B'.repeat(55),
        asset: 'XLM', amount: '10.0000000',
        memo: 'physical-multihost-chaos', idempotencyKey: key },
      label, { binding: { network: 'testnet' } });
    return { reserved: !!r.reserved, blocked: !!r.blocked,
      reservationId: r.reservationId ?? null };
  })();
  try {
    return await Promise.race([attempt,
      sleep(timeoutMs + 5000).then(() => ({ reserved: false,
        blocked: false, ambiguous: true, error: 'hard-timeout' }))]);
  } catch (e) {
    return { reserved: false, blocked: false, ambiguous: true,
      error: String(e?.code || e?.message || e).slice(0, 200),
      code: e?.code ?? null };
  } finally {
    pool.end().catch(() => {});
  }
}
// Reserve only if the presented fencing epoch is current. The epoch
// row is locked FOR UPDATE on the same connection the guard store
// then reserves through, so an epoch bump cannot interleave between
// the check and the insert commit.
async function reserveWithEpoch(conn, key, { epoch,
    sync = 'remote_apply', timeoutMs = 20000, label = 'app' } = {}) {
  const { pg, PostgresGuardStore, AsyncDuplicateGuard } = await loadPg();
  const pool = new pg.Pool(poolConfig({ ...conn, sync, timeoutMs }));
  guardPool(pool);
  let client = null;
  try {
    client = await pool.connect();
    client.on('error', () => {});
    await client.query('BEGIN');
    const { rows } = await client.query(
      'SELECT epoch FROM praesidium_fencing_epoch WHERE id = 1 ' +
      'FOR UPDATE');
    const decision = fencingEpochDecision(rows[0]?.epoch, epoch);
    if (!decision.ok) {
      await client.query('ROLLBACK');
      return { reserved: false, blocked: false, fenced: true,
        reason: decision.reason, currentEpoch: Number(rows[0]?.epoch) };
    }
    // Shim without .connect: withTransaction() treats any object
    // with connect() as a Pool and would call client.connect()
    // again ("Client has already been connected", dispatch run
    // 51738492860 S1E/S4E). The shim keeps every store query on
    // this connection, inside the epoch-lock transaction.
    const shim = { query: (t, params) => client.query(t, params),
      on: () => {} };
    const guard = new AsyncDuplicateGuard(
      new PostgresGuardStore(shim));
    const r = await guard.reserve(
      { sender: 'G' + 'A'.repeat(55),
        destination: 'G' + 'B'.repeat(55), asset: 'XLM',
        amount: '10.0000000', memo: 'physical-multihost-chaos',
        idempotencyKey: key },
      label, { binding: { network: 'testnet' } });
    // The store's own transaction commits the epoch lock + insert.
    await client.query('COMMIT').catch(() => {});
    return { reserved: !!r.reserved, blocked: !!r.blocked,
      fenced: false, reason: decision.reason,
      currentEpoch: Number(rows[0]?.epoch) };
  } catch (e) {
    try { await client?.query('ROLLBACK'); } catch {}
    return { reserved: false, blocked: false, fenced: false,
      ambiguous: true,
      error: String(e?.code || e?.message || e).slice(0, 200) };
  } finally {
    client?.release();
    pool.end().catch(() => {});
  }
}
async function queryOnce(conn, text, params = [], timeoutMs = 10000) {
  const { pg } = await loadPg();
  const pool = new pg.Pool(poolConfig({ ...conn, timeoutMs }));
  guardPool(pool);
  try { return (await pool.query(text, params)).rows; }
  finally { pool.end().catch(() => {}); }
}
const rowCountSql =
  'SELECT count(*)::int AS n FROM settleback_reservations ' +
  'WHERE idempotency_key = $1';

// ---------- primary role (runner VM A)
async function runPrimary(args) {
  const secret = requireSecret();
  const bin = pgBinDir();
  const transport = transportMode();
  const deadlineMs = Number(process.env.PRAESIDIUM_CHAOS_DEADLINE_MIN || 20)
    * 60000;
  const t0 = Date.now();
  const ev = new Evidence('primary', args.out, transport);
  ev.doc.host = await hostEvidence();
  ev.flush();
  const work = process.env.PRAESIDIUM_CHAOS_WORKDIR ||
    mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(),
      'physical-chaos-primary-'));
  mkdirSync(work, { recursive: true });
  const data = join(work, 'data'), socketDir = join(work, 'socket');
  mkdirSync(socketDir, { recursive: true });
  const pgPort = await freePort(), controlPort = await freePort();
  const { TcpProxy } = await import('./multihost-chaos.mjs');
  const { pg, PostgresGuardStore } = await loadPg();

  const state = { phase: 'setup', pgUp: false, fenced: false,
    partitionSevered: false, syncEnabled: false, tunnelPgUp: false,
    tunnelControlUp: false, pgTunnelHostname: null,
    controlTunnelHostname: null, rendezvousSeq: -1,
    rendezvousBackend: rendezvousBackend(),
    authFailures: 0, donePayload: null };
  let resolveDone;
  const donePromise = new Promise(r => { resolveDone = r; });
  const adminPool = () => {
    const p = new pg.Pool({ host: socketDir, port: pgPort,
      user: 'postgres', database: 'postgres', max: 2,
      connectionTimeoutMillis: 3000, query_timeout: 5000,
      options: '-c synchronous_commit=local' });
    guardPool(p);
    return p;
  };
  const adminSql = async (text, params) => {
    const p = adminPool();
    try { return (await p.query(text, params)).rows; }
    finally { p.end().catch(() => {}); }
  };
  async function snapshot() {
    const base = { phase: state.phase, pgUp: state.pgUp,
      fenced: state.fenced, partitionSevered: state.partitionSevered,
      syncEnabled: state.syncEnabled, tunnelPgUp: state.tunnelPgUp,
      tunnelControlUp: state.tunnelControlUp,
      pgTunnelHostname: state.pgTunnelHostname,
      controlTunnelHostname: state.controlTunnelHostname,
      rendezvousSeq: state.rendezvousSeq, host: ev.doc.host,
      pgVersion: ev.doc.pgVersion };
    if (!state.pgUp) return base;
    try {
      const [row] = await adminSql(`
        SELECT pg_is_in_recovery() AS in_recovery,
          current_setting('server_version') AS version,
          pg_current_wal_lsn()::text AS wal_lsn,
          (SELECT timeline_id FROM pg_control_checkpoint()) AS timeline`);
      const replication = await adminSql(
        `SELECT application_name, state, sync_state,
           pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::bigint
             AS replay_lag_bytes
         FROM pg_stat_replication`);
      return { ...base, inRecovery: row.in_recovery,
        version: row.version, walLsn: row.wal_lsn,
        timeline: Number(row.timeline), replication };
    } catch (e) {
      return { ...base, pgUp: false,
        snapshotError: String(e?.code || e?.message || e).slice(0, 200) };
    }
  }
  const pgCtl = (ctlArgs, opts) => runCmd(join(bin, 'pg_ctl'),
    ['-D', data, ...ctlArgs], opts);
  function startPg({ fencedReadOnly = false } = {}) {
    const opts = `-p ${pgPort} -c listen_addresses=127.0.0.1 ` +
      `-c unix_socket_directories=${socketDir}` +
      (fencedReadOnly ? ' -c default_transaction_read_only=on' : '');
    pgCtl(['-l', join(work, 'postgres.log'), '-w', '-t', '60',
      '-o', opts, 'start']);
    state.pgUp = true;
  }

  // --- PostgreSQL 16 primary: hostssl + SCRAM only on TCP.
  ev.doc.pgVersion = runCmd(join(bin, 'postgres'), ['--version'])
    .stdout.trim().replace(/^postgres \(PostgreSQL\) /, '');
  runCmd(join(bin, 'initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust',
    '-E', 'UTF8', '--no-instructions']);
  const certFile = join(work, 'server.crt'), keyFile = join(work, 'server.key');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048',
    '-keyout', keyFile, '-out', certFile, '-days', '2', '-nodes',
    '-subj', '/CN=localhost', '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1'],
    { stdio: 'pipe' });
  chmodSync(keyFile, 0o600);
  appendFileSync(join(data, 'postgresql.conf'), `
port = ${pgPort}
listen_addresses = '127.0.0.1'
unix_socket_directories = '${socketDir}'
wal_level = replica
max_wal_senders = 5
max_replication_slots = 5
hot_standby = on
wal_keep_size = 256MB
max_connections = 50
ssl = on
ssl_cert_file = '${certFile}'
ssl_key_file = '${keyFile}'
password_encryption = 'scram-sha-256'
`);
  const hbaNormal = [
    'local all all trust',
    'hostssl replication replicator 127.0.0.1/32 scram-sha-256',
    'hostssl praesidium praesidium_app 127.0.0.1/32 scram-sha-256',
    'host all all 0.0.0.0/0 reject',
    'host all all ::/0 reject', ''].join('\n');
  writeFileSync(join(data, 'pg_hba.conf'), hbaNormal);
  startPg();
  await adminSql(`ALTER ROLE postgres PASSWORD ${sqlLiteral(secret)}`);
  await adminSql(`CREATE ROLE replicator WITH REPLICATION LOGIN ` +
    `PASSWORD ${sqlLiteral(secret)}`);
  await adminSql(`CREATE ROLE praesidium_app LOGIN ` +
    `PASSWORD ${sqlLiteral(secret)}`);
  await adminSql('CREATE DATABASE praesidium OWNER praesidium_app');
  { const pool = new pg.Pool(poolConfig({ host: '127.0.0.1', port: pgPort,
      user: 'praesidium_app', password: secret, ssl: true,
      timeoutMs: 15000 }));
    guardPool(pool);
    await new PostgresGuardStore(pool).init();
    await pool.query(FENCING_EPOCH_SQL);
    await pool.end().catch(() => {}); }
  await adminSql('CHECKPOINT');
  ev.check('primary PostgreSQL 16 up (hostssl+SCRAM, schema initialized)',
    /^16\./.test(ev.doc.pgVersion), `version=${ev.doc.pgVersion}`);
  ev.snapshot('primary-ready', await snapshot());

  // --- Partition proxy in front of PG + signed control endpoint.
  const proxy = new TcpProxy(pgPort);
  await proxy.listen();
  const appConnLocal = { host: '127.0.0.1', port: pgPort,
    user: 'praesidium_app', password: secret, ssl: true };
  const actions = {
    'GET /status': async () => snapshot(),
    'POST /partition': async body => {
      if (body.severed) { proxy.sever(); state.partitionSevered = true; }
      else { proxy.heal(); state.partitionSevered = false; }
      ev.event(`partition ${body.severed ? 'SEVERED' : 'healed'}`,
        'replication+app path via TcpProxy');
      return snapshot();
    },
    'POST /probe-write': async body => {
      const r = await reserveOnce(appConnLocal, String(body.key),
        { sync: body.sync === 'remote_apply' ? 'remote_apply' : 'local',
          timeoutMs: Math.min(Number(body.timeoutMs || 5000), 30000),
          label: 'primary-local-app' });
      ev.event('probe-write', `${body.key} sync=${body.sync} ` +
        JSON.stringify(r));
      return { result: r };
    },
    'POST /kill-pg': async () => {
      const pid = Number(readFileSync(join(data, 'postmaster.pid'), 'utf8')
        .split('\n')[0]);
      process.kill(pid, 'SIGKILL');
      state.pgUp = false; state.phase = 'primary-killed';
      ev.event('primary postmaster SIGKILL', `pid=${pid}`);
      await waitFor('primary port dead', async () => {
        try { await adminSql('SELECT 1'); return false; }
        catch { return true; }
      }, 30000, 500).catch(() => null);
      return snapshot();
    },
    'POST /restart-pg': async body => {
      // Fenced restart: read-only transactions, proxy healed so the
      // standby probe reaches the old primary and is rejected by
      // the server itself, not merely by the partition.
      proxy.heal(); state.partitionSevered = false;
      startPg({ fencedReadOnly: body.fenced !== false });
      state.fenced = body.fenced !== false;
      state.phase = 'old-primary-restarted-fenced';
      await adminSql('CHECKPOINT').catch(() => {});
      const snap = await snapshot();
      ev.snapshot('old-primary-restarted', snap);
      ev.event('old primary restarted fenced (read-only)',
        `timeline=${snap.timeline}`);
      return snap;
    },
    'POST /fence-hba': async () => {
      writeFileSync(join(data, 'pg_hba.conf'), [
        'local all all trust',
        'hostssl all all 0.0.0.0/0 reject',
        'host all all 0.0.0.0/0 reject',
        'host all all ::/0 reject', ''].join('\n'));
      await adminSql('SELECT pg_reload_conf()');
      ev.event('fence-hba applied', 'all TCP connections reject');
      return snapshot();
    },
    'POST /stop-pg': async () => {
      proxy.sever(); state.partitionSevered = true;
      pgCtl(['-m', 'immediate', '-w', '-t', '30', 'stop'],
        { allowFail: true });
      state.pgUp = false; state.phase = 'old-primary-stopped';
      ev.event('old primary stopped immediate + partition severed');
      return snapshot();
    },
    'POST /done': async body => {
      state.donePayload = body;
      ev.event('standby done received', JSON.stringify(body).slice(0, 300));
      resolveDone(body);
      return { ok: true };
    },
  };
  const control = createHttpServer((req, res) => {
    const chunks = [];
    req.on('data', c => { chunks.push(c);
      if (Buffer.concat(chunks).length > 65536) req.destroy(); });
    req.on('end', async () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      const send = (status, obj) => {
        const text = JSON.stringify(obj);
        res.writeHead(status, { 'content-type': 'application/json',
          'x-chaos-signature': signBody(secret, text) });
        res.end(text);
      };
      const ok = verifyControl(secret, req.headers['x-chaos-ts'],
        req.method, req.url, bodyText, req.headers['x-chaos-signature']);
      if (!ok) { state.authFailures++; return send(401, { error: 'unauthorized' }); }
      const handler = actions[`${req.method} ${req.url}`];
      if (!handler) return send(404, { error: 'unknown action' });
      try {
        const body = bodyText ? JSON.parse(bodyText) : {};
        send(200, await handler(body));
      } catch (e) {
        send(500, { error: String(e?.message || e).slice(0, 500) });
      }
    });
  });
  await new Promise((res, rej) => {
    control.once('error', rej);
    control.listen(controlPort, '127.0.0.1', res);
  });

  // --- cloudflared quick tunnels (supervised) + issue rendezvous.
  // cloudflared reconnects internally on edge drops and keeps its
  // hostname; if the process itself exits, the restart gets a NEW
  // trycloudflare hostname, so every hostname change republishes
  // the rendezvous at the next sequence number and the standby
  // watcher re-points its `cloudflared access tcp` listeners.
  const tunnels = [];
  let publishChain = Promise.resolve();
  let publishedPair = '';
  function maybePublishRendezvous() {
    const pair = transport === TRANSPORT_DIRECT
      ? `direct:${proxy.port}:${controlPort}`
      : `${state.pgTunnelHostname}|${state.controlTunnelHostname}`;
    if (transport !== TRANSPORT_DIRECT &&
        (!state.pgTunnelHostname || !state.controlTunnelHostname))
      return publishChain;
    if (pair === publishedPair) return publishChain;
    publishedPair = pair;
    publishChain = publishChain.catch(() => {}).then(async () => {
      const seq = state.rendezvousSeq + 1;
      const payload = transport === TRANSPORT_DIRECT
        ? { seq, transport,
            pgEndpoint: `127.0.0.1:${proxy.port}`,
            controlEndpoint: `127.0.0.1:${controlPort}`,
            publishedAt: nowIso() }
        : { seq, transport,
            pgHostname: state.pgTunnelHostname,
            controlHostname: state.controlTunnelHostname,
            publishedAt: nowIso() };
      let lastErr = null;
      for (let attempt = 1; attempt <= 5; attempt++) {
        try {
          const backend = await publishRendezvous(seq, payload);
          state.rendezvousSeq = seq;
          state.rendezvousBackend = backend;
          ev.doc.tunnels = { ...payload, backend };
          ev.event('rendezvous published',
            `seq=${seq} backend=${backend} ` +
            (transport === TRANSPORT_DIRECT
              ? `pg=${payload.pgEndpoint} ` +
                `control=${payload.controlEndpoint}`
              : `pg=${payload.pgHostname} ` +
                `control=${payload.controlHostname}`));
          ev.flush();
          return;
        } catch (e) {
          lastErr = e;
          ev.event('rendezvous publish attempt failed',
            `seq=${seq} attempt=${attempt} ${e.message}`);
          await sleep(5000 * attempt);
        }
      }
      publishedPair = '';
      throw lastErr;
    });
    return publishChain;
  }
  function startTunnel(label, localPort, flag, hostnameField) {
    const tunnel = { label, restarts: 0, child: null, stopping: false };
    const launch = () => {
      const child = spawn(cloudflaredBin(),
        ['tunnel', '--url', `tcp://127.0.0.1:${localPort}`,
         '--no-autoupdate', '--protocol', 'http2'],
        { stdio: ['ignore', 'pipe', 'pipe'] });
      tunnel.child = child;
      let buf = '';
      const onData = d => {
        buf += String(d);
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines.filter(Boolean))
          console.log(`[cloudflared:${label}] ${line.slice(0, 300)}`);
        const host = parseQuickTunnelHostname(buf) ||
          parseQuickTunnelHostname(lines.join('\n'));
        if (host && state[hostnameField] !== host) {
          state[hostnameField] = host;
          state[flag] = true;
          ev.event(`cloudflared quick tunnel ${label} up`,
            `${host} -> tcp://127.0.0.1:${localPort}`);
          maybePublishRendezvous().catch(e =>
            ev.event('rendezvous republish failed', e.message));
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', e => {
        state[flag] = false;
        ev.event(`cloudflared tunnel ${label} spawn error`, e.message);
      });
      child.on('exit', (code, signal) => {
        state[flag] = false;
        if (tunnel.stopping) return;
        tunnel.restarts++;
        ev.event(`cloudflared tunnel ${label} exited`,
          `code=${code} signal=${signal} restart=${tunnel.restarts} ` +
          '(restart gets a new hostname; rendezvous seq+1)');
        if (Date.now() - t0 < deadlineMs)
          setTimeout(launch,
            Math.min(2000 * tunnel.restarts, 15000));
      });
    };
    launch();
    tunnels.push(tunnel);
    return tunnel;
  }
  if (transport === TRANSPORT_DIRECT) {
    state.tunnelPgUp = true;
    state.tunnelControlUp = true;
    ev.event('direct local-smoke transport (no cloudflared)',
      `pg=127.0.0.1:${proxy.port} control=127.0.0.1:${controlPort}`);
  } else {
    startTunnel('pg', proxy.port, 'tunnelPgUp', 'pgTunnelHostname');
    startTunnel('control', controlPort, 'tunnelControlUp',
      'controlTunnelHostname');
  }
  state.phase = 'waiting-standby';
  try {
    await waitFor('both tunnels up + rendezvous published',
      async () => {
        await maybePublishRendezvous();
        return state.tunnelPgUp && state.tunnelControlUp &&
          state.rendezvousSeq >= 0;
      }, 180000, 1000);
  } catch (e) {
    ev.check('tunnels up + rendezvous published',
      false, `${e.message}; backend=${state.rendezvousBackend} ` +
      `pg=${state.pgTunnelHostname} ` +
      `control=${state.controlTunnelHostname}`);
    await closeRendezvous().catch(() => {});
    throw e;
  }
  ev.check('tunnels up + rendezvous published',
    true, transport === TRANSPORT_DIRECT
      ? 'direct local-smoke endpoints via rendezvous file'
      : `pg=${state.pgTunnelHostname} ` +
        `control=${state.controlTunnelHostname} ` +
        `backend=${state.rendezvousBackend} ` +
        `seq=${state.rendezvousSeq}`);

  // Enable synchronous standby only once it is actually streaming,
  // otherwise every sync commit waits forever (local-harness rule).
  (async () => {
    try {
      await waitFor('standby streaming', async () => {
        const rows = await adminSql(
          'SELECT state FROM pg_stat_replication').catch(() => []);
        return rows.some(r => r.state === 'streaming');
      }, deadlineMs - (Date.now() - t0), 2000);
      await adminSql(`ALTER SYSTEM SET synchronous_standby_names = ` +
        `'FIRST 1 (standby1)'`);
      await adminSql('SELECT pg_reload_conf()');
      state.syncEnabled = true;
      await waitFor('standby sync_state=sync', async () => {
        const rows = await adminSql(
          'SELECT sync_state FROM pg_stat_replication').catch(() => []);
        return rows.some(r => r.sync_state === 'sync');
      }, 120000, 1000);
      state.phase = 'sync-replication';
      ev.check('synchronous standby streaming (sync_state=sync)', true);
      ev.snapshot('sync-replication', await snapshot());
    } catch (e) {
      ev.check('synchronous standby streaming (sync_state=sync)', false,
        e.message);
    }
  })();

  const heartbeat = setInterval(() => {
    console.log(`[primary] waiting phase=${state.phase} ` +
      `elapsed=${Math.round((Date.now() - t0) / 1000)}s ` +
      `authFailures=${state.authFailures}`);
  }, 30000);
  let done = null;
  try {
    done = await Promise.race([donePromise,
      sleep(Math.max(deadlineMs - (Date.now() - t0), 1000))
        .then(() => null)]);
  } finally {
    clearInterval(heartbeat);
  }
  try {
    const b = await closeRendezvous();
    if (b === 'github-issue')
      ev.event('rendezvous issue closed + body redacted');
  } catch (e) {
    ev.event('rendezvous issue close failed', e.message);
  }
  ev.check('standby completed scenario and reported done', !!done,
    done ? JSON.stringify(done).slice(0, 300) :
      `no done within deadline ${deadlineMs / 60000}m`);
  if (done) ev.check('standby verdict ok', done.ok === true,
    `duplicate=${done.duplicate} lostAcked=${done.lostAcked}`);
  ev.snapshot('primary-final', await snapshot());
  const summary = ev.finish({ doneReceived: !!done,
    standbyOk: done?.ok === true, authFailures: state.authFailures });
  for (const t of tunnels) { t.stopping = true; t.child?.kill('SIGTERM'); }
  proxy.close();
  control.close();
  if (state.pgUp)
    pgCtl(['-m', 'immediate', '-w', '-t', '30', 'stop'],
      { allowFail: true });
  console.log(`PHYSICAL-CHAOS PRIMARY ${summary.ok ? 'PASS' : 'FAIL'}: ` +
    `${summary.passed}/${summary.total} checks`);
  return summary.ok ? 0 : 1;
}

// ---------- standby role (runner VM B; scenario driver)
async function runStandby(args) {
  const secret = requireSecret();
  const bin = pgBinDir();
  const transport = transportMode();
  const deadlineMs = Number(process.env.PRAESIDIUM_CHAOS_DEADLINE_MIN || 20)
    * 60000;
  const t0 = Date.now();
  const remaining = () => deadlineMs - (Date.now() - t0);
  const ev = new Evidence('standby', args.out, transport);
  ev.doc.host = await hostEvidence();
  ev.doc.pgVersion = runCmd(join(bin, 'postgres'), ['--version'])
    .stdout.trim().replace(/^postgres \(PostgreSQL\) /, '');
  ev.flush();
  const work = process.env.PRAESIDIUM_CHAOS_WORKDIR ||
    mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(),
      'physical-chaos-standby-'));
  mkdirSync(work, { recursive: true });
  const data = join(work, 'data'), socketDir = join(work, 'socket');
  mkdirSync(socketDir, { recursive: true });
  const localPort = await freePort();
  // Local ends of the two `cloudflared access tcp` listeners;
  // PostgreSQL conninfo/app/control all point at these, so a
  // rendezvous hostname rotation only restarts the access
  // processes and replication reconnects to the same local port.
  const pgAccessPort = await freePort();
  const controlAccessPort = await freePort();
  let tunnelAppConn = null, controlEndpoint = null;
  let rendezvousSeq = -1, rendezvousWatcher = null;
  const accessProcs = {};
  function startAccess(label, hostname, listenPort) {
    const proc = { label, hostname, listenPort, child: null,
      restarts: 0, stopping: false };
    accessProcs[label] = proc;
    const launch = () => {
      const child = spawn(cloudflaredBin(),
        ['access', 'tcp', '--hostname', hostname,
         '--url', `127.0.0.1:${listenPort}`],
        { stdio: ['ignore', 'pipe', 'pipe'] });
      proc.child = child;
      const onData = d => {
        for (const line of String(d).split('\n').filter(Boolean))
          console.log(`[access:${label}] ${line.slice(0, 300)}`);
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', e => ev.event(
        `cloudflared access ${label} spawn error`, e.message));
      child.on('exit', (code, signal) => {
        if (proc.stopping) return;
        proc.restarts++;
        ev.event(`cloudflared access ${label} exited`,
          `code=${code} signal=${signal} restart=${proc.restarts}`);
        if (Date.now() - t0 < deadlineMs)
          setTimeout(launch, Math.min(2000 * proc.restarts, 15000));
      });
    };
    launch();
    return proc;
  }
  function repointAccess(label, hostname, listenPort) {
    const old = accessProcs[label];
    if (old?.hostname === hostname) return;
    if (old) { old.stopping = true; old.child?.kill('SIGTERM'); }
    startAccess(label, hostname, listenPort);
  }
  const waitListener = (port, label) => waitFor(
    `${label} access listener 127.0.0.1:${port}`, () =>
      new Promise(res => {
        const sock = netConnect(port, '127.0.0.1');
        sock.once('connect', () => { sock.destroy(); res(true); });
        sock.once('error', () => res(false));
      }), 60000, 500);
  const { pg } = await loadPg();

  async function control(method, path, bodyObj = null, timeoutMs = 30000) {
    const body = bodyObj === null ? '' : JSON.stringify(bodyObj);
    const ts = String(Date.now());
    const r = await fetch(`http://${controlEndpoint.host}:` +
      `${controlEndpoint.port}${path}`,
      { method, body: body || undefined,
        headers: { 'content-type': 'application/json',
          'x-chaos-ts': ts,
          'x-chaos-signature':
            signControl(secret, ts, method, path, body) },
        signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text();
    const sig = r.headers.get('x-chaos-signature') || '';
    if (!/^[0-9a-f]{64}$/.test(sig) ||
        !timingSafeEqual(Buffer.from(signBody(secret, text)),
          Buffer.from(sig)))
      throw new Error(`control ${method} ${path}: bad response signature`);
    const obj = JSON.parse(text);
    if (!r.ok) throw new Error(`control ${method} ${path}: ` +
      `${r.status} ${obj.error || text.slice(0, 200)}`);
    return obj;
  }
  const localAppConn = { host: socketDir, port: localPort,
    user: 'praesidium_app', password: secret, ssl: false };
  const localAdmin = async (text, params) => {
    const p = new pg.Pool({ host: socketDir, port: localPort,
      user: 'postgres', database: 'praesidium', max: 2,
      connectionTimeoutMillis: 3000, query_timeout: 10000,
      options: '-c synchronous_commit=local' });
    guardPool(p);
    try { return (await p.query(text, params)).rows; }
    finally { p.end().catch(() => {}); }
  };
  const localSnapshot = async label => {
    try {
      const [row] = await localAdmin(`
        SELECT pg_is_in_recovery() AS in_recovery,
          current_setting('server_version') AS version,
          CASE WHEN pg_is_in_recovery()
            THEN pg_last_wal_replay_lsn()
            ELSE pg_current_wal_lsn() END::text AS wal_lsn,
          pg_last_wal_replay_lsn()::text AS replay_lsn,
          (SELECT timeline_id FROM pg_control_checkpoint()) AS timeline`);
      const snap = { inRecovery: row.in_recovery, version: row.version,
        walLsn: row.wal_lsn, replayLsn: row.replay_lsn,
        timeline: Number(row.timeline) };
      ev.snapshot(label, snap);
      return snap;
    } catch (e) {
      ev.snapshot(label, { error: String(e?.message || e).slice(0, 200) });
      return null;
    }
  };
  const localRowCount = async key =>
    Number((await localAdmin(rowCountSql, [key]))[0].n);
  const tunnelRowCount = async key =>
    Number((await queryOnce(tunnelAppConn, rowCountSql, [key]))[0].n);

  const ackedKeys = new Set();    // acked + verified caught up pre-kill
  const expectedKeys = new Set(); // exactly one row must survive
  // Acknowledged-writes ledger: only remote_apply acks (the client
  // was told the standby applied it). Ambiguous/no-ack attempts are
  // deliberately excluded — they resolve by same-key retry.
  const syncAckedKeys = new Set();
  let partitionCycles = 0, lostSyncAcked = 0;
  const fencingEpoch = { initial: 1, afterFailover: null,
    staleRefused: false, oldPrimaryEpoch: null };
  let duplicate = 0, lostAcked = 0, oldTimeline = null,
    newTimeline = null, failoverMs = null, pgStarted = false;
  const pgCtl = (ctlArgs, opts) => runCmd(join(bin, 'pg_ctl'),
    ['-D', data, ...ctlArgs], opts);

  try {
    // S0: rendezvous (GitHub issue) -> access -> control status.
    const payload0 = await pollRendezvous(0,
      { timeoutMs: Math.min(600000, remaining()),
        intervalMs: 5000,
        onError: e => console.log(
          `[standby] rendezvous fetch: ${e.message}`) });
    rendezvousSeq = payload0.seq ?? 0;
    ev.doc.tunnels = { ...payload0, backend: rendezvousBackend() };
    ev.flush();
    if (transport === TRANSPORT_DIRECT) {
      const parseEp = ep => {
        const [host, port] = String(ep).split(':');
        return { host, port: Number(port) };
      };
      const pgEp = parseEp(payload0.pgEndpoint);
      controlEndpoint = parseEp(payload0.controlEndpoint);
      tunnelAppConn = { host: pgEp.host, port: pgEp.port,
        user: 'praesidium_app', password: secret, ssl: true };
    } else {
      if (!payload0.pgHostname || !payload0.controlHostname)
        throw new Error('rendezvous payload missing tunnel ' +
          `hostnames: ${JSON.stringify(payload0).slice(0, 200)}`);
      startAccess('pg', payload0.pgHostname, pgAccessPort);
      startAccess('control', payload0.controlHostname,
        controlAccessPort);
      await waitListener(pgAccessPort, 'pg');
      await waitListener(controlAccessPort, 'control');
      tunnelAppConn = { host: '127.0.0.1', port: pgAccessPort,
        user: 'praesidium_app', password: secret, ssl: true };
      controlEndpoint = { host: '127.0.0.1',
        port: controlAccessPort };
      // Watch for hostname rotation (primary cloudflared restart
      // republishes at seq+1); re-point access listeners in place.
      rendezvousWatcher = setInterval(async () => {
        try {
          const next = await fetchRendezvous(rendezvousSeq + 1);
          if (!next?.pgHostname || !next?.controlHostname) return;
          rendezvousSeq = next.seq ?? rendezvousSeq + 1;
          ev.doc.tunnels = { ...next, backend: rendezvousBackend() };
          ev.event('rendezvous rotation received',
            `seq=${rendezvousSeq} pg=${next.pgHostname} ` +
            `control=${next.controlHostname}`);
          repointAccess('pg', next.pgHostname, pgAccessPort);
          repointAccess('control', next.controlHostname,
            controlAccessPort);
          ev.flush();
        } catch (e) {
          console.log(`[standby] rendezvous watcher: ${e.message}`);
        }
      }, 10000);
    }
    ev.check('S0 rendezvous resolved + tunnel endpoints up', true,
      transport === TRANSPORT_DIRECT
        ? `direct pg=${payload0.pgEndpoint} ` +
          `control=${payload0.controlEndpoint}`
        : `pg=${payload0.pgHostname} ` +
          `control=${payload0.controlHostname} ` +
          `backend=${rendezvousBackend()} seq=${rendezvousSeq}`);
    const status0 = await waitFor(
      'primary control + PG via cloudflared tunnels',
      async () => {
        const s = await control('GET', '/status', null, 10000);
        return s.pgUp && s.tunnelPgUp && s.tunnelControlUp ? s : null;
      }, Math.min(600000, remaining()), 5000);
    ev.snapshot('primary-status-initial', status0);
    // Hostname/machine-id are image-baked on GitHub runners (run
    // 51718280289: identical on both VMs) — recorded, not a
    // criterion. Distinct boot_id + distinct egress = separate VMs.
    ev.check('S0 two separate runner VMs (distinct boot_id + ' +
      'distinct egress IP; hostname/machine-id recorded only)',
      isDistinctVm(status0.host, ev.doc.host),
      `primary boot=${status0.host.bootId} ` +
      `egress=${status0.host.egressIp} ` +
      `host=${status0.host.hostname} ` +
      `machineIdSha=${String(status0.host.machineIdSha256)
        .slice(0, 12)}; standby boot=${ev.doc.host.bootId} ` +
      `egress=${ev.doc.host.egressIp} ` +
      `host=${ev.doc.host.hostname} ` +
      `machineIdSha=${String(ev.doc.host.machineIdSha256)
        .slice(0, 12)} (chassis/AZ anti-affinity NOT guaranteed)`);
    ev.check('S0 PostgreSQL 16 both runners',
      /^16\./.test(status0.pgVersion) && /^16\./.test(ev.doc.pgVersion),
      `primary=${status0.pgVersion} standby=${ev.doc.pgVersion}`);

    // pg_basebackup -R over the tunnel (hostssl+SCRAM, slot).
    const pgpass = join(work, '.pgpass');
    writeFileSync(pgpass,
      `${tunnelAppConn.host}:${tunnelAppConn.port}:replication:` +
      `replicator:${secret}\n` +
      `${tunnelAppConn.host}:${tunnelAppConn.port}:postgres:` +
      `replicator:${secret}\n`);
    chmodSync(pgpass, 0o600);
    const conninfo = `host=${tunnelAppConn.host} ` +
      `port=${tunnelAppConn.port} ` +
      `user=replicator dbname=postgres sslmode=require ` +
      `passfile=${pgpass} application_name=standby1 connect_timeout=15`;
    let backupOk = false, slotName = null;
    for (let attempt = 1; attempt <= 3 && !backupOk; attempt++) {
      rmSync(data, { recursive: true, force: true });
      // Fresh slot name per attempt: a failed attempt may already
      // have created its slot on the primary.
      slotName = `standby1_slot_${attempt}`;
      const r = runCmd(join(bin, 'pg_basebackup'),
        ['-d', conninfo, '-D', data, '-Fp', '-Xs', '-R', '-C',
         '-S', slotName, '-v'],
        { allowFail: true, env: { PGPASSFILE: pgpass } });
      backupOk = r.status === 0;
      ev.event(`pg_basebackup attempt ${attempt}`,
        backupOk ? 'ok' : (r.stderr || '').slice(-400));
      if (!backupOk) await sleep(10000);
    }
    if (!backupOk) throw new Error('pg_basebackup via tunnel failed 3x');
    // Base backup copies primary config (cert paths, port, socket):
    // override for this runner. Last setting in file wins.
    appendFileSync(join(data, 'postgresql.conf'), `
port = ${localPort}
listen_addresses = '127.0.0.1'
unix_socket_directories = '${socketDir}'
ssl = off
hot_standby = on
`);
    appendFileSync(join(data, 'postgresql.auto.conf'),
      `primary_conninfo = '${conninfo}'\n` +
      `primary_slot_name = '${slotName}'\n`);
    pgCtl(['-l', join(work, 'postgres.log'), '-w', '-t', '60',
      '-o', `-p ${localPort} -c listen_addresses=127.0.0.1 ` +
        `-c unix_socket_directories=${socketDir}`, 'start']);
    pgStarted = true;
    await waitFor('standby in recovery',
      async () => (await localAdmin(
        'SELECT pg_is_in_recovery() AS r'))[0].r === true, 60000);
    const syncStatus = await waitFor('sync replication via control',
      async () => {
        const s = await control('GET', '/status', null, 10000);
        return s.replication?.some(r => r.state === 'streaming' &&
          r.sync_state === 'sync') ? s : null;
      }, Math.min(180000, remaining()), 2000);
    ev.snapshot('sync-replication', syncStatus);
    ev.check('S0 standby streaming synchronous replication over tunnel',
      true, `replication=${JSON.stringify(syncStatus.replication)}`);
    await localSnapshot('standby-streaming');

    // S1: synchronous writes acked only after standby apply.
    for (const key of ['phys-sync-1', 'phys-sync-2', 'phys-sync-3']) {
      const r = await reserveOnce(tunnelAppConn, key,
        { sync: 'remote_apply', timeoutMs: 30000, label: 'standby-app' });
      ev.check(`S1 sync reserve ${key} acked (remote_apply)`,
        r.reserved, JSON.stringify(r));
      if (r.reserved) { ackedKeys.add(key); expectedKeys.add(key);
        syncAckedKeys.add(key); }
      ev.check(`S1 ${key} already applied on standby at ack`,
        (await localRowCount(key)) === 1);
    }
    let r = await reserveOnce(tunnelAppConn, 'phys-sync-1',
      { sync: 'remote_apply', timeoutMs: 30000, label: 'standby-app-B' });
    ev.check('S1 duplicate sync key blocked', !r.reserved && r.blocked,
      JSON.stringify(r));

    // S1E: fencing epoch — current epoch writes, stale/future refused.
    r = await reserveWithEpoch(tunnelAppConn, 'phys-epoch-1',
      { epoch: 1, sync: 'remote_apply', timeoutMs: 30000,
        label: 'epoch-app' });
    ev.check('S1E reserve at current fencing epoch 1 acked (sync)',
      r.reserved && r.currentEpoch === 1, JSON.stringify(r));
    if (r.reserved) { ackedKeys.add('phys-epoch-1');
      expectedKeys.add('phys-epoch-1');
      syncAckedKeys.add('phys-epoch-1'); }
    r = await reserveWithEpoch(tunnelAppConn, 'phys-epoch-stale',
      { epoch: 0, sync: 'remote_apply', timeoutMs: 15000,
        label: 'stale-epoch-app' });
    ev.check('S1E stale/invalid epoch writer refused, no row created',
      !r.reserved && r.fenced === true
        && (await tunnelRowCount('phys-epoch-stale')) === 0,
      JSON.stringify(r));
    r = await reserveWithEpoch(tunnelAppConn, 'phys-epoch-future',
      { epoch: 2, sync: 'remote_apply', timeoutMs: 15000,
        label: 'future-epoch-app' });
    ev.check('S1E future epoch writer refused, no row created',
      !r.reserved && r.fenced === true
        && r.reason === 'FENCING_EPOCH_FUTURE'
        && (await tunnelRowCount('phys-epoch-future')) === 0,
      JSON.stringify(r));

    // S2: replica lag (replay paused on standby VM).
    await localAdmin('SELECT pg_wal_replay_pause()');
    r = await reserveOnce(tunnelAppConn, 'phys-lag-async',
      { sync: 'local', timeoutMs: 30000 });
    ev.check('S2 async reserve acked on primary during lag', r.reserved,
      JSON.stringify(r));
    await sleep(2000);
    ev.check('S2 lag observable: async row absent on standby ' +
      '(replica reads unsafe for guard)',
      (await localRowCount('phys-lag-async')) === 0);
    r = await reserveOnce(tunnelAppConn, 'phys-lag-sync',
      { sync: 'remote_apply', timeoutMs: 5000 });
    ev.check('S2 sync reserve during lag fail-closed (no ack)',
      !r.reserved, JSON.stringify(r));
    await localAdmin('SELECT pg_wal_replay_resume()');
    await waitFor('standby catch-up after lag', async () =>
      (await localRowCount('phys-lag-async')) === 1 &&
      (await localRowCount('phys-lag-sync')) === 1, 60000);
    ackedKeys.add('phys-lag-async');
    expectedKeys.add('phys-lag-async'); expectedKeys.add('phys-lag-sync');
    ev.check('S2 after resume both lag keys applied exactly once', true);
    r = await reserveOnce(tunnelAppConn, 'phys-lag-sync',
      { sync: 'remote_apply', timeoutMs: 30000 });
    ev.check('S2 ambiguous sync attempt resolves exactly once ' +
      '(same-key retry blocked)', !r.reserved && r.blocked &&
      (await localRowCount('phys-lag-sync')) === 1, JSON.stringify(r));
    await localSnapshot('after-lag');

    // S3: repeated bidirectional partition cycles (25 Dec 2026
    // strengthening: 3x sever/heal, not one). Each cycle severs the
    // primary TcpProxy — app->primary and primary->standby
    // replication both die — then heals and proves exactly-once
    // catch-up before the next cycle starts.
    for (let cycle = 1; cycle <= 3; cycle++) {
      const appKey = `phys-part${cycle}-app`;
      const asyncKey = `phys-part${cycle}-async`;
      const syncKey = `phys-part${cycle}-sync`;
      await control('POST', '/partition', { severed: true });
      r = await reserveOnce(tunnelAppConn, appKey,
        { sync: 'remote_apply', timeoutMs: 5000 });
      ev.check(`S3 cycle ${cycle}: app reserve during partition ` +
        'fail-closed (no ack)', !r.reserved, JSON.stringify(r));
      await waitFor('replication sender gone on primary', async () => {
        const st = await control('GET', '/status', null, 10000);
        return (st.replication?.length ?? 0) === 0 ? st : null;
      }, 60000, 2000).catch(() => null);
      const partStatus = await control('GET', '/status');
      ev.snapshot(`during-partition-cycle-${cycle}`, partStatus);
      ev.check(`S3 cycle ${cycle}: replication severed both ` +
        'directions (no sender on primary)',
        (partStatus.replication?.length ?? 0) === 0,
        JSON.stringify(partStatus.replication));
      const probeAsync = await control('POST', '/probe-write',
        { key: asyncKey, sync: 'local', timeoutMs: 15000 }, 60000);
      ev.check(`S3 cycle ${cycle}: primary-local async write acked ` +
        'during partition (at-risk window, labelled)',
        probeAsync.result.reserved === true,
        JSON.stringify(probeAsync.result));
      await sleep(2000);
      ev.check(`S3 cycle ${cycle}: at-risk row absent on standby ` +
        'during partition', (await localRowCount(asyncKey)) === 0);
      const probeSync = await control('POST', '/probe-write',
        { key: syncKey, sync: 'remote_apply', timeoutMs: 5000 },
        60000);
      ev.check(`S3 cycle ${cycle}: primary-local sync write ` +
        'fail-closed during partition',
        probeSync.result.reserved !== true,
        JSON.stringify(probeSync.result));
      await control('POST', '/partition', { severed: false });
      await waitFor('streaming + catch-up after partition heal',
        async () => {
          const st = await control('GET', '/status', null, 10000);
          return st.replication?.some(x => x.state === 'streaming')
            && (await localRowCount(asyncKey)) === 1
            && (await localRowCount(syncKey)) === 1 ? st : null;
        }, 120000, 2000);
      ackedKeys.add(asyncKey);
      expectedKeys.add(asyncKey); expectedKeys.add(syncKey);
      ev.check(`S3 cycle ${cycle}: after heal partition keys ` +
        'applied exactly once', true);
      ev.check(`S3 cycle ${cycle}: partition app attempt created ` +
        'no row', (await tunnelRowCount(appKey)) === 0);
      r = await reserveOnce(tunnelAppConn, appKey,
        { sync: 'remote_apply', timeoutMs: 30000 });
      ev.check(`S3 cycle ${cycle}: after heal same app key ` +
        'reserves exactly once',
        r.reserved && (await localRowCount(appKey)) === 1,
        JSON.stringify(r));
      if (r.reserved) {
        ackedKeys.add(appKey); expectedKeys.add(appKey);
        syncAckedKeys.add(appKey);
      }
      const dupCycle = await reserveOnce(tunnelAppConn, asyncKey,
        { sync: 'remote_apply', timeoutMs: 30000,
          label: 'post-heal-duplicate-probe' });
      ev.check(`S3 cycle ${cycle}: duplicate of healed at-risk key ` +
        'blocked', !dupCycle.reserved && dupCycle.blocked,
        JSON.stringify(dupCycle));
      partitionCycles = cycle;
      await localSnapshot(`after-partition-cycle-${cycle}`);
    }
    ev.check('S3 repeated partition cycles completed',
      partitionCycles === 3, `cycles=${partitionCycles}`);

    // S4: pre-crash sync writes, then SIGKILL primary + promote.
    for (const key of ['phys-crash-1', 'phys-crash-2', 'phys-crash-3']) {
      r = await reserveOnce(tunnelAppConn, key,
        { sync: 'remote_apply', timeoutMs: 30000 });
      if (!r.reserved) throw new Error(`pre-crash sync ${key} failed`);
      ackedKeys.add(key); expectedKeys.add(key);
      syncAckedKeys.add(key);
    }
    ev.check('S4 three sync reservations acked before crash', true);
    const preKillPrimary = await control('GET', '/status');
    const preKillStandby = await localSnapshot('pre-kill-standby');
    ev.snapshot('pre-kill-primary', preKillPrimary);
    oldTimeline = preKillPrimary.timeline;
    const killT0 = Date.now();
    await control('POST', '/kill-pg', {}, 60000);
    r = await reserveOnce(tunnelAppConn, 'phys-after-kill-probe',
      { sync: 'local', timeoutMs: 5000 });
    ev.check('S4 primary unreachable via tunnel after SIGKILL',
      !r.reserved, JSON.stringify(r));
    pgCtl(['-w', '-t', '60', 'promote']);
    await waitFor('standby promoted out of recovery', async () =>
      (await localAdmin('SELECT pg_is_in_recovery() AS r'))[0].r === false,
      60000);
    failoverMs = Date.now() - killT0;
    await localAdmin(`ALTER SYSTEM SET synchronous_standby_names = ''`)
      .catch(() => {});
    await localAdmin('SELECT pg_reload_conf()').catch(() => {});
    await localAdmin('CHECKPOINT');
    const promoted = await localSnapshot('promoted');
    newTimeline = promoted?.timeline;
    ev.check('S4 standby promoted after primary SIGKILL (manual ' +
      'pg_ctl promote; no automated failover claimed)',
      promoted?.inRecovery === false,
      `kill-to-promoted=${failoverMs}ms timeline ` +
      `${oldTimeline}->${newTimeline} replayLsn=${promoted?.replayLsn} ` +
      `preKillStandbyReplay=${preKillStandby?.replayLsn}`);
    for (const key of expectedKeys)
      if ((await localRowCount(key)) !== 1) lostAcked++;
    ev.check('S4 lost acknowledged reservations after failover = 0',
      lostAcked === 0, `lostAcked=${lostAcked}/${expectedKeys.size} keys`);
    for (const key of syncAckedKeys)
      if ((await localRowCount(key)) !== 1) lostSyncAcked++;
    ev.check('S4 lost synchronous-acknowledged writes = 0 ' +
      '(acked-writes ledger)',
      lostSyncAcked === 0,
      `lostSyncAcked=${lostSyncAcked}/${syncAckedKeys.size} ` +
      `sync-acked keys [${[...syncAckedKeys].join(', ')}]`);
    for (const key of expectedKeys) {
      const d = await reserveOnce(localAppConn, key,
        { sync: 'local', timeoutMs: 15000, label: 'post-failover-app' });
      if (d.reserved) duplicate++;
    }
    ev.check('S4 duplicate reservations allowed after failover = 0',
      duplicate === 0, `duplicate=${duplicate}/${expectedKeys.size} keys`);
    r = await reserveOnce(localAppConn, 'phys-after-failover',
      { sync: 'local', timeoutMs: 15000 });
    ev.check('S4 new reserve works on promoted standby', r.reserved,
      JSON.stringify(r));
    if (r.reserved) expectedKeys.add('phys-after-failover');

    // S4E: promotion bumps the fencing epoch; stale writers refused.
    await localAdmin('UPDATE praesidium_fencing_epoch SET epoch = 2 ' +
      'WHERE id = 1');
    fencingEpoch.afterFailover = 2;
    r = await reserveWithEpoch(localAppConn, 'phys-epoch-2',
      { epoch: 2, sync: 'local', timeoutMs: 15000,
        label: 'epoch2-app' });
    ev.check('S4E reserve at bumped fencing epoch 2 acked',
      r.reserved && r.currentEpoch === 2, JSON.stringify(r));
    if (r.reserved) expectedKeys.add('phys-epoch-2');
    r = await reserveWithEpoch(localAppConn, 'phys-epoch-stale-after',
      { epoch: 1, sync: 'local', timeoutMs: 15000,
        label: 'stale-epoch1-app' });
    fencingEpoch.staleRefused = !r.reserved && r.fenced === true
      && r.reason === 'FENCING_EPOCH_STALE';
    ev.check('S4E stale epoch-1 writer refused on new primary, ' +
      'no row created',
      fencingEpoch.staleRefused
        && (await localRowCount('phys-epoch-stale-after')) === 0,
      JSON.stringify(r));

    // S5: split-brain probe — old primary restarts fenced.
    const restarted = await control('POST', '/restart-pg',
      { fenced: true }, 120000);
    ev.snapshot('old-primary-restarted', restarted);
    ev.check('S5 old primary restarted fenced, divergent timeline',
      restarted.pgUp === true && restarted.fenced === true &&
      Number(restarted.timeline) < Number(newTimeline),
      `old timeline=${restarted.timeline} new=${newTimeline} ` +
      `oldLsn=${restarted.walLsn}`);
    r = await reserveOnce(tunnelAppConn, 'phys-after-failover',
      { sync: 'local', timeoutMs: 15000, label: 'stale-app' });
    ev.check('S5 split-brain duplicate on fenced old primary rejected ' +
      '(read-only server, not just partition)', !r.reserved,
      JSON.stringify(r));
    ev.check('S5 post-failover key absent on old primary',
      (await tunnelRowCount('phys-after-failover')) === 0);
    const [oldEpochRow] = await queryOnce(tunnelAppConn,
      'SELECT epoch FROM praesidium_fencing_epoch WHERE id = 1');
    fencingEpoch.oldPrimaryEpoch = Number(oldEpochRow?.epoch);
    ev.check('S5 old primary fencing epoch diverged (still 1 vs ' +
      'new primary 2; epoch alone cannot fence a server that ' +
      'never learns the bump — read-only/hba/stop still required)',
      fencingEpoch.oldPrimaryEpoch === 1
        && fencingEpoch.afterFailover === 2,
      `oldEpoch=${fencingEpoch.oldPrimaryEpoch}`);
    await control('POST', '/fence-hba', {}, 60000);
    let hbaError = null;
    try { await queryOnce(tunnelAppConn, 'SELECT 1', [], 10000); }
    catch (e) { hbaError = e; }
    ev.check('S5 fence-hba: old primary rejects TCP connections',
      !!hbaError && (hbaError.code === '28000' ||
        /pg_hba|reject/i.test(hbaError.message)),
      hbaError ? `${hbaError.code} ${hbaError.message}`.slice(0, 200)
        : 'connection unexpectedly succeeded');
    await control('POST', '/stop-pg', {}, 60000);
    r = await reserveOnce(tunnelAppConn, 'phys-after-failover',
      { sync: 'local', timeoutMs: 5000, label: 'stale-app' });
    ev.check('S5 after stop+sever old primary fail-closed',
      !r.reserved, JSON.stringify(r));

    // S6: final audit on surviving primary.
    const [audit] = await localAdmin(`
      SELECT count(*)::int AS rows,
        count(DISTINCT idempotency_key)::int AS keys
      FROM settleback_reservations
      WHERE idempotency_key LIKE 'phys-%'`);
    ev.check('S6 surviving primary one row per key, no duplicates',
      audit.rows === audit.keys && audit.rows === expectedKeys.size,
      `rows=${audit.rows} keys=${audit.keys} ` +
      `expected=${expectedKeys.size}`);
    await localSnapshot('final');
  } catch (e) {
    ev.check('standby scenario completed without fatal error', false,
      e?.stack || e);
  }
  const summary = ev.finish({ duplicate, lostAcked, lostSyncAcked,
    partitionCycles, fencingEpoch,
    syncAckedKeys: [...syncAckedKeys],
    ackedKeys: [...ackedKeys], expectedKeys: [...expectedKeys],
    oldTimeline, newTimeline, failoverMs });
  await control('POST', '/done',
    { ok: summary.ok, duplicate, lostAcked,
      passed: summary.passed, total: summary.total }, 30000)
    .catch(e => console.log(`done notify failed: ${e.message}`));
  if (rendezvousWatcher) clearInterval(rendezvousWatcher);
  for (const proc of Object.values(accessProcs)) {
    proc.stopping = true;
    proc.child?.kill('SIGTERM');
  }
  if (pgStarted)
    pgCtl(['-m', 'immediate', '-w', '-t', '30', 'stop'],
      { allowFail: true });
  console.log(`PHYSICAL-CHAOS STANDBY ${summary.ok ? 'PASS' : 'FAIL'}: ` +
    `${summary.passed}/${summary.total} checks ` +
    `duplicate=${duplicate} lostAcked=${lostAcked}`);
  return summary.ok ? 0 : 1;
}

// ---------- verdict role (third runner; needs both jobs)
async function runVerdict(args) {
  const read = p => { try { return JSON.parse(readFileSync(p, 'utf8')); }
    catch { return null; } };
  const verdict = verdictFromEvidence(read(args.primary),
    read(args.standby));
  const doc = { schemaVersion: 1, role: 'verdict', at: nowIso(),
    ...verdict };
  if (args.out) {
    mkdirSync(dirname(args.out), { recursive: true });
    writeFileSync(args.out, JSON.stringify(doc, null, 2));
  }
  for (const c of verdict.checks)
    console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}` +
      `${c.detail ? ' — ' + c.detail : ''}`);
  console.log(`PHYSICAL-MULTIHOST-CHAOS VERDICT ` +
    `${verdict.ok ? 'PASS' : 'FAIL'}: ${verdict.passed}/` +
    `${verdict.total} checks (${verdict.topology})`);
  return verdict.ok ? 0 : 1;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.role === 'primary') process.exit(await runPrimary(args));
  else if (args.role === 'standby') process.exit(await runStandby(args));
  else if (args.role === 'verdict') process.exit(await runVerdict(args));
  else {
    console.error('usage: physical-multihost-chaos.mjs ' +
      '--role primary|standby|verdict [--out evidence.json] ' +
      '[--primary p.json --standby s.json]');
    process.exit(2);
  }
}
if (process.argv[1] &&
    fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(e => {
    console.error('PHYSICAL-CHAOS ERROR:', e?.stack || e);
    process.exit(1);
  });
}

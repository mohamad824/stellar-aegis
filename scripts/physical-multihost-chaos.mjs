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
// bore.pub TCP tunnel on ports derived from run_id + run_attempt.
// A second bore tunnel carries an HMAC-signed control endpoint
// (partition on/off, kill-pg, restart fenced, fence-hba, stop,
// status, probe-write, done) that stays reachable while the
// replication/app path is partitioned. bore.pub is an untrusted
// third-party transport: PostgreSQL traffic is hostssl + SCRAM
// (sslmode=require, no CA pinning — see docs), control requests
// and responses are HMAC-SHA256 signed with the repo secret, and
// the database only ever holds synthetic chaos reservations.
// Promotion is manual (pg_ctl promote); no Patroni/etcd/STONITH,
// no quorum, no production failover automation is claimed.
//
// Roles: --role primary | standby | verdict
// Secret: PRAESIDIUM_CHAOS_PG_PASSWORD (repo secret; DB password
// for replicator/app/postgres roles and HMAC key for control).
// The secret value is never logged or written to evidence.
// See docs/TWO-RUNNER-CHAOS-20261225.md.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync,
  existsSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir, hostname } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const sha256 = s => createHash('sha256').update(s).digest('hex');
// Tunnel endpoint host; override only for local smoke/mirror.
const BORE_HOST = process.env.PRAESIDIUM_CHAOS_BORE_HOST || 'bore.pub';

// Deterministic bore.pub remote ports: both jobs derive the same
// pair from run_id + run_attempt, so a re-run (attempt+1) gets
// fresh ports if a previous attempt's port is still taken.
export function derivePorts(runId, runAttempt) {
  const base = 20000 + Number(
    (BigInt(runId) * 31n + BigInt(runAttempt) * 7919n) % 35000n);
  return { pgRemotePort: base, controlRemotePort: base + 1 };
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
    check('distinct hostnames (two runner VMs)',
      !!ph.hostname && !!sh.hostname && ph.hostname !== sh.hostname,
      `${ph.hostname} vs ${sh.hostname}`);
    check('distinct machine-id hashes',
      !!ph.machineIdSha256 && !!sh.machineIdSha256 &&
      ph.machineIdSha256 !== sh.machineIdSha256);
    check('distinct boot_ids',
      !!ph.bootId && !!sh.bootId && ph.bootId !== sh.bootId);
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
    check('promoted timeline > old primary timeline',
      Number(standby.summary?.newTimeline) >
        Number(standby.summary?.oldTimeline),
      `old=${standby.summary?.oldTimeline} ` +
      `new=${standby.summary?.newTimeline}`);
    check('primary received standby done(ok)',
      primary.summary?.doneReceived === true &&
      primary.summary?.standbyOk === true);
    check('egress IPs recorded both sides (may share NAT; ' +
      'distinctness not required)',
      !!ph.egressIp && !!sh.egressIp,
      `primary=${ph.egressIp} standby=${sh.egressIp}`);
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
  for (const url of ['https://api.ipify.org?format=json',
                     'https://checkip.amazonaws.com']) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
      const t = (await r.text()).trim();
      egressIp = url.includes('ipify') ? JSON.parse(t).ip : t;
      if (egressIp) break;
    } catch {}
  }
  return { hostname: hostname(),
    machineIdSha256: machineId ? sha256(machineId) : null,
    bootId: read('/proc/sys/kernel/random/boot_id'),
    egressIp, platform: process.platform, arch: process.arch,
    node: process.version };
}
class Evidence {
  constructor(role, outPath, ports) {
    this.outPath = outPath;
    this.doc = { schemaVersion: 1, role, startedAt: nowIso(),
      runId: process.env.PRAESIDIUM_CHAOS_RUN_ID ?? null,
      runAttempt: process.env.PRAESIDIUM_CHAOS_RUN_ATTEMPT ?? null,
      topology: 'two separate GitHub-hosted runner VMs; chassis/AZ ' +
        'anti-affinity NOT guaranteed',
      ports, host: null, pgVersion: null, snapshots: [], events: [],
      checks: [], summary: null };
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
  pool.on('error', () => {});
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
async function queryOnce(conn, text, params = [], timeoutMs = 10000) {
  const { pg } = await loadPg();
  const pool = new pg.Pool(poolConfig({ ...conn, timeoutMs }));
  pool.on('error', () => {});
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
  const ports = derivePorts(process.env.PRAESIDIUM_CHAOS_RUN_ID || '0',
    process.env.PRAESIDIUM_CHAOS_RUN_ATTEMPT || '1');
  if (process.env.PRAESIDIUM_CHAOS_PG_REMOTE_PORT)
    ports.pgRemotePort = Number(process.env.PRAESIDIUM_CHAOS_PG_REMOTE_PORT);
  if (process.env.PRAESIDIUM_CHAOS_CONTROL_REMOTE_PORT)
    ports.controlRemotePort =
      Number(process.env.PRAESIDIUM_CHAOS_CONTROL_REMOTE_PORT);
  const deadlineMs = Number(process.env.PRAESIDIUM_CHAOS_DEADLINE_MIN || 20)
    * 60000;
  const t0 = Date.now();
  const ev = new Evidence('primary', args.out, ports);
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
    partitionSevered: false, syncEnabled: false, borePgUp: false,
    boreControlUp: false, authFailures: 0, donePayload: null };
  let resolveDone;
  const donePromise = new Promise(r => { resolveDone = r; });
  const adminPool = () => {
    const p = new pg.Pool({ host: socketDir, port: pgPort,
      user: 'postgres', database: 'postgres', max: 2,
      connectionTimeoutMillis: 3000, query_timeout: 5000,
      options: '-c synchronous_commit=local' });
    p.on('error', () => {});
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
      syncEnabled: state.syncEnabled, borePgUp: state.borePgUp,
      boreControlUp: state.boreControlUp, host: ev.doc.host,
      pgVersion: ev.doc.pgVersion, ports };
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
    '-subj', '/CN=bore.pub', '-addext',
    'subjectAltName=DNS:bore.pub,DNS:localhost,IP:127.0.0.1'],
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
    pool.on('error', () => {});
    await new PostgresGuardStore(pool).init();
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

  // --- bore.pub tunnels (supervised; restart on drop, same ports).
  const boreBin = process.env.PRAESIDIUM_CHAOS_BORE_BIN || 'bore';
  const tunnels = [];
  function startTunnel(label, localPort, remotePort, flag) {
    const tunnel = { label, restarts: 0, child: null, stopping: false };
    const launch = () => {
      const child = spawn(boreBin,
        ['local', String(localPort), '--to', BORE_HOST,
         '--port', String(remotePort)],
        { stdio: ['ignore', 'pipe', 'pipe'] });
      tunnel.child = child;
      const onData = d => {
        const text = String(d);
        for (const line of text.split('\n').filter(Boolean))
          console.log(`[bore:${label}] ${line.slice(0, 300)}`);
        const m = text.match(/bore\.pub:(\d+)/);
        if (m && Number(m[1]) === remotePort) {
          state[flag] = true;
          ev.event(`bore tunnel ${label} listening`,
            `${BORE_HOST}:${remotePort} -> 127.0.0.1:${localPort}`);
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('exit', (code, signal) => {
        state[flag] = false;
        if (tunnel.stopping) return;
        tunnel.restarts++;
        ev.event(`bore tunnel ${label} exited`,
          `code=${code} signal=${signal} restart=${tunnel.restarts}`);
        if (tunnel.restarts <= 10 && Date.now() - t0 < deadlineMs)
          setTimeout(launch, Math.min(2000 * tunnel.restarts, 15000));
      });
    };
    launch();
    tunnels.push(tunnel);
    return tunnel;
  }
  startTunnel('pg', proxy.port, ports.pgRemotePort, 'borePgUp');
  startTunnel('control', controlPort, ports.controlRemotePort,
    'boreControlUp');
  state.phase = 'waiting-standby';
  try {
    await waitFor('both bore tunnels listening',
      async () => state.borePgUp && state.boreControlUp, 180000, 1000);
  } catch (e) {
    ev.check('bore.pub tunnels established on derived ports', false,
      `${e.message}; ports pg=${ports.pgRemotePort} ` +
      `control=${ports.controlRemotePort} (taken port => re-run, ` +
      'attempt+1 derives fresh ports)');
    throw e;
  }
  ev.check('bore.pub tunnels established on derived ports', true,
    `pg=${BORE_HOST}:${ports.pgRemotePort} ` +
    `control=${BORE_HOST}:${ports.controlRemotePort}`);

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
  const ports = derivePorts(process.env.PRAESIDIUM_CHAOS_RUN_ID || '0',
    process.env.PRAESIDIUM_CHAOS_RUN_ATTEMPT || '1');
  if (process.env.PRAESIDIUM_CHAOS_PG_REMOTE_PORT)
    ports.pgRemotePort = Number(process.env.PRAESIDIUM_CHAOS_PG_REMOTE_PORT);
  if (process.env.PRAESIDIUM_CHAOS_CONTROL_REMOTE_PORT)
    ports.controlRemotePort =
      Number(process.env.PRAESIDIUM_CHAOS_CONTROL_REMOTE_PORT);
  const deadlineMs = Number(process.env.PRAESIDIUM_CHAOS_DEADLINE_MIN || 20)
    * 60000;
  const t0 = Date.now();
  const remaining = () => deadlineMs - (Date.now() - t0);
  const ev = new Evidence('standby', args.out, ports);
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
  const { pg } = await loadPg();

  async function control(method, path, bodyObj = null, timeoutMs = 30000) {
    const body = bodyObj === null ? '' : JSON.stringify(bodyObj);
    const ts = String(Date.now());
    const r = await fetch(`http://${BORE_HOST}:${ports.controlRemotePort}${path}`,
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
  const boreAppConn = { host: BORE_HOST, port: ports.pgRemotePort,
    user: 'praesidium_app', password: secret, ssl: true };
  const localAppConn = { host: socketDir, port: localPort,
    user: 'praesidium_app', password: secret, ssl: false };
  const localAdmin = async (text, params) => {
    const p = new pg.Pool({ host: socketDir, port: localPort,
      user: 'postgres', database: 'praesidium', max: 2,
      connectionTimeoutMillis: 3000, query_timeout: 10000,
      options: '-c synchronous_commit=local' });
    p.on('error', () => {});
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
  const boreRowCount = async key =>
    Number((await queryOnce(boreAppConn, rowCountSql, [key]))[0].n);

  const ackedKeys = new Set();    // acked + verified caught up pre-kill
  const expectedKeys = new Set(); // exactly one row must survive
  let duplicate = 0, lostAcked = 0, oldTimeline = null,
    newTimeline = null, failoverMs = null, pgStarted = false;
  const pgCtl = (ctlArgs, opts) => runCmd(join(bin, 'pg_ctl'),
    ['-D', data, ...ctlArgs], opts);

  try {
    // S0: wait for primary runner + bore tunnels, prove two VMs.
    const status0 = await waitFor('primary control + PG via bore',
      async () => {
        const s = await control('GET', '/status', null, 10000);
        return s.pgUp && s.borePgUp && s.boreControlUp ? s : null;
      }, Math.min(600000, remaining()), 5000);
    ev.snapshot('primary-status-initial', status0);
    ev.check('S0 two separate runner VMs (hostname/machine-id/boot_id ' +
      'all distinct)',
      status0.host.hostname !== ev.doc.host.hostname &&
      status0.host.machineIdSha256 !== ev.doc.host.machineIdSha256 &&
      status0.host.bootId !== ev.doc.host.bootId,
      `primary=${status0.host.hostname}/${status0.host.egressIp} ` +
      `standby=${ev.doc.host.hostname}/${ev.doc.host.egressIp} ` +
      '(chassis/AZ anti-affinity NOT guaranteed)');
    ev.check('S0 PostgreSQL 16 both runners',
      /^16\./.test(status0.pgVersion) && /^16\./.test(ev.doc.pgVersion),
      `primary=${status0.pgVersion} standby=${ev.doc.pgVersion}`);

    // pg_basebackup -R over bore (hostssl+SCRAM, replication slot).
    const pgpass = join(work, '.pgpass');
    writeFileSync(pgpass,
      `${BORE_HOST}:${ports.pgRemotePort}:replication:replicator:${secret}\n` +
      `${BORE_HOST}:${ports.pgRemotePort}:postgres:replicator:${secret}\n`);
    chmodSync(pgpass, 0o600);
    const conninfo = `host=${BORE_HOST} port=${ports.pgRemotePort} ` +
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
    if (!backupOk) throw new Error('pg_basebackup via bore failed 3x');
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
    ev.check('S0 standby streaming synchronous replication over bore',
      true, `replication=${JSON.stringify(syncStatus.replication)}`);
    await localSnapshot('standby-streaming');

    // S1: synchronous writes acked only after standby apply.
    for (const key of ['phys-sync-1', 'phys-sync-2', 'phys-sync-3']) {
      const r = await reserveOnce(boreAppConn, key,
        { sync: 'remote_apply', timeoutMs: 30000, label: 'standby-app' });
      ev.check(`S1 sync reserve ${key} acked (remote_apply)`,
        r.reserved, JSON.stringify(r));
      if (r.reserved) { ackedKeys.add(key); expectedKeys.add(key); }
      ev.check(`S1 ${key} already applied on standby at ack`,
        (await localRowCount(key)) === 1);
    }
    let r = await reserveOnce(boreAppConn, 'phys-sync-1',
      { sync: 'remote_apply', timeoutMs: 30000, label: 'standby-app-B' });
    ev.check('S1 duplicate sync key blocked', !r.reserved && r.blocked,
      JSON.stringify(r));

    // S2: replica lag (replay paused on standby VM).
    await localAdmin('SELECT pg_wal_replay_pause()');
    r = await reserveOnce(boreAppConn, 'phys-lag-async',
      { sync: 'local', timeoutMs: 30000 });
    ev.check('S2 async reserve acked on primary during lag', r.reserved,
      JSON.stringify(r));
    await sleep(2000);
    ev.check('S2 lag observable: async row absent on standby ' +
      '(replica reads unsafe for guard)',
      (await localRowCount('phys-lag-async')) === 0);
    r = await reserveOnce(boreAppConn, 'phys-lag-sync',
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
    r = await reserveOnce(boreAppConn, 'phys-lag-sync',
      { sync: 'remote_apply', timeoutMs: 30000 });
    ev.check('S2 ambiguous sync attempt resolves exactly once ' +
      '(same-key retry blocked)', !r.reserved && r.blocked &&
      (await localRowCount('phys-lag-sync')) === 1, JSON.stringify(r));
    await localSnapshot('after-lag');

    // S3: replication+app partition (sever primary TcpProxy).
    await control('POST', '/partition', { severed: true });
    r = await reserveOnce(boreAppConn, 'phys-part-app',
      { sync: 'remote_apply', timeoutMs: 5000 });
    ev.check('S3 app reserve during partition fail-closed (no ack)',
      !r.reserved, JSON.stringify(r));
    await waitFor('replication sender gone on primary', async () => {
      const s = await control('GET', '/status', null, 10000);
      return (s.replication?.length ?? 0) === 0 ? s : null;
    }, 60000, 2000).catch(() => null);
    const partStatus = await control('GET', '/status');
    ev.snapshot('during-partition', partStatus);
    ev.check('S3 replication severed both directions ' +
      '(no sender on primary)', (partStatus.replication?.length ?? 0) === 0,
      JSON.stringify(partStatus.replication));
    const probeAsync = await control('POST', '/probe-write',
      { key: 'phys-part-async', sync: 'local', timeoutMs: 15000 }, 60000);
    ev.check('S3 primary-local async write acked during partition ' +
      '(at-risk window, labelled)', probeAsync.result.reserved === true,
      JSON.stringify(probeAsync.result));
    await sleep(2000);
    ev.check('S3 at-risk row absent on standby during partition',
      (await localRowCount('phys-part-async')) === 0);
    const probeSync = await control('POST', '/probe-write',
      { key: 'phys-part-sync', sync: 'remote_apply', timeoutMs: 5000 },
      60000);
    ev.check('S3 primary-local sync write fail-closed during partition',
      probeSync.result.reserved !== true,
      JSON.stringify(probeSync.result));
    await control('POST', '/partition', { severed: false });
    await waitFor('streaming + catch-up after partition heal', async () => {
      const s = await control('GET', '/status', null, 10000);
      return s.replication?.some(x => x.state === 'streaming') &&
        (await localRowCount('phys-part-async')) === 1 &&
        (await localRowCount('phys-part-sync')) === 1 ? s : null;
    }, 120000, 2000);
    ackedKeys.add('phys-part-async');
    expectedKeys.add('phys-part-async'); expectedKeys.add('phys-part-sync');
    ev.check('S3 after heal partition keys applied exactly once', true);
    ev.check('S3 partition app attempt created no row',
      (await boreRowCount('phys-part-app')) === 0);
    r = await reserveOnce(boreAppConn, 'phys-part-app',
      { sync: 'remote_apply', timeoutMs: 30000 });
    ev.check('S3 after heal same app key reserves exactly once',
      r.reserved && (await localRowCount('phys-part-app')) === 1,
      JSON.stringify(r));
    if (r.reserved) {
      ackedKeys.add('phys-part-app'); expectedKeys.add('phys-part-app');
    }
    await localSnapshot('after-partition');

    // S4: pre-crash sync writes, then SIGKILL primary + promote.
    for (const key of ['phys-crash-1', 'phys-crash-2', 'phys-crash-3']) {
      r = await reserveOnce(boreAppConn, key,
        { sync: 'remote_apply', timeoutMs: 30000 });
      if (!r.reserved) throw new Error(`pre-crash sync ${key} failed`);
      ackedKeys.add(key); expectedKeys.add(key);
    }
    ev.check('S4 three sync reservations acked before crash', true);
    const preKillPrimary = await control('GET', '/status');
    const preKillStandby = await localSnapshot('pre-kill-standby');
    ev.snapshot('pre-kill-primary', preKillPrimary);
    oldTimeline = preKillPrimary.timeline;
    const killT0 = Date.now();
    await control('POST', '/kill-pg', {}, 60000);
    r = await reserveOnce(boreAppConn, 'phys-after-kill-probe',
      { sync: 'local', timeoutMs: 5000 });
    ev.check('S4 primary unreachable via bore after SIGKILL',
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

    // S5: split-brain probe — old primary restarts fenced.
    const restarted = await control('POST', '/restart-pg',
      { fenced: true }, 120000);
    ev.snapshot('old-primary-restarted', restarted);
    ev.check('S5 old primary restarted fenced, divergent timeline',
      restarted.pgUp === true && restarted.fenced === true &&
      Number(restarted.timeline) < Number(newTimeline),
      `old timeline=${restarted.timeline} new=${newTimeline} ` +
      `oldLsn=${restarted.walLsn}`);
    r = await reserveOnce(boreAppConn, 'phys-after-failover',
      { sync: 'local', timeoutMs: 15000, label: 'stale-app' });
    ev.check('S5 split-brain duplicate on fenced old primary rejected ' +
      '(read-only server, not just partition)', !r.reserved,
      JSON.stringify(r));
    ev.check('S5 post-failover key absent on old primary',
      (await boreRowCount('phys-after-failover')) === 0);
    await control('POST', '/fence-hba', {}, 60000);
    let hbaError = null;
    try { await queryOnce(boreAppConn, 'SELECT 1', [], 10000); }
    catch (e) { hbaError = e; }
    ev.check('S5 fence-hba: old primary rejects TCP connections',
      !!hbaError && (hbaError.code === '28000' ||
        /pg_hba|reject/i.test(hbaError.message)),
      hbaError ? `${hbaError.code} ${hbaError.message}`.slice(0, 200)
        : 'connection unexpectedly succeeded');
    await control('POST', '/stop-pg', {}, 60000);
    r = await reserveOnce(boreAppConn, 'phys-after-failover',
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
  const summary = ev.finish({ duplicate, lostAcked,
    ackedKeys: [...ackedKeys], expectedKeys: [...expectedKeys],
    oldTimeline, newTimeline, failoverMs });
  await control('POST', '/done',
    { ok: summary.ok, duplicate, lostAcked,
      passed: summary.passed, total: summary.total }, 30000)
    .catch(e => console.log(`done notify failed: ${e.message}`));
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

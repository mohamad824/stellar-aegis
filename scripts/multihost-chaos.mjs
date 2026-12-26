#!/usr/bin/env node
// Multi-host chaos testing for the Praesidium PostgreSQL guard store.
//
// HONEST TOPOLOGY LABEL: this is NOT physical multi-host. On this VM
// there is no docker/podman; the harness runs two REAL PostgreSQL
// server processes (primary + streaming-replication standby, separate
// data directories, ports and postmasters) plus separate app-host
// child processes on ONE host, with TCP proxies injecting network
// partitions between app<->primary and primary<->standby. It proves
// replication, lag, partition, crash, promotion/failover and
// split-brain fencing behaviour of the real store; it does not prove
// separate failure domains, real WAN latency, or production failover
// automation (no Patroni/etcd/STONITH here). See
// docs/MULTIHOST-CHAOS-20261225.md.
//
// S8 (25 Dec 2026) adds failover-back: the promoted standby is
// rebuilt-standby'd (clean-stop file copy, same base method as S0),
// synchronous replication re-established, then the promoted primary
// is SIGKILLed and the rebuilt standby promoted — every
// acknowledged key must survive the SECOND failover too. One-host
// label applies to S8 exactly as to S0-S7; two-VM failback is not
// claimed (the physical harness tunnels are one-directional).
//
// S9-S11 (26 Dec 2026) close three production-failure gaps the
// hard-sever scenarios did not cover, still one-host labelled:
// S9 gray failure — a blackhole partition (TCP accepted, bytes
// never forwarded, no RST) must fail closed exactly like a sever;
// S10 post-heal thundering herd — 20 app hosts racing the SAME
// idempotency key the moment the partition heals must produce
// exactly one winner; S11 same-node crash recovery — SIGKILL the
// surviving primary and restart the SAME data directory (WAL
// replay, no promotion, no standby): every acknowledged key must
// survive and duplicates must stay blocked. Still NOT proven:
// automated failover/leader election/fencing agent, disk-full or
// WAL-archive failure, PITR/backup restore, clock skew, WAN
// latency/loss, quorum/multi-standby, production RTO.
//
// Safety assertions: duplicate reservations = 0, lost
// synchronous-acknowledged reservations = 0, every partition/lag
// failure is fail-closed (no ack => retry same idempotency key).
// One labelled EXPECTED-HAZARD probe demonstrates that an UNFENCED
// old primary accepts a duplicate after promotion: fencing is an
// operational requirement, the store alone cannot prevent split-brain.
//
// Usage: node scripts/multihost-chaos.mjs [--keep] [--out summary.json]
// PG binaries: $PRAESIDIUM_PG_BIN, PATH, /usr/lib/postgresql/*/bin,
// or the embedded-postgres copy under ~/pg-tools (this VM).
// Local trust auth only, 127.0.0.1 only, no secrets anywhere.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync,
  existsSync, readdirSync, chmodSync, rmSync,
  readFileSync, renameSync } from 'node:fs';
import { tmpdir, homedir, userInfo } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { PostgresGuardStore } from '../src/stores/postgres-store.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- pure helpers (unit-tested in test/multihost-chaos.test.mjs)
export function discoverPgBin(env = process.env, home = homedir()) {
  const has = d => d && existsSync(join(d, 'initdb')) &&
    existsSync(join(d, 'postgres')) && existsSync(join(d, 'pg_ctl'));
  if (env.PRAESIDIUM_PG_BIN) return has(env.PRAESIDIUM_PG_BIN) ? env.PRAESIDIUM_PG_BIN : null;
  for (const d of (env.PATH || '').split(':')) if (has(d)) return d;
  try {
    for (const v of readdirSync('/usr/lib/postgresql').sort().reverse())
      if (has(`/usr/lib/postgresql/${v}/bin`))
        return `/usr/lib/postgresql/${v}/bin`;
  } catch {}
  const embedded = join(home, 'pg-tools/node_modules/@embedded-postgres' +
    '/linux-x64/native/bin');
  if (has(embedded)) return embedded;
  return null;
}

// TCP proxy with two partition switches: severed = every socket
// destroyed and new connections reset immediately (a hard network
// partition); blackholed = connections accepted and held, bytes
// never forwarded and no RST ever sent (a gray failure / half-open
// path — the client can only learn from its own timeout).
export class TcpProxy {
  constructor(targetPort) {
    this.targetPort = targetPort; this.severed = false;
    this.blackholed = false;
    this.sockets = new Set();
    this.server = createServer(client => {
      if (this.severed) { client.destroy(); return; }
      if (this.blackholed) {
        this.sockets.add(client);
        client.on('error', () => client.destroy());
        client.on('close', () => this.sockets.delete(client));
        return; // hold open, forward nothing, answer nothing
      }
      const upstream = connect(this.targetPort, '127.0.0.1');
      this.sockets.add(client); this.sockets.add(upstream);
      const drop = () => { client.destroy(); upstream.destroy(); };
      client.on('error', drop); upstream.on('error', drop);
      client.on('close', () => this.sockets.delete(client));
      upstream.on('close', () => this.sockets.delete(upstream));
      client.pipe(upstream); upstream.pipe(client);
    });
  }
  listen() {
    return new Promise((res, rej) => {
      this.server.once('error', rej);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port; res(this.port);
      });
    });
  }
  sever() {
    this.severed = true;
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
  }
  blackhole() {
    this.blackholed = true;
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
  }
  heal() { this.severed = false; this.blackholed = false; }
  close() { this.sever(); this.server.close(); }
}

export function summarize(results) {
  const failed = results.filter(r => !r.ok);
  return { total: results.length, passed: results.length - failed.length,
    failed: failed.map(r => r.name), ok: failed.length === 0 };
}

// ---------- harness
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 400) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  return !!ok;
}

async function waitFor(label, fn, timeoutMs = 60000, stepMs = 500) {
  const t0 = Date.now();
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch {}
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout: ${label}`);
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

async function main() {
  const keep = process.argv.includes('--keep');
  const outIdx = process.argv.indexOf('--out');
  const outPath = outIdx >= 0 ? process.argv[outIdx + 1] : null;
  let bin = discoverPgBin();
  if (!bin) {
    console.error('MULTIHOST-CHAOS SKIP: no PostgreSQL binaries found ' +
      '(set PRAESIDIUM_PG_BIN). Not a pass.');
    process.exit(process.env.PRAESIDIUM_MULTIHOST_REQUIRE ? 1 : 2);
  }
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const runAs = process.env.PRAESIDIUM_PG_RUNAS || (isRoot ? 'nobody:nogroup' : null);
  const work = mkdtempSync(join(tmpdir(), 'praesidium-multihost-'));
  chmodSync(work, 0o755);
  console.log(`topology: 2 PG server processes + app child processes, ` +
    `ONE host (not physical multi-host); workdir ${work}`);
  console.log(`pg bin: ${bin}; run-as: ${runAs || userInfo().username}`);

  // postgres refuses to run as root; drop to nobody. If the bin tree
  // is not traversable by that user (~/pg-tools is mode 2770), copy it.
  const asUser = (cmd, args) => runAs
    ? ['setpriv', [`--reuid=${runAs.split(':')[0]}`,
        `--regid=${runAs.split(':')[1] || runAs.split(':')[0]}`,
        '--clear-groups', cmd, ...args]]
    : [cmd, args];
  const probe = spawnSync(...asUser(join(bin, 'postgres'), ['--version']),
    { encoding: 'utf8' });
  if (probe.status !== 0) {
    const srcNative = dirname(bin); // .../native (bin+share+lib)
    const dst = join(work, 'pg-native');
    mkdirSync(dst);
    // cp -a, not fs.cpSync: the embedded tree's library symlinks
    // must survive verbatim or the loader fails (libicui18n.so.60).
    execFileSync('cp', ['-a', `${srcNative}/.`, dst]);
    execFileSync('chmod', ['-R', 'a+rX', dst]);
    bin = join(dst, 'bin');
    const p2 = spawnSync(...asUser(join(bin, 'postgres'), ['--version']),
      { encoding: 'utf8' });
    if (p2.status !== 0) throw new Error('postgres not runnable as ' +
      `${runAs}: ${p2.stderr || p2.stdout}`);
    console.log(`copied PG tree to ${dst} (bin not traversable by ${runAs})`);
  }
  const version = spawnSync(join(bin, 'postgres'), ['--version'],
    { encoding: 'utf8' }).stdout.trim();
  console.log(version);

  const run = (cmd, args, opts = {}) => {
    const [c, a] = asUser(cmd, args);
    const r = spawnSync(c, a, { encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C', HOME: work }, ...opts });
    if (r.status !== 0 && !opts.allowFail)
      throw new Error(`${cmd} ${args.join(' ')} failed: ` +
        `${(r.stderr || r.stdout || '').slice(-2000)}`);
    return r;
  };
  const own = dir => { // data dirs must belong to the run-as user
    if (isRoot && runAs) {
      const uid = Number(execFileSync('id', ['-u', runAs.split(':')[0]],
        { encoding: 'utf8' }).trim());
      const gid = Number(execFileSync('id', ['-g', runAs.split(':')[0]],
        { encoding: 'utf8' }).trim());
      execFileSync('chown', ['-R', `${uid}:${gid}`, dir]);
    }
  };

  own(work); // server logs/sockets are written by the run-as user
  const [pPort, sPort] = [await freePort(), await freePort()];
  const pData = join(work, 'primary'), sData = join(work, 'standby');
  const url = port => `postgres://postgres@127.0.0.1:${port}/praesidium`;
  const admin = port => new pg.Pool({ connectionString: url(port), max: 2,
    connectionTimeoutMillis: 3000, query_timeout: 10000 });
  const sql = async (port, text, params) => {
    const pool = admin(port);
    try { return (await pool.query(text, params)).rows; }
    finally { await pool.end().catch(() => {}); }
  };
  const startServer = (data, port, logName) => run(join(bin, 'pg_ctl'),
    ['-D', data, '-l', join(work, logName), '-w', '-t', '60',
     '-o', `-p ${port} -c listen_addresses=127.0.0.1 ` +
       `-c unix_socket_directories=${work}`, 'start']);
  const stopServer = (data, mode = 'fast') => run(join(bin, 'pg_ctl'),
    ['-D', data, '-m', mode, '-w', '-t', '30', 'stop'], { allowFail: true });

  const proxies = [];
  const mkProxy = async target => {
    const p = new TcpProxy(target); await p.listen(); proxies.push(p);
    return p;
  };
  // One reserve attempt from a separate app-host process.
  const appReserve = (proxyPort, key, { sync = 'remote_apply',
      timeoutMs = 15000, host = 'app-A' } = {}) => new Promise(resolve => {
    const child = spawn(process.execPath,
      [join(ROOT, 'scripts/multihost-chaos-child.mjs')],
      { env: { ...process.env, MH_URL: url(proxyPort), MH_KEY: key,
          MH_SYNC: sync, MH_TIMEOUT_MS: String(timeoutMs), MH_HOST: host },
        stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const killer = setTimeout(() => child.kill('SIGKILL'), timeoutMs + 20000);
    child.on('close', () => {
      clearTimeout(killer);
      try { resolve(JSON.parse(out.trim().split('\n').at(-1))); }
      catch { resolve({ reserved: false, blocked: false, ambiguous: true,
        error: `child unparsable: ${out} ${err}`.slice(0, 300) }); }
    });
  });
  const rowCount = async (port, key) => Number((await sql(port,
    `SELECT count(*)::int AS n FROM settleback_reservations
     WHERE idempotency_key = $1`, [key]))[0].n);
  const streaming = async () => {
    const rows = await sql(pPort,
      `SELECT state, sync_state FROM pg_stat_replication`);
    return rows.length === 1 && rows[0].state === 'streaming'
      ? rows[0] : null;
  };
  const caughtUp = async () => {
    const [p] = await sql(pPort,
      `SELECT pg_current_wal_lsn()::text AS lsn`);
    const [s] = await sql(sPort,
      `SELECT pg_last_wal_replay_lsn()::text AS lsn,
              pg_is_in_recovery() AS rec,
              pg_last_wal_replay_lsn() >= $1::pg_lsn AS caught`, [p.lsn]);
    return s.rec && s.caught ? { p: p.lsn, s: s.lsn } : null;
  };

  let primaryUp = false, standbyUp = false, failbackUp = false;
  try {
    // ---- build primary, then standby as a physical copy of the
    // cleanly-stopped cluster (consistent base; pg_basebackup is not
    // in the embedded bin set) + standby.signal + primary_conninfo
    // through the replication proxy.
    mkdirSync(pData); own(pData);
    run(join(bin, 'initdb'), ['-D', pData, '-U', 'postgres', '-A', 'trust',
      '-E', 'UTF8', '--no-instructions']);
    appendFileSync(join(pData, 'postgresql.conf'), `
wal_level = replica
max_wal_senders = 5
hot_standby = on
wal_keep_size = 256MB
max_connections = 50
`);
    appendFileSync(join(pData, 'pg_hba.conf'),
      'host replication all 127.0.0.1/32 trust\n' +
      'host all all 127.0.0.1/32 trust\n');
    own(pData);
    startServer(pData, pPort, 'primary.log'); primaryUp = true;
    { const pool = new pg.Pool({ connectionString:
        `postgres://postgres@127.0.0.1:${pPort}/postgres`,
        connectionTimeoutMillis: 3000, query_timeout: 10000 });
      await pool.query('CREATE DATABASE praesidium');
      await pool.end(); }
    await sql(pPort, `CREATE ROLE replicator WITH REPLICATION LOGIN`);
    { // schema through the real store, before the standby copy
      const pool = admin(pPort);
      await new PostgresGuardStore(pool).init();
      await pool.end();
    }
    await sql(pPort, 'CHECKPOINT');
    stopServer(pData, 'fast'); primaryUp = false;
    mkdirSync(sData);
    execFileSync('cp', ['-a', `${pData}/.`, sData]);
    // remove primary-only runtime files from the copy
    for (const f of ['postmaster.pid', 'postmaster.opts'])
      rmSync(join(sData, f), { force: true });
    const replProxy = await mkProxy(pPort);
    writeFileSync(join(sData, 'standby.signal'), '');
    appendFileSync(join(sData, 'postgresql.auto.conf'),
      `primary_conninfo = 'host=127.0.0.1 port=${replProxy.port} ` +
      `user=replicator application_name=standby1'\n`);
    own(sData); own(pData);
    startServer(pData, pPort, 'primary.log'); primaryUp = true;
    startServer(sData, sPort, 'standby.log'); standbyUp = true;
    const appProxy = await mkProxy(pPort);   // app hosts -> primary
    const appProxyS = await mkProxy(sPort);  // app hosts -> standby/new primary
    await waitFor('standby streaming (pre-sync)', streaming);
    // Only now enable synchronous standby: with '*' set before any
    // standby exists, every commit waits forever for a sync ack.
    await sql(pPort, `ALTER SYSTEM SET synchronous_standby_names = '*'`);
    await sql(pPort, 'SELECT pg_reload_conf()');
    const rep = await waitFor('standby sync', async () => {
      const s = await streaming();
      return s?.sync_state === 'sync' ? s : null;
    });
    check('S0 topology: primary+standby streaming replication',
      rep.sync_state === 'sync', `state=${rep.state} sync=${rep.sync_state}`);
    const [rec] = await sql(sPort, 'SELECT pg_is_in_recovery() AS rec');
    check('S0 standby is in recovery (read-only replica)', rec.rec === true);

    // ---- S1 baseline: sync reserve acked only after standby apply
    let r = await appReserve(appProxy.port, 'mh-sync-1');
    check('S1 sync reserve (remote_apply) acked', r.reserved, JSON.stringify(r));
    check('S1 acked reservation already applied on standby',
      (await rowCount(sPort, 'mh-sync-1')) === 1);
    r = await appReserve(appProxy.port, 'mh-sync-1', { host: 'app-B' });
    check('S1 duplicate from second app host blocked', !r.reserved && r.blocked);

    // ---- S2 replica lag: replay paused
    await sql(sPort, 'SELECT pg_wal_replay_pause()');
    r = await appReserve(appProxy.port, 'mh-lag-1', { sync: 'local' });
    check('S2 async reserve acked on primary during lag', r.reserved);
    await sleep(1500);
    check('S2 lag observable: standby does not see async reservation yet ' +
      '(replica reads are unsafe for the guard; primary-only rule)',
      (await rowCount(sPort, 'mh-lag-1')) === 0);
    const t0 = Date.now();
    r = await appReserve(appProxy.port, 'mh-lag-2',
      { sync: 'remote_apply', timeoutMs: 4000 });
    check('S2 sync reserve during lag is fail-closed (no ack)',
      !r.reserved, `after ${Date.now() - t0}ms ${JSON.stringify(r)}`);
    await sql(sPort, 'SELECT pg_wal_replay_resume()');
    await waitFor('standby catch-up after lag', caughtUp);
    check('S2 after resume, lagged reservation applied on standby',
      (await rowCount(sPort, 'mh-lag-1')) === 1);
    r = await appReserve(appProxy.port, 'mh-lag-1', { host: 'app-B' });
    check('S2 duplicate of lagged reservation blocked', !r.reserved && r.blocked);
    // ambiguous sync attempt resolves by same-key retry, exactly once
    r = await appReserve(appProxy.port, 'mh-lag-2', { host: 'app-B' });
    check('S2 ambiguous sync attempt resolves exactly once on same-key retry',
      (r.reserved || r.blocked) && (await rowCount(pPort, 'mh-lag-2')) === 1,
      JSON.stringify(r));

    // ---- S3 app<->primary network partition
    appProxy.sever();
    r = await appReserve(appProxy.port, 'mh-part-1', { timeoutMs: 4000 });
    check('S3 reserve during app-primary partition fail-closed (no ack)',
      !r.reserved, JSON.stringify(r));
    check('S3 partition created no reservation row',
      (await rowCount(pPort, 'mh-part-1')) === 0);
    appProxy.heal();
    r = await appReserve(appProxy.port, 'mh-part-1');
    check('S3 after heal, same key reserves exactly once', r.reserved &&
      (await rowCount(pPort, 'mh-part-1')) === 1);
    r = await appReserve(appProxy.port, 'mh-part-1', { host: 'app-B' });
    check('S3 duplicate after heal blocked', !r.reserved && r.blocked);

    // ---- S4 primary<->standby replication partition
    replProxy.sever();
    await waitFor('replication sender gone', async () =>
      (await sql(pPort, 'SELECT count(*)::int AS n FROM pg_stat_replication'))
        [0].n === 0, 30000).catch(() => null);
    r = await appReserve(appProxy.port, 'mh-replpart-1',
      { sync: 'remote_apply', timeoutMs: 4000 });
    check('S4 sync reserve during replication partition fail-closed (no ack)',
      !r.reserved, JSON.stringify(r));
    r = await appReserve(appProxy.port, 'mh-replpart-2', { sync: 'local' });
    check('S4 async reserve acked but at-risk during replication partition ' +
      '(loss window = unreplicated WAL; documented, not hidden)', r.reserved);
    replProxy.heal();
    await waitFor('standby streaming again', streaming);
    await waitFor('standby catch-up after partition', caughtUp);
    r = await appReserve(appProxy.port, 'mh-replpart-1', { host: 'app-B' });
    check('S4 ambiguous sync attempt resolves exactly once after heal',
      (r.reserved || r.blocked) &&
      (await rowCount(pPort, 'mh-replpart-1')) === 1, JSON.stringify(r));
    r = await appReserve(appProxy.port, 'mh-replpart-2', { host: 'app-B' });
    check('S4 duplicate of at-risk async reservation blocked after heal',
      !r.reserved && r.blocked);
    check('S4 at-risk reservation reached standby after heal',
      (await rowCount(sPort, 'mh-replpart-2')) === 1);

    // ---- S5 primary crash (SIGKILL) + promotion failover
    const syncKeys = ['mh-crash-1', 'mh-crash-2', 'mh-crash-3'];
    for (const k of syncKeys) {
      r = await appReserve(appProxy.port, k);
      if (!r.reserved) throw new Error(`pre-crash sync reserve ${k} failed`);
    }
    check('S5 three sync reservations acked before crash', true);
    const pid = Number(readFileSync(join(pData, 'postmaster.pid'), 'utf8')
      .split('\n')[0]);
    const crashT0 = Date.now();
    process.kill(pid, 'SIGKILL'); primaryUp = false;
    await waitFor('primary port dead', async () => {
      try { await sql(pPort, 'SELECT 1'); return false; }
      catch { return true; }
    }, 30000);
    run(join(bin, 'pg_ctl'), ['-D', sData, '-w', '-t', '60', 'promote']);
    await waitFor('standby promoted out of recovery', async () =>
      (await sql(sPort, 'SELECT pg_is_in_recovery() AS rec'))[0].rec === false);
    const failoverMs = Date.now() - crashT0;
    check('S5 standby promoted after primary SIGKILL', true,
      `crash-to-promoted ${failoverMs}ms (manual pg_ctl promote, ` +
      'no automated failover claimed)');
    let lost = 0, dup = 0;
    for (const k of ['mh-sync-1', 'mh-lag-1', 'mh-lag-2', 'mh-part-1',
                     'mh-replpart-1', 'mh-replpart-2', ...syncKeys]) {
      if ((await rowCount(sPort, k)) !== 1) lost++;
      const d = await appReserve(appProxyS.port, k, { host: 'app-B',
        sync: 'local' });
      if (d.reserved) dup++;
    }
    check('S5 lost acknowledged reservations after failover = 0', lost === 0,
      `lost=${lost}/9 keys`);
    check('S5 duplicate reservations allowed after failover = 0', dup === 0,
      `dup=${dup}/9 keys`);
    r = await appReserve(appProxyS.port, 'mh-after-failover',
      { sync: 'local' });
    check('S5 new reserve works on promoted standby', r.reserved);

    // ---- S6 split-brain attempt: unfenced old primary returns
    startServer(pData, pPort, 'primary-restart.log'); primaryUp = true;
    // pg_control_checkpoint().timeline_id only advances at checkpoint.
    await sql(sPort, 'CHECKPOINT'); await sql(pPort, 'CHECKPOINT');
    const [oldState] = await sql(pPort,
      `SELECT pg_is_in_recovery() AS rec,
              (SELECT timeline_id FROM pg_control_checkpoint()) AS tl`);
    const [newState] = await sql(sPort,
      `SELECT pg_is_in_recovery() AS rec,
              (SELECT timeline_id FROM pg_control_checkpoint()) AS tl`);
    check('S6 divergent timelines detected (old primary must never ' +
      'rejoin without pg_rewind/rebuild)',
      oldState.rec === false && newState.rec === false &&
      Number(newState.tl) > Number(oldState.tl),
      `old tl=${oldState.tl} new tl=${newState.tl}, both writable`);
    r = await appReserve(appProxy.port, 'mh-after-failover',
      { sync: 'local', host: 'app-stale' });
    check('S6 EXPECTED HAZARD: unfenced old primary accepts a duplicate ' +
      '(fencing is a mandatory operational control; the store alone ' +
      'cannot prevent split-brain)', r.reserved === true,
      JSON.stringify(r));
    // Fence: stop the old primary hard + sever its app proxy, then
    // quarantine its data directory.
    stopServer(pData, 'immediate'); primaryUp = false;
    appProxy.sever();
    r = await appReserve(appProxy.port, 'mh-after-failover',
      { sync: 'local', timeoutMs: 4000, host: 'app-stale' });
    check('S6 after fencing (immediate stop + partition), old primary ' +
      'is fail-closed', !r.reserved, JSON.stringify(r));
    renameSync(pData, join(work, 'primary-quarantined'));
    check('S6 old primary data dir quarantined, not rejoined',
      existsSync(join(work, 'primary-quarantined')) &&
      !existsSync(pData));

    // ---- S7 final audit on the surviving primary
    const [audit] = await sql(sPort, `
      SELECT count(*)::int AS rows,
             count(DISTINCT idempotency_key)::int AS keys
      FROM settleback_reservations WHERE idempotency_key LIKE 'mh-%'`);
    check('S7 surviving primary: one row per idempotency key, no duplicates',
      audit.rows === audit.keys && audit.rows === 10,
      `rows=${audit.rows} keys=${audit.keys}`);

    // ---- S8 failover-back: rebuild a standby from the promoted
    // primary, re-establish sync replication, SIGKILL the promoted
    // primary, promote the rebuilt standby. Acknowledged writes
    // must survive the second failover with duplicates still 0.
    const fbPort = await freePort();
    const fbData = join(work, 'failback-standby');
    await sql(sPort, 'CHECKPOINT');
    stopServer(sData, 'fast'); standbyUp = false;
    mkdirSync(fbData);
    execFileSync('cp', ['-a', `${sData}/.`, fbData]);
    for (const f of ['postmaster.pid', 'postmaster.opts'])
      rmSync(join(fbData, f), { force: true });
    const fbProxy = await mkProxy(sPort);
    writeFileSync(join(fbData, 'standby.signal'), '');
    appendFileSync(join(fbData, 'postgresql.auto.conf'),
      `primary_conninfo = 'host=127.0.0.1 port=${fbProxy.port} ` +
      `user=replicator application_name=failback1'\n`);
    own(fbData); own(sData);
    startServer(sData, sPort, 'promoted-primary.log'); standbyUp = true;
    startServer(fbData, fbPort, 'failback-standby.log');
    failbackUp = true;
    // synchronous_standby_names='*' was ALTER SYSTEM'd on the
    // ORIGINAL primary after the standby copy was taken, so the
    // promoted primary does not inherit it: without re-setting it
    // here the failback standby stays async and the "sync" reserve
    // below is not synchronous at all (CI run 51876363581 caught
    // this as S8 FAIL 47/48, sync=async). Set it now that the
    // failback standby is streaming, then wait for sync_state.
    await waitFor('failback standby streaming', async () => {
      const rows = await sql(sPort,
        'SELECT state FROM pg_stat_replication');
      return rows.length === 1 && rows[0].state === 'streaming';
    });
    await sql(sPort, `ALTER SYSTEM SET synchronous_standby_names = '*'`);
    await sql(sPort, 'SELECT pg_reload_conf()');
    const fbStreaming = await waitFor('failback standby sync streaming',
      async () => {
        const rows = await sql(sPort,
          'SELECT state, sync_state FROM pg_stat_replication');
        return rows.length === 1 && rows[0].state === 'streaming' &&
          rows[0].sync_state === 'sync' ? rows[0] : null;
      });
    check('S8 failback standby streaming from promoted primary',
      fbStreaming.state === 'streaming',
      `state=${fbStreaming.state} sync=${fbStreaming.sync_state}`);
    // Now genuinely synchronous: a sync reserve must ack only
    // after the failback standby applies it.
    r = await appReserve(appProxyS.port, 'mh-failback-1');
    check('S8 sync reserve acked with failback standby attached',
      r.reserved, JSON.stringify(r));
    check('S8 acked reservation already applied on failback standby',
      (await rowCount(fbPort, 'mh-failback-1')) === 1);
    const sPid = Number(readFileSync(join(sData, 'postmaster.pid'),
      'utf8').split('\n')[0]);
    const fbT0 = Date.now();
    process.kill(sPid, 'SIGKILL'); standbyUp = false;
    await waitFor('promoted primary port dead', async () => {
      try { await sql(sPort, 'SELECT 1'); return false; }
      catch { return true; }
    }, 30000);
    run(join(bin, 'pg_ctl'), ['-D', fbData, '-w', '-t', '60',
      'promote']);
    await waitFor('failback standby promoted out of recovery',
      async () => (await sql(fbPort,
        'SELECT pg_is_in_recovery() AS rec'))[0].rec === false);
    check('S8 failback standby promoted after second SIGKILL',
      true, `kill-to-promoted ${Date.now() - fbT0}ms (manual ` +
      'pg_ctl promote, one-host label)');
    await sql(fbPort,
      `ALTER SYSTEM SET synchronous_standby_names = ''`);
    await sql(fbPort, 'SELECT pg_reload_conf()');
    const appProxyFb = await mkProxy(fbPort);
    let fbLost = 0, fbDup = 0;
    const allKeys = ['mh-sync-1', 'mh-lag-1', 'mh-lag-2', 'mh-part-1',
      'mh-replpart-1', 'mh-replpart-2', ...syncKeys,
      'mh-after-failover', 'mh-failback-1'];
    for (const k of allKeys) {
      if ((await rowCount(fbPort, k)) !== 1) fbLost++;
      const d = await appReserve(appProxyFb.port, k,
        { host: 'app-B', sync: 'local' });
      if (d.reserved) fbDup++;
    }
    check('S8 lost acknowledged reservations after failover-back = 0',
      fbLost === 0, `lost=${fbLost}/${allKeys.length} keys`);
    check('S8 duplicate reservations allowed after failover-back = 0',
      fbDup === 0, `dup=${fbDup}/${allKeys.length} keys`);
    r = await appReserve(appProxyFb.port, 'mh-after-failback',
      { sync: 'local' });
    check('S8 new reserve works on failback primary', r.reserved);
    const [fbAudit] = await sql(fbPort, `
      SELECT count(*)::int AS rows,
             count(DISTINCT idempotency_key)::int AS keys
      FROM settleback_reservations WHERE idempotency_key LIKE 'mh-%'`);
    check('S8 failback primary: one row per idempotency key',
      fbAudit.rows === fbAudit.keys && fbAudit.rows === 12,
      `rows=${fbAudit.rows} keys=${fbAudit.keys}`);

    // ---- S9 gray failure: blackhole partition app<->primary.
    // TCP is accepted and held; no RST, no bytes. Only the client
    // timeout can end the attempt, and it must end with no ack and
    // no row — a half-open path must never look like success.
    appProxyFb.blackhole();
    const grayT0 = Date.now();
    r = await appReserve(appProxyFb.port, 'mh-gray-1',
      { sync: 'local', timeoutMs: 4000, host: 'app-gray' });
    check('S9 reserve into blackhole (gray failure) fail-closed, no ack',
      !r.reserved, `after ${Date.now() - grayT0}ms ${JSON.stringify(r)}`);
    check('S9 blackhole created no reservation row',
      (await rowCount(fbPort, 'mh-gray-1')) === 0);
    appProxyFb.heal();
    r = await appReserve(appProxyFb.port, 'mh-gray-1',
      { sync: 'local', host: 'app-gray' });
    check('S9 after heal, same key reserves exactly once',
      r.reserved && (await rowCount(fbPort, 'mh-gray-1')) === 1);
    r = await appReserve(appProxyFb.port, 'mh-gray-1',
      { sync: 'local', host: 'app-B' });
    check('S9 duplicate after gray-failure heal blocked',
      !r.reserved && r.blocked);

    // ---- S10 post-heal thundering herd: 20 app hosts race the
    // same idempotency key at once (the retry storm a healed
    // partition unleashes). Exactly one may win.
    const herd = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      appReserve(appProxyFb.port, 'mh-herd-1',
        { sync: 'local', host: `app-herd-${i}` })));
    const winners = herd.filter(x => x.reserved).length;
    const blocked = herd.filter(x => !x.reserved && x.blocked).length;
    check('S10 thundering herd: exactly one winner of 20 same-key racers',
      winners === 1 && blocked === 19 &&
      (await rowCount(fbPort, 'mh-herd-1')) === 1,
      `winners=${winners} blocked=${blocked} ` +
      `other=${20 - winners - blocked}`);

    // ---- S11 same-node crash recovery: SIGKILL the surviving
    // primary, restart the SAME data directory. No promotion, no
    // standby to hide behind — WAL replay alone must preserve
    // every acknowledged reservation.
    const fbPid = Number(readFileSync(join(fbData, 'postmaster.pid'),
      'utf8').split('\n')[0]);
    const recT0 = Date.now();
    process.kill(fbPid, 'SIGKILL'); failbackUp = false;
    await waitFor('failback primary port dead', async () => {
      try { await sql(fbPort, 'SELECT 1'); return false; }
      catch { return true; }
    }, 30000);
    startServer(fbData, fbPort, 'failback-restart.log');
    failbackUp = true;
    await waitFor('restarted primary accepting queries', async () =>
      (await sql(fbPort, 'SELECT pg_is_in_recovery() AS rec'))[0]
        .rec === false, 60000);
    check('S11 same-node SIGKILL + restart: crash recovery completed',
      true, `kill-to-queryable ${Date.now() - recT0}ms (WAL replay, ` +
      'no promotion; local number, not a production RTO)');
    const s11Keys = [...allKeys, 'mh-after-failback', 'mh-gray-1',
      'mh-herd-1'];
    let recLost = 0, recDup = 0;
    for (const k of s11Keys) {
      if ((await rowCount(fbPort, k)) !== 1) recLost++;
      const d = await appReserve(appProxyFb.port, k,
        { host: 'app-B', sync: 'local' });
      if (d.reserved) recDup++;
    }
    check('S11 lost acknowledged reservations after crash recovery = 0',
      recLost === 0, `lost=${recLost}/${s11Keys.length} keys`);
    check('S11 duplicate reservations allowed after crash recovery = 0',
      recDup === 0, `dup=${recDup}/${s11Keys.length} keys`);
    r = await appReserve(appProxyFb.port, 'mh-after-restart',
      { sync: 'local' });
    check('S11 new reserve works after crash recovery', r.reserved);
    const [recAudit] = await sql(fbPort, `
      SELECT count(*)::int AS rows,
             count(DISTINCT idempotency_key)::int AS keys
      FROM settleback_reservations WHERE idempotency_key LIKE 'mh-%'`);
    check('S11 final audit: one row per idempotency key, no duplicates',
      recAudit.rows === recAudit.keys && recAudit.rows === 15,
      `rows=${recAudit.rows} keys=${recAudit.keys}`);
  } finally {
    for (const p of proxies) p.close();
    if (failbackUp) stopServer(join(work, 'failback-standby'), 'fast');
    if (standbyUp) stopServer(sData, 'fast');
    if (primaryUp) stopServer(pData, 'immediate');
    if (!keep) rmSync(work, { recursive: true, force: true });
    else console.log(`kept workdir ${work}`);
  }

  const summary = { ...summarize(results),
    topology: 'two PostgreSQL server processes + app child processes ' +
      'on one host via TCP partition proxies; NOT physical multi-host',
    postgres: version, results };
  if (outPath) writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log(`MULTIHOST-CHAOS ${summary.ok ? 'PASS' : 'FAIL'}: ` +
    `${summary.passed}/${summary.total} checks`);
  process.exit(summary.ok ? 0 : 1);
}

if (process.argv[1] &&
    fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(e => {
    console.error('MULTIHOST-CHAOS ERROR:', e?.stack || e);
    process.exit(1);
  });
}

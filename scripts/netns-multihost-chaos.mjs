#!/usr/bin/env node
// Network-namespace multi-host chaos for the Praesidium PostgreSQL
// guard store. See docs/PHYSICAL-MULTIHOST-CHAOS-20261225.md.
//
// HONEST TOPOLOGY LABEL: this is NOT physical multi-host. Everything
// runs on ONE VM, one kernel. Physical multi-host is NOT TESTED here
// and is not claimed. What this harness adds over
// scripts/multihost-chaos.mjs (two PG processes, TCP proxies, one
// network namespace) is the strongest isolation this VM permits:
//
//   * primary, standby and app hosts each run in a SEPARATE Linux
//     network namespace (unshare -n) with its own loopback, veth
//     interface, distinct TEST-NET-3 address (203.0.113.0/30s) and
//     routing table; the supervisor/router has its own namespace.
//     Named namespaces (ip netns add/exec, nsenter) are rejected by
//     this VM (setns: Operation not permitted), so each namespace is
//     held by an agent process that configures itself.
//   * PostgreSQL listens ONLY on 127.0.0.1:15432 inside its own
//     namespace (same port on both nodes: loopback isolation proof).
//   * Inter-node bytes cross namespace boundaries through a
//     byte-relay (inherited pipes, rootless-networking style),
//     because this VM's egress policy blocks TCP connect() to any
//     non-loopback address (RFC1918: EPERM; TEST-NET/public in a
//     child namespace: ENETUNREACH/EPERM) and blocks the netfilter
//     netlink socket, so iptables/nft cannot run in ANY namespace
//     here (both proven by the boundary probes below, not assumed).
//     Partitions are therefore enforced as bidirectional relay
//     sever+reject PLUS blackhole routes in both nodes' routing
//     tables (IP-layer drop both directions).
//   * Streaming replication is synchronous (remote_apply); fencing
//     is a monotonic epoch token enforced by a BEFORE INSERT trigger
//     plus network isolation and read-only quarantine of the old
//     primary after promotion.
//
// Safety assertions: lost synchronous-acknowledged reservations = 0,
// duplicate reservations after failover = 0, stale-epoch writes
// rejected on both the new and the fenced old primary, every
// partition failure fail-closed (no ack => retry same key).
//
// Usage: node scripts/netns-multihost-chaos.mjs [--keep] [--out f]
// Requires: unshare/ip (iproute2), PostgreSQL binaries (see
// discoverPgBin), and either CAP_NET_ADMIN or root-in-a-user-
// namespace with CAP_SETUID/CAP_SETGID to map uids (this VM). With
// none of those it exits 2 (skip, not a pass), or 1 under
// PRAESIDIUM_NETNS_REQUIRE=1. Local trust auth only, loopback only,
// no secrets anywhere, no external network route from any node.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { createReadStream, createWriteStream, mkdtempSync, mkdirSync,
  writeFileSync, appendFileSync, existsSync, chmodSync, rmSync,
  readFileSync, renameSync, readlinkSync } from 'node:fs';
import { tmpdir, homedir, hostname, userInfo } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import pg from 'pg';
import { PostgresGuardStore } from '../src/stores/postgres-store.mjs';
import { discoverPgBin, summarize } from './multihost-chaos.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PG_PORT = 15432;          // inside each node's own loopback
const RELAY_PRIMARY = 15433;    // relay listen: -> primary PG
const RELAY_STANDBY = 15434;    // relay listen: -> standby PG
export const NODES = {
  primary: { ip: '203.0.113.2', gw: '203.0.113.1' },
  standby: { ip: '203.0.113.6', gw: '203.0.113.5' },
  app:     { ip: '203.0.113.10', gw: '203.0.113.9' },
};

// ---------- relay frame codec (pure, unit-testable)
// Frame: [u32be payloadLen][u8 type][u32be channelId][payload]
export const FRAME = { OPEN: 1, OPEN_OK: 2, OPEN_ERR: 3, DATA: 4, CLOSE: 5 };
export function encodeFrame(type, channelId, payload = Buffer.alloc(0)) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
  const head = Buffer.alloc(9);
  head.writeUInt32BE(body.length, 0);
  head.writeUInt8(type, 4);
  head.writeUInt32BE(channelId >>> 0, 5);
  return Buffer.concat([head, body]);
}
export class FrameParser {
  constructor(onFrame) { this.buf = Buffer.alloc(0); this.onFrame = onFrame; }
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      if (this.buf.length < 9) return;
      const len = this.buf.readUInt32BE(0);
      if (this.buf.length < 9 + len) return;
      const type = this.buf.readUInt8(4);
      const channelId = this.buf.readUInt32BE(5);
      const payload = this.buf.subarray(9, 9 + len);
      this.buf = this.buf.subarray(9 + len);
      this.onFrame(type, channelId, Buffer.from(payload));
    }
  }
}
// Directed-edge partition state: a partition between a and b blocks
// BOTH directions; heal removes both. Pure and unit-testable.
export class PartitionSet {
  constructor() { this.blocked = new Set(); this.stats = new Map(); }
  set(a, b, on) {
    for (const e of [`${a}>${b}`, `${b}>${a}`])
      on ? this.blocked.add(e) : this.blocked.delete(e);
  }
  isBlocked(from, to) { return this.blocked.has(`${from}>${to}`); }
  count(edge, kind, n = 1) {
    const s = this.stats.get(edge) ||
      { bytes: 0, opened: 0, rejected: 0, severed: 0 };
    s[kind] += n; this.stats.set(edge, s);
  }
  snapshot() { return Object.fromEntries(this.stats); }
}

// ---------- agent mode: one per network namespace.
// Control: JSON lines on stdin/stdout. Data: relay frames on fd 3
// (supervisor -> agent) and fd 4 (agent -> supervisor).
async function agentMain(name) {
  const dataIn = createReadStream(null, { fd: 3, autoClose: false });
  const dataOut = createWriteStream(null, { fd: 4, autoClose: false });
  const sendFrame = (t, id, p) => dataOut.write(encodeFrame(t, id, p));
  const sockets = new Map(); // channelId -> local socket
  let nextLocal = 1;
  const parser = new FrameParser((type, id, payload) => {
    if (type === FRAME.OPEN) {
      // Inbound channel: connect to a loopback service in this ns.
      let req; try { req = JSON.parse(payload.toString()); } catch { return; }
      const s = connect(req.port, '127.0.0.1');
      sockets.set(id, s);
      s.on('connect', () => sendFrame(FRAME.OPEN_OK, id));
      s.on('data', d => sendFrame(FRAME.DATA, id, d));
      s.on('error', () => { sendFrame(FRAME.OPEN_ERR, id); sockets.delete(id); });
      s.on('close', () => { sendFrame(FRAME.CLOSE, id); sockets.delete(id); });
    } else if (type === FRAME.DATA) {
      sockets.get(id)?.write(payload);
    } else if (type === FRAME.CLOSE || type === FRAME.OPEN_ERR) {
      const s = sockets.get(id); sockets.delete(id); s?.destroy();
    } else if (type === FRAME.OPEN_OK) {
      sockets.get(id)?.resume();
    }
  });
  dataIn.on('data', c => parser.push(c));
  const listeners = new Map();
  const reply = obj => process.stdout.write(JSON.stringify(obj) + '\n');
  const rl = readline.createInterface({ input: process.stdin });
  for await (const line of rl) {
    let req; try { req = JSON.parse(line); } catch { continue; }
    try {
      if (req.op === 'exec') {
        const r = await new Promise(res => {
          const c = spawn(req.cmd, req.args || [],
            { env: { ...process.env, ...(req.env || {}) } });
          let out = '', err = '';
          const killer = setTimeout(() => c.kill('SIGKILL'),
            req.timeoutMs || 60000);
          c.stdout.on('data', d => { out += d; });
          c.stderr.on('data', d => { err += d; });
          c.on('error', e => { clearTimeout(killer);
            res({ code: -1, out, err: String(e) }); });
          c.on('close', code => { clearTimeout(killer);
            res({ code, out: out.slice(-4000), err: err.slice(-4000) }); });
        });
        reply({ id: req.id, ...r });
      } else if (req.op === 'tcp') {
        const t0 = Date.now();
        const r = await new Promise(res => {
          const s = connect(req.port, req.host);
          const to = setTimeout(() => { s.destroy();
            res({ ok: false, err: 'timeout' }); }, req.timeout || 2000);
          s.on('connect', () => { clearTimeout(to); s.destroy();
            res({ ok: true }); });
          s.on('error', e => { clearTimeout(to);
            res({ ok: false, err: e.code || String(e) }); });
        });
        reply({ id: req.id, ...r, ms: Date.now() - t0 });
      } else if (req.op === 'listen') {
        // Relay listener: local TCP -> channel to another node.
        const srv = createServer(sock => {
          const id = nextLocal++;
          sockets.set(id, sock);
          sock.pause();
          sock.on('data', d => sendFrame(FRAME.DATA, id, d));
          sock.on('error', () => {});
          sock.on('close', () => { sendFrame(FRAME.CLOSE, id);
            sockets.delete(id); });
          sendFrame(FRAME.OPEN, id,
            JSON.stringify({ to: req.to, port: req.servicePort }));
        });
        await new Promise((res, rej) => {
          srv.once('error', rej);
          srv.listen(req.port, '127.0.0.1', res);
        });
        listeners.set(req.port, srv);
        reply({ id: req.id, ok: true });
      } else if (req.op === 'info') {
        reply({ id: req.id, ok: true, name,
          netns: readlinkSync('/proc/self/ns/net'), pid: process.pid });
      } else if (req.op === 'shutdown') {
        reply({ id: req.id, ok: true });
        process.exit(0);
      } else {
        reply({ id: req.id, ok: false, err: `unknown op ${req.op}` });
      }
    } catch (e) {
      reply({ id: req.id, ok: false, err: String(e?.message || e) });
    }
  }
}

// ---------- outer mode: prove the physical boundary, then re-exec
// inside a user+network namespace (supervisor/router namespace).
function sh(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15000 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
function tcpProbe(host, port, timeout = 1200) {
  return new Promise(res => {
    const s = connect(port, host);
    const to = setTimeout(() => { s.destroy(); res('timeout'); }, timeout);
    s.on('connect', () => { clearTimeout(to); s.destroy(); res('ok'); });
    s.on('error', e => { clearTimeout(to); res(e.code || 'error'); });
  });
}
async function boundaryProbes() {
  const capEff = Number(BigInt('0x' +
    (readFileSync('/proc/self/status', 'utf8')
      .match(/CapEff:\s*([0-9a-f]+)/)?.[1] || '0')));
  const hasNetAdmin = (capEff & (1 << 12)) !== 0; // CAP_NET_ADMIN
  const probeNs = `praesidium-probe-${process.pid}`;
  const netnsAdd = sh('ip', ['netns', 'add', probeNs]);
  sh('ip', ['netns', 'del', probeNs]);
  try { rmSync(`/run/netns/${probeNs}`, { force: true }); } catch {}
  const b = {
    hostname: hostname(),
    kernel: sh('uname', ['-r']).out.trim(),
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    docker: sh('sh', ['-c', 'command -v docker || true']).out.trim() || null,
    podman: sh('sh', ['-c', 'command -v podman || true']).out.trim() || null,
    kvm: existsSync('/dev/kvm'),
    virt: sh('systemd-detect-virt', []).out.trim() || null,
    capNetAdmin: hasNetAdmin,
    ipNetnsAddCode: netnsAdd.code,
    ipNetnsAddErr: netnsAdd.out.trim().slice(0, 160),
    nftCode: sh('nft', ['list', 'tables']).code,
    iptablesCode: sh('iptables', ['-L', '-n']).code,
    connectRfc1918: await tcpProbe('10.77.0.1', 15432),
    connectLoopback: await tcpProbe('127.0.0.1', 1),
    hostNetns: (() => { try {
      return execFileSync('readlink', ['/proc/self/ns/net'],
        { encoding: 'utf8' }).trim(); } catch { return null; } })(),
  };
  console.log('boundary: ' + JSON.stringify(b));
  return b;
}

async function outerMain(argv) {
  const bin = discoverPgBin();
  if (!bin) {
    console.error('NETNS-CHAOS SKIP: no PostgreSQL binaries found ' +
      '(set PRAESIDIUM_PG_BIN). Not a pass.');
    process.exit(process.env.PRAESIDIUM_NETNS_REQUIRE ? 1 : 2);
  }
  for (const tool of ['unshare', 'ip']) {
    if (sh('sh', ['-c', `command -v ${tool}`]).code !== 0) {
      console.error(`NETNS-CHAOS SKIP: ${tool} not found. Not a pass.`);
      process.exit(process.env.PRAESIDIUM_NETNS_REQUIRE ? 1 : 2);
    }
  }
  const boundary = await boundaryProbes();
  const env = { ...process.env,
    PRAESIDIUM_NETNS_BOUNDARY: JSON.stringify(boundary) };
  // Node namespaces have no egress; do not carry proxy config (or
  // any credential embedded in it) into the isolated namespaces.
  for (const k of Object.keys(env)) if (/proxy/i.test(k)) delete env[k];
  const ready = join(tmpdir(), `praesidium-netns-ready-${process.pid}`);
  rmSync(ready, { force: true });
  // Supervisor in its own user+network namespace; this process maps
  // uids/gids 0..65535 into it (requires CAP_SETUID/CAP_SETGID here,
  // true for root-in-userns on this VM) so agents can drop to
  // nobody for PostgreSQL while keeping CAP_NET_ADMIN in-namespace.
  const child = spawn('unshare',
    ['-U', '-n', '--keep-caps', 'sh', '-c',
     'while [ ! -f "$1" ]; do sleep 0.02; done; shift; exec "$@"',
     'sh', ready, process.execPath, SELF, '--inner', ...argv],
    { env, stdio: 'inherit' });
  await sleep(400);
  let mapped = true;
  try {
    writeFileSync(`/proc/${child.pid}/uid_map`, '0 0 65536');
    writeFileSync(`/proc/${child.pid}/gid_map`, '0 0 65536');
  } catch (e) {
    mapped = false;
    console.error(`NETNS-CHAOS: uid/gid map failed (${e.code || e}); ` +
      'cannot create isolated namespaces here. Not a pass.');
    child.kill('SIGKILL');
    process.exit(process.env.PRAESIDIUM_NETNS_REQUIRE ? 1 : 2);
  }
  if (mapped) writeFileSync(ready, '');
  const killer = setTimeout(() => child.kill('SIGKILL'), 900000);
  const code = await new Promise(res => child.on('close', res));
  clearTimeout(killer);
  rmSync(ready, { force: true });
  process.exit(code ?? 1);
}

// ---------- inner mode: supervisor/router in its own namespace
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 400) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  return !!ok;
}
async function waitFor(label, fn, timeoutMs = 90000, stepMs = 500) {
  const t0 = Date.now();
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch {}
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout: ${label}`);
    await sleep(stepMs);
  }
}

class Agent {
  constructor(name, router) {
    this.name = name; this.router = router;
    this.seq = 0; this.pending = new Map();
    this.proc = spawn('unshare',
      ['-n', process.execPath, SELF, '--agent', name],
      { stdio: ['pipe', 'pipe', 'inherit', 'pipe', 'pipe'] });
    this.pid = this.proc.pid;
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', l => {
      try { const m = JSON.parse(l);
        const p = this.pending.get(m.id);
        if (p) { this.pending.delete(m.id); p(m); } } catch {}
    });
    this.parser = new FrameParser((t, id, p) =>
      router.fromAgent(name, t, id, p));
    this.proc.stdio[4].on('data', c => this.parser.push(c));
  }
  call(req, timeoutMs = 90000) {
    const id = ++this.seq;
    return new Promise((res, rej) => {
      const to = setTimeout(() => { this.pending.delete(id);
        rej(new Error(`agent ${this.name} timeout: ${req.op}`)); }, timeoutMs);
      this.pending.set(id, m => { clearTimeout(to); res(m); });
      this.proc.stdin.write(JSON.stringify({ id, ...req }) + '\n');
    });
  }
  async exec(cmd, args, opts = {}) {
    const r = await this.call({ op: 'exec', cmd, args,
      env: opts.env, timeoutMs: opts.timeoutMs || 60000 },
      (opts.timeoutMs || 60000) + 15000);
    if (r.code !== 0 && !opts.allowFail)
      throw new Error(`${this.name}: ${cmd} ${args.join(' ')} -> ` +
        `${r.code}: ${(r.err || r.out || '').slice(-600)}`);
    return r;
  }
  sh(script, opts) { return this.exec('sh', ['-c', script], opts); }
  tcp(host, port, timeout = 1500) {
    return this.call({ op: 'tcp', host, port, timeout });
  }
  frame(type, id, payload) {
    this.proc.stdio[3].write(encodeFrame(type, id, payload));
  }
  kill() { try { this.proc.kill('SIGKILL'); } catch {} }
}

// Byte router between node namespaces. A channel is opened by a
// relay listener in the source namespace (or by the supervisor
// itself, node "mgmt") and terminates at a loopback service in the
// destination namespace. Partition = sever existing channels +
// reject new opens, in BOTH directions.
class Router {
  constructor() {
    this.agents = new Map();
    this.partitions = new PartitionSet();
    this.channels = new Map(); // globalId -> channel
    this.byLocal = new Map();  // `${from}:${localId}` -> globalId
    this.nextGlobal = 1000000;
  }
  register(agent) { this.agents.set(agent.name, agent); }
  edge(from, to) { return `${from}>${to}`; }
  fromAgent(from, type, id, payload) {
    if (type === FRAME.OPEN) {
      let req; try { req = JSON.parse(payload.toString()); } catch { return; }
      const edge = this.edge(from, req.to);
      if (this.partitions.isBlocked(from, req.to)) {
        this.partitions.count(edge, 'rejected');
        this.agents.get(from)?.frame(FRAME.OPEN_ERR, id);
        return;
      }
      const gid = this.nextGlobal++;
      const dest = this.agents.get(req.to);
      const ch = { gid, from, to: req.to, localId: id,
        sendToFrom: buf => this.agents.get(from)?.frame(FRAME.DATA, id, buf),
        closeFrom: () => this.agents.get(from)?.frame(FRAME.CLOSE, id) };
      this.channels.set(gid, ch);
      this.byLocal.set(`${from}:${id}`, gid);
      this.partitions.count(edge, 'opened');
      dest?.frame(FRAME.OPEN, gid, JSON.stringify({ port: req.port }));
    } else if (type === FRAME.DATA) {
      const gid = this.byLocal.get(`${from}:${id}`) ?? id;
      const ch = this.channels.get(gid);
      if (!ch) return;
      if (ch.from === from) {
        this.partitions.count(this.edge(ch.from, ch.to), 'bytes', payload.length);
        this.agents.get(ch.to)?.frame(FRAME.DATA, gid, payload);
      } else if (ch.to === from) {
        this.partitions.count(this.edge(ch.to, ch.from), 'bytes', payload.length);
        ch.sendToFrom(payload);
      }
    } else if (type === FRAME.OPEN_OK) {
      const ch = this.channels.get(id);
      if (ch && ch.to === from) {
        if (ch.from === 'mgmt') ch.resumeFrom?.();
        else this.agents.get(ch.from)?.frame(FRAME.OPEN_OK, ch.localId);
      }
    } else if (type === FRAME.OPEN_ERR || type === FRAME.CLOSE) {
      const gid = this.byLocal.get(`${from}:${id}`) ?? id;
      const ch = this.channels.get(gid);
      if (!ch) return;
      this.channels.delete(gid);
      this.byLocal.delete(`${ch.from}:${ch.localId}`);
      if (ch.to === from) ch.closeFrom();
      else this.agents.get(ch.to)?.frame(FRAME.CLOSE, gid);
    }
  }
  // Supervisor-originated channel (mgmt -> node loopback service).
  listenLocal(port, to, servicePort) {
    const srv = createServer(sock => {
      const edge = this.edge('mgmt', to);
      if (this.partitions.isBlocked('mgmt', to)) {
        this.partitions.count(edge, 'rejected');
        sock.destroy(); return;
      }
      const gid = this.nextGlobal++;
      const ch = { gid, from: 'mgmt', to, localId: null,
        sendToFrom: buf => { if (!sock.destroyed) sock.write(buf); },
        closeFrom: () => sock.destroy() };
      this.channels.set(gid, ch);
      this.partitions.count(edge, 'opened');
      sock.pause();
      sock.on('data', d => {
        this.partitions.count(edge, 'bytes', d.length);
        this.agents.get(to)?.frame(FRAME.DATA, gid, d);
      });
      sock.on('error', () => {});
      sock.on('close', () => {
        if (this.channels.delete(gid))
          this.agents.get(to)?.frame(FRAME.CLOSE, gid);
      });
      // OPEN_OK from dest resumes via fromAgent -> frame to mgmt is
      // a no-op there; resume here after a tick is unsafe, so the
      // router resumes mgmt sockets in fromAgent OPEN_OK branch:
      ch.resumeFrom = () => sock.resume();
      this.agents.get(to)?.frame(FRAME.OPEN, gid,
        JSON.stringify({ port: servicePort }));
    });
    return new Promise((res, rej) => {
      srv.once('error', rej);
      srv.listen(port, '127.0.0.1', () => res(srv));
    });
  }
  setPartition(a, b, on) {
    this.partitions.set(a, b, on);
    if (!on) return 0;
    let severed = 0;
    for (const ch of [...this.channels.values()]) {
      if ((ch.from === a && ch.to === b) ||
          (ch.from === b && ch.to === a)) {
        severed++;
        this.partitions.count(this.edge(ch.from, ch.to), 'severed');
        this.channels.delete(ch.gid);
        this.byLocal.delete(`${ch.from}:${ch.localId}`);
        ch.closeFrom();
        this.agents.get(ch.to)?.frame(FRAME.CLOSE, ch.gid);
      }
    }
    return severed;
  }
}

async function innerMain(argv) {
  const keep = argv.includes('--keep');
  const outIdx = argv.indexOf('--out');
  const outPath = outIdx >= 0 ? argv[outIdx + 1] : null;
  const boundary = JSON.parse(process.env.PRAESIDIUM_NETNS_BOUNDARY || '{}');
  let bin = discoverPgBin();
  if (!bin) throw new Error('no PostgreSQL binaries (inner)');
  const work = mkdtempSync(join(tmpdir(), 'praesidium-netns-'));
  chmodSync(work, 0o755);
  console.log(`topology: primary/standby/app in separate network ` +
    `namespaces + supervisor/router namespace, ONE VM/kernel ` +
    `(NOT physical multi-host); workdir ${work}`);
  // Boundary evidence: physical multi-host is unavailable here.
  check('N0 physical boundary: no docker/podman, no /dev/kvm ' +
    '(single VM, one kernel; physical multi-host NOT TESTED)',
    !boundary.docker && !boundary.podman && !boundary.kvm,
    `host=${boundary.hostname} kernel=${boundary.kernel} ` +
    `virt=${boundary.virt} docker=${boundary.docker} ` +
    `podman=${boundary.podman} kvm=${boundary.kvm}`);
  check('N0 host namespace cannot create named netns or netfilter ' +
    'rules (CAP_NET_ADMIN absent, setns/netlink-netfilter EPERM)',
    boundary.capNetAdmin === false && boundary.ipNetnsAddCode !== 0 &&
    boundary.nftCode !== 0 && boundary.iptablesCode !== 0,
    `capNetAdmin=${boundary.capNetAdmin} ipNetnsAdd=${boundary.ipNetnsAddCode} ` +
    `(${boundary.ipNetnsAddErr}) nft=${boundary.nftCode} ` +
    `iptables=${boundary.iptablesCode}`);
  check('N0 egress policy blocks TCP connect to RFC1918 addresses ' +
    '(IP data path between namespaces is policy-blocked; relay used)',
    boundary.connectRfc1918 === 'EPERM',
    `connect 10.77.0.1 -> ${boundary.connectRfc1918}`);

  // PostgreSQL refuses root; run servers as nobody. If the bin tree
  // is not traversable by nobody (~/pg-tools), copy it (as in
  // multihost-chaos.mjs; symlinks must survive: cp -a).
  const asNobody = (cmd, args) => ['setpriv',
    ['--reuid=nobody', '--regid=nogroup', '--clear-groups', cmd, ...args]];
  const probe = spawnSync(...asNobody(join(bin, 'postgres'), ['--version']),
    { encoding: 'utf8' });
  if (probe.status !== 0) {
    const dst = join(work, 'pg-native');
    mkdirSync(dst);
    execFileSync('cp', ['-a', `${dirname(bin)}/.`, dst]);
    execFileSync('chmod', ['-R', 'a+rX', dst]);
    bin = join(dst, 'bin');
    const p2 = spawnSync(...asNobody(join(bin, 'postgres'), ['--version']),
      { encoding: 'utf8' });
    if (p2.status !== 0) throw new Error('postgres not runnable as nobody: ' +
      (p2.stderr || p2.stdout));
    console.log(`copied PG tree to ${dst} (bin not traversable by nobody)`);
  }
  const version = spawnSync(join(bin, 'postgres'), ['--version'],
    { encoding: 'utf8' }).stdout.trim();
  console.log(version);
  const own = dir => execFileSync('chown', ['-R', 'nobody:nogroup', dir]);
  own(work);

  const router = new Router();
  const agents = {};
  const localServers = [];
  const sup = (cmd, args) => {
    const r = spawnSync(cmd, args, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`supervisor ${cmd} ${args.join(' ')}` +
      ` -> ${r.status}: ${(r.stdout + r.stderr).slice(-400)}`);
    return r;
  };
  let primaryUp = false, standbyUp = false;
  const pData = join(work, 'primary'), sData = join(work, 'standby');
  const url = port => `postgres://postgres@127.0.0.1:${port}/praesidium`;
  const sql = async (node, text, params) => {
    const port = node === 'primary' ? RELAY_PRIMARY : RELAY_STANDBY;
    // Admin sessions commit locally: on the fenced old primary
    // synchronous_standby_names='*' with no standby would otherwise
    // hang fencing writes. Reserve sync semantics are exercised
    // through the child, not these admin sessions.
    const pool = new pg.Pool({ connectionString: url(port), max: 2,
      connectionTimeoutMillis: 3000, query_timeout: 10000,
      options: '-c synchronous_commit=local' });
    pool.on('error', () => {});
    try { return (await pool.query(text, params)).rows; }
    finally { await pool.end().catch(() => {}); }
  };
  const pgCtl = (agent, data, args, opts = {}) =>
    agent.exec('setpriv', ['--reuid=nobody', '--regid=nogroup',
      '--clear-groups', join(bin, 'pg_ctl'), '-D', data, ...args],
      { env: { HOME: work, LC_ALL: 'C' }, timeoutMs: 90000, ...opts });
  const startServer = async (agent, data, logName) => {
    // Per-node unix socket dir: both servers use the same port in
    // separate loopbacks, so a shared socket dir would lock-conflict.
    const sockDir = join(work, `sock-${agent.name}`);
    mkdirSync(sockDir, { recursive: true }); own(sockDir);
    await pgCtl(agent, data, ['-l', join(work, logName), '-w', '-t', '60',
      '-o', `-p ${PG_PORT} -c listen_addresses=127.0.0.1 ` +
        `-c unix_socket_directories=${sockDir}`, 'start']);
  };
  const stopServer = async (agent, data, mode = 'fast') => {
    await pgCtl(agent, data, ['-m', mode, '-w', '-t', '30', 'stop'],
      { allowFail: true });
  };
  const reserve = async (via, key, { sync = 'remote_apply', epoch = 1,
      timeoutMs = 15000, host = 'app-A', target = 'primary' } = {}) => {
    const port = target === 'primary' ? RELAY_PRIMARY : RELAY_STANDBY;
    const env = { MH_URL: url(port), MH_KEY: key, MH_SYNC: sync,
      MH_TIMEOUT_MS: String(timeoutMs), MH_HOST: host,
      MH_EPOCH: String(epoch) };
    let out;
    if (via === 'mgmt') {
      // Async spawn: the supervisor is the relay router, so blocking
      // its event loop (spawnSync) would deadlock the child's
      // connection through the mgmt relay listener.
      out = await new Promise(res => {
        const c = spawn(process.execPath,
          [join(ROOT, 'scripts/netns-chaos-child.mjs')],
          { env: { ...process.env, ...env } });
        let buf = '';
        const killer = setTimeout(() => c.kill('SIGKILL'),
          timeoutMs + 20000);
        c.stdout.on('data', d => { buf += d; });
        c.on('error', () => { clearTimeout(killer); res(buf); });
        c.on('close', () => { clearTimeout(killer); res(buf); });
      });
    } else {
      const r = await agents[via].exec(process.execPath,
        [join(ROOT, 'scripts/netns-chaos-child.mjs')],
        { env, timeoutMs: timeoutMs + 20000, allowFail: true });
      out = r.out || '';
    }
    try { return JSON.parse(out.trim().split('\n').at(-1)); }
    catch { return { reserved: false, blocked: false, ambiguous: true,
      error: `child unparsable: ${out}`.slice(0, 300) }; }
  };
  const rowCount = async (node, key) => Number((await sql(node,
    `SELECT count(*)::int AS n FROM settleback_reservations
     WHERE idempotency_key = $1`, [key]))[0].n);
  const streaming = async () => {
    const rows = await sql('primary',
      `SELECT state, sync_state FROM pg_stat_replication`);
    return rows.length === 1 && rows[0].state === 'streaming' ? rows[0] : null;
  };
  const caughtUp = async () => {
    const [p] = await sql('primary', `SELECT pg_current_wal_lsn()::text AS lsn`);
    const [s] = await sql('standby',
      `SELECT pg_last_wal_replay_lsn()::text AS lsn,
              pg_is_in_recovery() AS rec,
              pg_last_wal_replay_lsn() >= $1::pg_lsn AS caught`, [p.lsn]);
    return s.rec && s.caught ? { p: p.lsn, s: s.lsn } : null;
  };
  // Partition both directions: relay sever+reject AND blackhole
  // routes in both nodes (IP-layer drop; iptables/nft unavailable).
  const setPartition = async (a, b, on) => {
    const severed = router.setPartition(a, b, on);
    for (const [node, peer] of [[a, b], [b, a]]) {
      if (!agents[node] || !NODES[peer]) continue;
      const cmd = on
        ? `ip route add blackhole ${NODES[peer].ip}/32`
        : `ip route del blackhole ${NODES[peer].ip}/32`;
      await agents[node].sh(cmd, { allowFail: true });
    }
    return severed;
  };

  try {
    // ---- namespaces, veth, addresses, routes
    sup('ip', ['link', 'set', 'lo', 'up']);
    sup('sysctl', ['-w', 'net.ipv4.ip_forward=1']);
    for (const [name, { ip, gw }] of Object.entries(NODES)) {
      const agent = new Agent(name, router);
      agents[name] = agent; router.register(agent);
      await sleep(350);
      sup('ip', ['link', 'add', `v-${name}`, 'type', 'veth',
        'peer', 'name', 'eth0']);
      sup('ip', ['link', 'set', 'eth0', 'netns', String(agent.pid)]);
      sup('ip', ['addr', 'add', `${gw}/30`, 'dev', `v-${name}`]);
      sup('ip', ['link', 'set', `v-${name}`, 'up']);
      await agent.sh(`ip link set lo up; ip addr add ${ip}/30 dev eth0; ` +
        `ip link set eth0 up; ip route add default via ${gw}`);
    }
    const infos = {};
    for (const name of Object.keys(NODES))
      infos[name] = await agents[name].call({ op: 'info' });
    const supNetns = readlinkSync('/proc/self/ns/net');
    const inodes = [supNetns, ...Object.values(infos).map(i => i.netns)];
    check('N1 four distinct network namespaces (mgmt/primary/' +
      'standby/app), none is the host namespace',
      new Set(inodes).size === 4 && !inodes.includes(boundary.hostNetns),
      inodes.join(' '));
    let addrOk = true; const addrDetail = [];
    for (const [name, { ip }] of Object.entries(NODES)) {
      const r = await agents[name].sh('ip -br addr; ip route');
      addrDetail.push(`${name}=${ip}`);
      if (!r.out.includes(ip) || !r.out.includes('default via')) addrOk = false;
    }
    check('N1 veth + distinct TEST-NET-3 addresses + default routes ' +
      'in each node namespace', addrOk, addrDetail.join(' '));
    const peerTcp = await agents.primary.tcp(NODES.standby.ip, PG_PORT);
    check('N1 direct IP connect primary->standby address is ' +
      'policy-blocked (relay is the only data path; disclosed)',
      !peerTcp.ok, JSON.stringify(peerTcp));
    const egress = await agents.app.tcp('198.19.0.1', 53);
    check('N1 app namespace has no external egress route',
      !egress.ok, JSON.stringify(egress));

    // ---- relay listeners (loopback in each namespace)
    await agents.standby.call({ op: 'listen', port: RELAY_PRIMARY,
      to: 'primary', servicePort: PG_PORT });
    await agents.primary.call({ op: 'listen', port: RELAY_STANDBY,
      to: 'standby', servicePort: PG_PORT });
    await agents.app.call({ op: 'listen', port: RELAY_PRIMARY,
      to: 'primary', servicePort: PG_PORT });
    await agents.app.call({ op: 'listen', port: RELAY_STANDBY,
      to: 'standby', servicePort: PG_PORT });
    localServers.push(await router.listenLocal(RELAY_PRIMARY,
      'primary', PG_PORT));
    localServers.push(await router.listenLocal(RELAY_STANDBY,
      'standby', PG_PORT));

    // ---- build primary, schema + fencing, standby copy
    mkdirSync(pData); own(pData);
    await agents.primary.exec('setpriv', ['--reuid=nobody',
      '--regid=nogroup', '--clear-groups', join(bin, 'initdb'),
      '-D', pData, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8',
      '--no-instructions'], { env: { HOME: work, LC_ALL: 'C' },
      timeoutMs: 90000 });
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
    await startServer(agents.primary, pData, 'primary.log');
    primaryUp = true;
    { const pool = new pg.Pool({ connectionString:
        `postgres://postgres@127.0.0.1:${RELAY_PRIMARY}/postgres`,
        connectionTimeoutMillis: 3000, query_timeout: 10000 });
      pool.on('error', () => {});
      await pool.query('CREATE DATABASE praesidium');
      await pool.end(); }
    await sql('primary', `CREATE ROLE replicator WITH REPLICATION LOGIN`);
    { const pool = new pg.Pool({ connectionString: url(RELAY_PRIMARY),
        max: 2, connectionTimeoutMillis: 3000, query_timeout: 10000 });
      pool.on('error', () => {});
      await new PostgresGuardStore(pool).init();
      await pool.end(); }
    await sql('primary', `
      CREATE TABLE praesidium_fencing (
        id int PRIMARY KEY, epoch bigint NOT NULL, holder text NOT NULL);
      INSERT INTO praesidium_fencing VALUES (1, 1, 'primary');
      CREATE FUNCTION praesidium_fence_check() RETURNS trigger AS $$
      DECLARE cur bigint; presented text;
      BEGIN
        SELECT epoch INTO cur FROM praesidium_fencing WHERE id = 1;
        presented := current_setting('praesidium.epoch', true);
        IF presented IS NULL OR presented = '' OR presented::bigint < cur THEN
          RAISE EXCEPTION 'fencing: stale epoch % < current epoch %',
            presented, cur;
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql;
      CREATE TRIGGER praesidium_fence
        BEFORE INSERT ON settleback_reservations
        FOR EACH ROW EXECUTE FUNCTION praesidium_fence_check();`);
    await sql('primary', 'CHECKPOINT');
    await stopServer(agents.primary, pData, 'fast'); primaryUp = false;
    mkdirSync(sData);
    execFileSync('cp', ['-a', `${pData}/.`, sData]);
    for (const f of ['postmaster.pid', 'postmaster.opts'])
      rmSync(join(sData, f), { force: true });
    writeFileSync(join(sData, 'standby.signal'), '');
    appendFileSync(join(sData, 'postgresql.auto.conf'),
      `primary_conninfo = 'host=127.0.0.1 port=${RELAY_PRIMARY} ` +
      `user=replicator application_name=standby1'\n`);
    own(sData); own(pData);
    await startServer(agents.primary, pData, 'primary.log');
    primaryUp = true;
    await startServer(agents.standby, sData, 'standby.log');
    standbyUp = true;
    await waitFor('standby streaming (pre-sync)', streaming);
    await sql('primary',
      `ALTER SYSTEM SET synchronous_standby_names = '*'`);
    await sql('primary', 'SELECT pg_reload_conf()');
    const rep = await waitFor('standby sync', async () => {
      const s = await streaming();
      return s?.sync_state === 'sync' ? s : null;
    });
    check('N1 synchronous streaming replication across namespaces ' +
      '(standby in recovery, same loopback port both nodes)',
      rep.sync_state === 'sync',
      `state=${rep.state} sync=${rep.sync_state} pgPort=${PG_PORT}`);
    const [rec] = await sql('standby',
      'SELECT pg_is_in_recovery() AS rec');
    check('N1 standby is in recovery (read-only replica)', rec.rec === true);
    let standbyWriteRejected = false;
    try { await sql('standby',
      `UPDATE praesidium_fencing SET epoch = epoch WHERE id = 1`); }
    catch (e) { standbyWriteRejected = /read-only/i.test(e.message); }
    check('N1 write attempt on standby rejected (read-only)',
      standbyWriteRejected);

    // ---- N2 baseline sync reserve from app namespace
    let r = await reserve('app', 'ns-sync-1');
    check('N2 sync reserve (remote_apply) acked from app namespace',
      r.reserved, JSON.stringify(r));
    check('N2 acked reservation already applied on standby',
      (await rowCount('standby', 'ns-sync-1')) === 1);
    r = await reserve('app', 'ns-sync-1', { host: 'app-B' });
    check('N2 duplicate from second app host blocked',
      !r.reserved && r.blocked);

    // ---- N3 partition primary<->standby, both directions
    const severed = await setPartition('primary', 'standby', true);
    const bhP = await agents.primary.sh('ip route');
    const bhS = await agents.standby.sh('ip route');
    check('N3 partition primary<->standby: relay severed + ' +
      'blackhole routes in BOTH nodes (iptables/nft unavailable, proven N0)',
      bhP.out.includes(`blackhole ${NODES.standby.ip}`) &&
      bhS.out.includes(`blackhole ${NODES.primary.ip}`),
      `severedChannels=${severed}`);
    r = await reserve('app', 'ns-replpart-sync',
      { sync: 'remote_apply', timeoutMs: 4000 });
    check('N3 sync reserve during replication partition fail-closed (no ack)',
      !r.reserved, JSON.stringify(r));
    r = await reserve('app', 'ns-replpart-async', { sync: 'local' });
    check('N3 async reserve acked but at-risk during partition ' +
      '(loss window labelled, not hidden)', r.reserved);
    await setPartition('primary', 'standby', false);
    await waitFor('standby streaming after heal', streaming);
    await waitFor('standby catch-up after heal', caughtUp);
    r = await reserve('app', 'ns-replpart-sync', { host: 'app-B' });
    check('N3 ambiguous sync attempt resolves exactly once after heal',
      (r.reserved || r.blocked) &&
      (await rowCount('primary', 'ns-replpart-sync')) === 1,
      JSON.stringify(r));
    r = await reserve('app', 'ns-replpart-async', { host: 'app-B' });
    check('N3 duplicate of at-risk async reservation blocked after heal',
      !r.reserved && r.blocked);
    check('N3 at-risk reservation reached standby after heal',
      (await rowCount('standby', 'ns-replpart-async')) === 1);

    // ---- N4 partition app<->primary, both directions
    await setPartition('app', 'primary', true);
    r = await reserve('app', 'ns-apppart-1', { timeoutMs: 4000 });
    check('N4 reserve during app-primary partition fail-closed (no ack)',
      !r.reserved, JSON.stringify(r));
    check('N4 partition created no reservation row',
      (await rowCount('primary', 'ns-apppart-1')) === 0);
    await setPartition('app', 'primary', false);
    r = await reserve('app', 'ns-apppart-1');
    check('N4 after heal, same key sync-reserves exactly once',
      r.reserved && (await rowCount('primary', 'ns-apppart-1')) === 1);
    r = await reserve('app', 'ns-apppart-1', { host: 'app-B' });
    check('N4 duplicate after heal blocked', !r.reserved && r.blocked);

    // ---- N5 primary crash SIGKILL + promote + fencing epoch bump
    const syncKeys = ['ns-sync-1', 'ns-apppart-1',
      'ns-crash-1', 'ns-crash-2', 'ns-crash-3'];
    for (const k of syncKeys.slice(2)) {
      r = await reserve('app', k);
      if (!r.reserved) throw new Error(`pre-crash sync reserve ${k} failed`);
    }
    check('N5 three sync reservations acked before crash', true);
    await waitFor('standby caught up pre-crash', caughtUp);
    const pid = Number(readFileSync(join(pData, 'postmaster.pid'), 'utf8')
      .split('\n')[0]);
    const crashT0 = Date.now();
    process.kill(pid, 'SIGKILL'); primaryUp = false;
    await waitFor('primary relay dead', async () => {
      try { await sql('primary', 'SELECT 1'); return false; }
      catch { return true; }
    }, 30000);
    await pgCtl(agents.standby, sData, ['-w', '-t', '60', 'promote']);
    await waitFor('standby promoted out of recovery', async () =>
      (await sql('standby', 'SELECT pg_is_in_recovery() AS rec'))[0].rec
        === false);
    const failoverMs = Date.now() - crashT0;
    await sql('standby', `UPDATE praesidium_fencing
      SET epoch = 2, holder = 'standby' WHERE id = 1`);
    await sql('standby',
      `ALTER SYSTEM SET synchronous_standby_names = ''`);
    await sql('standby', 'SELECT pg_reload_conf()');
    await sql('standby', 'CHECKPOINT');
    check('N5 standby promoted after primary SIGKILL, fencing epoch 1->2',
      true, `crash-to-promoted ${failoverMs}ms (manual pg_ctl promote, ` +
      'no automated failover claimed)');
    let lost = 0, dup = 0;
    for (const k of syncKeys) {
      if ((await rowCount('standby', k)) !== 1) lost++;
      const d = await reserve('app', k, { host: 'app-B', sync: 'local',
        epoch: 2, target: 'standby' });
      if (d.reserved) dup++;
    }
    check('N5 lost synchronous-acknowledged reservations after ' +
      'failover = 0', lost === 0, `lost=${lost}/${syncKeys.length} keys`);
    check('N5 duplicate reservations allowed after failover = 0',
      dup === 0, `dup=${dup}/${syncKeys.length} keys`);
    r = await reserve('app', 'ns-stale-epoch', { sync: 'local',
      epoch: 1, target: 'standby' });
    check('N5 stale-epoch (1) write rejected on new primary (epoch 2)',
      !r.reserved && /fencing/i.test(r.error || '') &&
      (await rowCount('standby', 'ns-stale-epoch')) === 0,
      JSON.stringify(r));
    r = await reserve('app', 'ns-after-failover', { sync: 'local',
      epoch: 2, target: 'standby' });
    check('N5 new reserve with epoch 2 works on promoted standby',
      r.reserved, JSON.stringify(r));

    // ---- N6 split-brain: old primary returns, detected, fenced
    await setPartition('app', 'primary', true);
    await setPartition('primary', 'standby', true);
    await startServer(agents.primary, pData, 'primary-restart.log');
    primaryUp = true;
    await sql('primary', 'CHECKPOINT');
    const [oldState] = await sql('primary',
      `SELECT pg_is_in_recovery() AS rec,
              (SELECT timeline_id FROM pg_control_checkpoint()) AS tl,
              (SELECT epoch FROM praesidium_fencing WHERE id=1) AS epoch`);
    const [newState] = await sql('standby',
      `SELECT pg_is_in_recovery() AS rec,
              (SELECT timeline_id FROM pg_control_checkpoint()) AS tl,
              (SELECT epoch FROM praesidium_fencing WHERE id=1) AS epoch`);
    check('N6 split-brain detected: both writable, divergent ' +
      'timelines, old epoch stale (old primary must never rejoin ' +
      'without pg_rewind/rebuild)',
      oldState.rec === false && newState.rec === false &&
      Number(newState.tl) > Number(oldState.tl) &&
      Number(oldState.epoch) === 1 && Number(newState.epoch) === 2,
      `old tl=${oldState.tl} epoch=${oldState.epoch}; ` +
      `new tl=${newState.tl} epoch=${newState.epoch}`);
    r = await reserve('mgmt', 'ns-after-failover', { sync: 'local',
      epoch: 1, host: 'mgmt-hazard-probe', target: 'primary' });
    check('N6 EXPECTED HAZARD: unfenced old primary (mgmt path, ' +
      'epoch 1) accepts a duplicate of a post-failover key — ' +
      'fencing is a mandatory operational control',
      r.reserved === true, JSON.stringify(r));
    // Fence step 1: epoch bump on old primary (app/standby relay
    // partitions already in place). Probe stale epoch BEFORE
    // read-only so the trigger rejection is isolated evidence.
    await sql('primary', `UPDATE praesidium_fencing
      SET epoch = 2, holder = 'standby (fenced)' WHERE id = 1`);
    r = await reserve('mgmt', 'ns-fence-probe-1', { sync: 'local',
      epoch: 1, host: 'mgmt-fence-probe', target: 'primary' });
    check('N6 fenced old primary rejects stale-epoch (1) write ' +
      '(fencing trigger)',
      !r.reserved && /fencing/i.test(r.error || ''),
      JSON.stringify(r));
    // Fence step 2: read-only quarantine + terminate sessions.
    await sql('primary', `ALTER DATABASE praesidium
      SET default_transaction_read_only = on`);
    await sql('primary', `SELECT pg_terminate_backend(pid)
      FROM pg_stat_activity
      WHERE datname = 'praesidium' AND pid <> pg_backend_pid()`);
    r = await reserve('mgmt', 'ns-fence-probe-2', { sync: 'local',
      epoch: 2, host: 'mgmt-fence-probe', target: 'primary' });
    check('N6 fenced old primary rejects even current-epoch (2) ' +
      'write (read-only quarantine)',
      !r.reserved && /read-only|fencing/i.test(r.error || ''),
      JSON.stringify(r));
    r = await reserve('app', 'ns-after-failover', { sync: 'local',
      epoch: 2, host: 'app-stale', target: 'primary', timeoutMs: 4000 });
    check('N6 app->old-primary path partitioned both directions ' +
      '(fail-closed)', !r.reserved, JSON.stringify(r));
    r = await reserve('standby', 'ns-fence-probe-3', { sync: 'local',
      epoch: 2, host: 'standby-probe', target: 'primary',
      timeoutMs: 4000 });
    check('N6 standby->old-primary path partitioned (fail-closed)',
      !r.reserved, JSON.stringify(r));
    r = await reserve('primary', 'ns-fence-probe-4', { sync: 'local',
      epoch: 2, host: 'old-primary-probe', target: 'standby',
      timeoutMs: 4000 });
    check('N6 old-primary->new-primary path partitioned (fail-closed); ' +
      'probe key absent on new primary',
      !r.reserved && (await rowCount('standby', 'ns-fence-probe-4')) === 0,
      JSON.stringify(r));
    await stopServer(agents.primary, pData, 'immediate');
    primaryUp = false;
    renameSync(pData, join(work, 'primary-quarantined'));
    check('N6 old primary stopped and data dir quarantined, not rejoined',
      existsSync(join(work, 'primary-quarantined')) && !existsSync(pData));

    // ---- N7 final audit + relay evidence
    const [audit] = await sql('standby', `
      SELECT count(*)::int AS rows,
             count(DISTINCT idempotency_key)::int AS keys
      FROM settleback_reservations WHERE idempotency_key LIKE 'ns-%'`);
    const expected = 8; // sync-1, replpart-sync, replpart-async,
    // apppart-1, crash-1..3, after-failover
    check('N7 surviving primary: one row per idempotency key, no duplicates',
      audit.rows === audit.keys && audit.rows === expected,
      `rows=${audit.rows} keys=${audit.keys} expected=${expected}`);
    const stats = router.partitions.snapshot();
    const bytes = e => stats[e]?.bytes || 0;
    check('N7 relay carried replication/app bytes both directions ' +
      'and recorded partition rejects/severs',
      bytes('standby>primary') > 0 && bytes('primary>standby') > 0 &&
      bytes('app>primary') > 0 &&
      (stats['app>primary']?.rejected || 0) > 0 &&
      (stats['primary>standby']?.severed || 0) +
      (stats['standby>primary']?.severed || 0) > 0,
      JSON.stringify(stats));
  } finally {
    if (standbyUp) await stopServer(agents.standby, sData, 'fast')
      .catch(() => {});
    if (primaryUp) await stopServer(agents.primary, pData, 'immediate')
      .catch(() => {});
    for (const s of localServers) s.close();
    for (const a of Object.values(agents)) a.kill();
    if (!keep) rmSync(work, { recursive: true, force: true });
    else console.log(`kept workdir ${work}`);
  }

  const summary = { ...summarize(results),
    topology: 'primary/standby/app in separate network namespaces ' +
      '(veth, distinct TEST-NET-3 addresses) + supervisor/router ' +
      'namespace, byte-relay data path, ONE VM/kernel; ' +
      'NOT physical multi-host (physical multi-host NOT TESTED)',
    postgres: version, boundary,
    routerStats: router.partitions.snapshot(), results };
  if (outPath) writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log(`NETNS-MULTIHOST-CHAOS ${summary.ok ? 'PASS' : 'FAIL'}: ` +
    `${summary.passed}/${summary.total} checks`);
  process.exit(summary.ok ? 0 : 1);
}

if (process.argv[1] &&
    fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const mode = argv[0] === '--agent' ? agentMain(argv[1] || 'node')
    : argv[0] === '--inner' ? innerMain(argv.slice(1))
    : outerMain(argv);
  Promise.resolve(mode).catch(e => {
    console.error('NETNS-CHAOS ERROR:', e?.stack || e);
    process.exit(1);
  });
}

// Multi-host chaos harness tests (docs/MULTIHOST-CHAOS-20261225.md).
// Pure helpers always run. The full two-PostgreSQL-process chaos run
// is opt-in (PRAESIDIUM_MULTIHOST=1, or PRAESIDIUM_MULTIHOST_REQUIRE=1
// to hard-fail instead of skip) so the default suite stays fast; CI
// runs it in .github/workflows/multihost-chaos.yml. Honest label:
// two PG server processes on ONE host is not physical multi-host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { TcpProxy, discoverPgBin, summarize }
  from '../scripts/multihost-chaos.mjs';

test('TcpProxy forwards, severs (partition), and heals', async () => {
  const echo = createServer(s => s.pipe(s));
  await new Promise(r => echo.listen(0, '127.0.0.1', r));
  const proxy = new TcpProxy(echo.address().port);
  await proxy.listen();
  const roundTrip = () => new Promise(resolve => {
    const c = connect(proxy.port, '127.0.0.1');
    let got = '';
    const done = v => { c.destroy(); resolve(v); };
    c.on('connect', () => c.write('ping'));
    c.on('data', d => { got += d; if (got === 'ping') done(true); });
    c.on('error', () => done(false));
    c.on('close', () => { if (got !== 'ping') done(false); });
    setTimeout(() => done(false), 3000).unref?.();
  });
  assert.equal(await roundTrip(), true, 'proxy forwards before sever');
  proxy.sever();
  assert.equal(await roundTrip(), false, 'severed proxy resets connections');
  proxy.heal();
  assert.equal(await roundTrip(), true, 'healed proxy forwards again');
  proxy.close(); echo.close();
});

test('TcpProxy blackhole holds connections open and answers nothing ' +
  '(gray failure, distinct from sever RST)', async () => {
  const echo = createServer(s => s.pipe(s));
  await new Promise(r => echo.listen(0, '127.0.0.1', r));
  const proxy = new TcpProxy(echo.address().port);
  await proxy.listen();
  proxy.blackhole();
  const outcome = await new Promise(resolve => {
    const c = connect(proxy.port, '127.0.0.1');
    let settled = false;
    const done = v => { if (!settled) { settled = true;
      c.destroy(); resolve(v); } };
    c.on('connect', () => c.write('ping'));
    c.on('data', () => done('answered'));
    c.on('error', () => done('reset'));
    c.on('close', () => done('closed'));
    // Still open and silent after 600 ms = blackholed, not severed.
    setTimeout(() => done(c.destroyed ? 'closed' : 'held-silent'), 600);
  });
  assert.equal(outcome, 'held-silent');
  proxy.heal();
  const healed = await new Promise(resolve => {
    const c = connect(proxy.port, '127.0.0.1');
    c.on('connect', () => c.write('ping'));
    c.on('data', d => { c.destroy(); resolve(String(d)); });
    c.on('error', () => resolve('error'));
    setTimeout(() => { c.destroy(); resolve('timeout'); }, 3000).unref?.();
  });
  assert.equal(healed, 'ping', 'healed proxy forwards again');
  proxy.close(); echo.close();
});

test('discoverPgBin honours PRAESIDIUM_PG_BIN and rejects bogus paths', () => {
  assert.equal(discoverPgBin({ PRAESIDIUM_PG_BIN: '/nonexistent', PATH: '' },
    '/nonexistent-home'), null);
});

test('summarize counts failures honestly', () => {
  assert.deepEqual(summarize([{ name: 'a', ok: true },
    { name: 'b', ok: false }]),
    { total: 2, passed: 1, failed: ['b'], ok: false });
  assert.equal(summarize([{ name: 'a', ok: true }]).ok, true);
});

const wantFull = process.env.PRAESIDIUM_MULTIHOST === '1' ||
  process.env.PRAESIDIUM_MULTIHOST_REQUIRE === '1';
const bin = discoverPgBin();
if (process.env.PRAESIDIUM_MULTIHOST_REQUIRE === '1' && !bin)
  throw new Error('PRAESIDIUM_MULTIHOST_REQUIRE=1 but no PostgreSQL ' +
    'binaries found; must not skip');

test('full chaos: partition, lag, crash, failover, split-brain fencing ' +
  '(two PG processes, one host — not physical multi-host)',
  { skip: !wantFull ? 'set PRAESIDIUM_MULTIHOST=1 to run (CI workflow ' +
      'multihost-chaos.yml does)' : (!bin && 'no PostgreSQL binaries'),
    timeout: 600000 }, async () => {
    const { code, out } = await new Promise(resolve => {
      const child = spawn(process.execPath,
        ['scripts/multihost-chaos.mjs'],
        { env: { ...process.env, PRAESIDIUM_MULTIHOST_REQUIRE: '1' } });
      let out = '';
      child.stdout.on('data', d => { out += d; });
      child.stderr.on('data', d => { out += d; });
      child.on('close', code => resolve({ code, out }));
    });
    console.log(out);
    assert.equal(code, 0, out.slice(-3000));
    assert.match(out, /MULTIHOST-CHAOS PASS/);
    assert.match(out, /duplicate reservations allowed after failover = 0/);
    assert.match(out, /lost acknowledged reservations after failover = 0/);
    assert.match(out, /S9 reserve into blackhole \(gray failure\) fail-closed/);
    assert.match(out, /S10 thundering herd: exactly one winner/);
    assert.match(out, /lost acknowledged reservations after crash recovery = 0/);
    assert.match(out, /duplicate reservations allowed after crash recovery = 0/);
  });

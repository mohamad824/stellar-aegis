// Network-namespace chaos harness tests
// (docs/PHYSICAL-MULTIHOST-CHAOS-20261225.md). Pure helpers always
// run. The full namespace/PostgreSQL chaos run is opt-in
// (PRAESIDIUM_NETNS=1, or PRAESIDIUM_NETNS_REQUIRE=1 to hard-fail
// instead of skip) because it needs unshare/ip, PostgreSQL binaries
// and uid-mapping privilege. Honest label: separate network
// namespaces on ONE VM/kernel is not physical multi-host; physical
// multi-host is NOT TESTED by this harness.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { FRAME, FrameParser, PartitionSet, encodeFrame, NODES }
  from '../scripts/netns-multihost-chaos.mjs';

test('relay frame codec round-trips split and coalesced frames', () => {
  const got = [];
  const parser = new FrameParser((type, id, payload) =>
    got.push([type, id, payload.toString()]));
  const a = encodeFrame(FRAME.OPEN, 7, '{"to":"primary"}');
  const b = encodeFrame(FRAME.DATA, 7, 'wal-bytes');
  parser.push(a.subarray(0, 5)); // split header
  parser.push(Buffer.concat([a.subarray(5), b])); // coalesced
  assert.deepEqual(got, [
    [FRAME.OPEN, 7, '{"to":"primary"}'],
    [FRAME.DATA, 7, 'wal-bytes'],
  ]);
});

test('PartitionSet blocks and heals BOTH directions', () => {
  const p = new PartitionSet();
  p.set('primary', 'standby', true);
  assert.equal(p.isBlocked('primary', 'standby'), true);
  assert.equal(p.isBlocked('standby', 'primary'), true);
  assert.equal(p.isBlocked('app', 'primary'), false);
  p.set('primary', 'standby', false);
  assert.equal(p.isBlocked('primary', 'standby'), false);
  assert.equal(p.isBlocked('standby', 'primary'), false);
});

test('node addresses are distinct TEST-NET-3 /30s', () => {
  const ips = Object.values(NODES).map(n => n.ip);
  assert.equal(new Set(ips).size, ips.length);
  for (const ip of ips) assert.match(ip, /^203\.0\.113\.\d+$/);
});

const wantFull = process.env.PRAESIDIUM_NETNS === '1' ||
  process.env.PRAESIDIUM_NETNS_REQUIRE === '1';

test('full netns chaos: partition, crash, failover, split-brain ' +
  'fencing (separate namespaces, one VM — not physical multi-host)',
  { skip: !wantFull
      ? 'set PRAESIDIUM_NETNS=1 to run (needs unshare/ip/PostgreSQL)'
      : false,
    timeout: 900000 }, async () => {
    const { code, out } = await new Promise(resolve => {
      const child = spawn(process.execPath,
        ['scripts/netns-multihost-chaos.mjs'],
        { env: { ...process.env, PRAESIDIUM_NETNS_REQUIRE: '1' } });
      let out = '';
      child.stdout.on('data', d => { out += d; });
      child.stderr.on('data', d => { out += d; });
      child.on('close', code => resolve({ code, out }));
    });
    console.log(out);
    assert.equal(code, 0, out.slice(-3000));
    assert.match(out, /NETNS-MULTIHOST-CHAOS PASS/);
    assert.match(out,
      /lost synchronous-acknowledged reservations after failover = 0/);
    assert.match(out, /duplicate reservations allowed after failover = 0/);
    assert.match(out, /physical multi-host NOT TESTED/);
  });

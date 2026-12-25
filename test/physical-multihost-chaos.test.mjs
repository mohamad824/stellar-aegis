// Two-runner chaos transport/verdict units. Regression context:
// real dispatch run 51718280289 — bore.pub:7835 timed out from
// the runner (11 restarts, tunnel never listening, standby
// 600s timeout), and both runner VMs reported the SAME
// image-baked hostname (runnervmdxvd2) and machine-id hash while
// boot_id and egress IP differed (172.182.209.51 vs
// 20.171.16.145). Transport is now cloudflared quick tunnels +
// Actions-cache rendezvous; distinct-VM = boot_id + egress.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseQuickTunnelHostname, isDistinctVm, rendezvousKey,
  RENDEZVOUS_CACHE_VERSION, publishRendezvous, fetchRendezvous,
  verdictFromEvidence, TRANSPORT_CLOUDFLARED, TRANSPORT_DIRECT,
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

test('rendezvous key is run/attempt/seq scoped', () => {
  assert.equal(rendezvousKey('51718280289', '1', 0),
    'praesidium-physical-chaos-rendezvous-51718280289-1-0');
  assert.notEqual(rendezvousKey('51718280289', '1', 0),
    rendezvousKey('51718280289', '1', 1));
  assert.match(RENDEZVOUS_CACHE_VERSION, /^[0-9a-f]{64}$/);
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
      oldTimeline: 1, newTimeline: 2, doneReceived: true,
      standbyOk: true } };
}

test('verdict passes with image-baked hostname/machine-id match', () => {
  const v = verdictFromEvidence(evidence(hostA), evidence(hostB));
  assert.equal(v.ok, true, JSON.stringify(v.failed));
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
  process.env.PRAESIDIUM_CHAOS_RENDEZVOUS_FILE =
    join(dir, 'rendezvous.json');
  process.env.PRAESIDIUM_CHAOS_RUN_ID = '51718280289';
  process.env.PRAESIDIUM_CHAOS_RUN_ATTEMPT = '2';
  try {
    assert.equal(await fetchRendezvous(0), null);
    await publishRendezvous(0, { seq: 0,
      pgHostname: 'pg-one.trycloudflare.com',
      controlHostname: 'ctl-one.trycloudflare.com' });
    await publishRendezvous(1, { seq: 1,
      pgHostname: 'pg-two.trycloudflare.com',
      controlHostname: 'ctl-one.trycloudflare.com' });
    assert.equal((await fetchRendezvous(0)).pgHostname,
      'pg-one.trycloudflare.com');
    assert.equal((await fetchRendezvous(1)).pgHostname,
      'pg-two.trycloudflare.com');
    assert.equal(await fetchRendezvous(2), null);
  } finally {
    delete process.env.PRAESIDIUM_CHAOS_RENDEZVOUS_FILE;
  }
});

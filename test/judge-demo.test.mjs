// Judge demo (7 scenarios) — must pass with NO network: scenario 6 in
// offline mode must report UNVERIFIED (never PASS), and an unreachable
// RPC/Horizon must degrade to UNVERIFIED, not FAIL or fabricated PASS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { runJudgeDemo, ANCHOR_REFERENCE } from '../demo/judge-demo.mjs';

test('judge demo offline: 6 PASS + anchor UNVERIFIED, nothing settled', async () => {
  const r = await runJudgeDemo({ checkAnchor: false });
  assert.equal(r.ok, true);
  assert.equal(r.signed, false);
  assert.equal(r.submitted, false);
  assert.equal(r.settled, false);
  assert.equal(r.networkContacted, false);
  assert.equal(r.scenarios.length, 7);
  assert.deepEqual(r.counts, { PASS: 6, FAIL: 0, UNVERIFIED: 1 });
  for (const s of r.scenarios) {
    assert.ok(Number.isFinite(s.ms) && s.ms >= 0, `scenario ${s.n} timed`);
    assert.ok(s.detail.length > 0, `scenario ${s.n} has detail`);
  }
  const byN = Object.fromEntries(r.scenarios.map(s => [s.n, s]));
  assert.match(byN[1].detail, /validate=GO/);
  assert.match(byN[1].detail, /bundle=VERIFIED/);
  assert.match(byN[2].detail, /DUPLICATE_SEEN/);
  assert.match(byN[3].detail, /WAIT_NO_RETRY/);
  assert.match(byN[3].detail, /reissue-eligible=0/);
  assert.match(byN[4].detail, /SIMULATION/);
  assert.match(byN[4].detail, /PROMOTE\(n1,epoch4\)/);
  assert.match(byN[4].detail, /alive-unfenced=HOLD/);
  assert.match(byN[5].detail, /bundle=INVALID/);
  assert.match(byN[5].detail, /proof-replay=REPLAY/);
  // Anchor offline: labelled unverified, reference still the real one.
  assert.equal(byN[6].status, 'UNVERIFIED');
  assert.match(byN[6].detail, /offline mode/);
  assert.match(byN[6].detail, /NOT verified/);
  assert.match(byN[6].detail, /chain\.head/);
  assert.equal(ANCHOR_REFERENCE.ledger, 6425129);
  assert.match(byN[7].detail, /winners=1 blocked=119/);
  assert.ok(r.totalMs < 180000, 'inside the 3-minute judge window');
});

test('judge demo anchor unreachable network -> UNVERIFIED, not PASS/FAIL', async () => {
  // 127.0.0.1:9 (discard) refuses immediately; no external network used.
  const r = await runJudgeDemo({
    checkAnchor: true,
    rpcUrl: 'http://127.0.0.1:9',
    horizonUrl: 'http://127.0.0.1:9',
    timeoutMs: 3000,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.counts, { PASS: 6, FAIL: 0, UNVERIFIED: 1 });
  const anchor = r.scenarios[5];
  assert.equal(anchor.status, 'UNVERIFIED');
  assert.match(anchor.detail, /offline\/unverified/);
  assert.match(anchor.detail, /do not cite as verified/);
});

test('judge demo CLI --offline exits 0 and prints PASS/UNVERIFIED + time', () => {
  const run = spawnSync(process.execPath,
    ['demo/judge-demo.mjs', '--offline'],
    { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /\[1\/7\] PASS/);
  assert.match(run.stdout, /\[6\/7\] UNVERIFIED/);
  assert.match(run.stdout, /\[7\/7\] PASS/);
  assert.match(run.stdout, /6 PASS, 1 UNVERIFIED, 0 FAIL/);
  assert.match(run.stdout, /Pilot 0, reviewer 0, traction 0/);
});

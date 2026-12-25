// Judge demo (9 scenarios) — must pass with NO network: scenario 9 in
// offline mode must report UNVERIFIED (never PASS), and an unreachable
// RPC/Horizon must degrade to UNVERIFIED, not FAIL or fabricated PASS.
// Scenarios: 1 GO, 2 WILL FAIL trustline, 3 duplicate blocked,
// 4 XDR modified, 5 UNKNOWN, 6 recovery ledger, 7 receipt,
// 8 tamper rejected, 9 testnet anchor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { runJudgeDemo, ANCHOR_REFERENCE } from '../demo/judge-demo.mjs';

test('judge demo offline: 8 PASS + anchor UNVERIFIED, nothing settled', async () => {
  const r = await runJudgeDemo({ checkAnchor: false });
  assert.equal(r.ok, true);
  assert.equal(r.signed, false);
  assert.equal(r.submitted, false);
  assert.equal(r.settled, false);
  assert.equal(r.networkContacted, false);
  assert.equal(r.scenarios.length, 9);
  assert.deepEqual(r.counts, { PASS: 8, FAIL: 0, UNVERIFIED: 1 });
  for (const s of r.scenarios) {
    assert.ok(Number.isFinite(s.ms) && s.ms >= 0, `scenario ${s.n} timed`);
    assert.ok(s.detail.length > 0, `scenario ${s.n} has detail`);
  }
  const byN = Object.fromEntries(r.scenarios.map(s => [s.n, s]));
  assert.match(byN[1].name, /^GO/);
  assert.match(byN[1].detail, /validate=GO/);
  assert.match(byN[2].name, /WILL FAIL/);
  assert.match(byN[2].detail, /WILL_FAIL\(DESTINATION_NO_TRUSTLINE\)/);
  assert.match(byN[3].detail, /DUPLICATE_SEEN/);
  assert.match(byN[3].detail, /winners=1 blocked=119/);
  assert.match(byN[4].name, /XDR modified/);
  assert.match(byN[4].detail, /DO_NOT_SIGN/);
  assert.match(byN[4].detail, /control-xdr=READY_FOR_HUMAN_SIGNING/);
  assert.match(byN[5].detail, /WAIT_NO_RETRY/);
  assert.match(byN[5].detail, /reissue-eligible=0/);
  assert.match(byN[6].detail, /reissue=REFUSED/);
  assert.match(byN[6].detail, /forged-ledger-evidence=REJECTED/);
  assert.match(byN[6].detail, /SETTLEMENT_VERIFIED/);
  assert.match(byN[7].detail, /bundle=VERIFIED/);
  assert.match(byN[7].detail, /not_proven/);
  assert.match(byN[8].detail, /bundle=INVALID/);
  assert.match(byN[8].detail, /proof-replay=REPLAY/);
  // Anchor offline: labelled unverified, reference still the real one.
  assert.equal(byN[9].status, 'UNVERIFIED');
  assert.match(byN[9].detail, /offline mode/);
  assert.match(byN[9].detail, /NOT verified/);
  assert.match(byN[9].detail, /chain\.head/);
  assert.equal(ANCHOR_REFERENCE.contractId,
    'CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB');
  assert.equal(ANCHOR_REFERENCE.anchorTx,
    '721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44');
  assert.equal(ANCHOR_REFERENCE.ledger, 6427279);
  assert.ok(r.totalMs < 180000, 'inside the 3-minute judge window');
});

test('judge demo is re-runnable in one process (XDR gate burn registry)', async () => {
  const a = await runJudgeDemo({ checkAnchor: false });
  const b = await runJudgeDemo({ checkAnchor: false });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.deepEqual(b.counts, { PASS: 8, FAIL: 0, UNVERIFIED: 1 });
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
  assert.deepEqual(r.counts, { PASS: 8, FAIL: 0, UNVERIFIED: 1 });
  const anchor = r.scenarios[8];
  assert.equal(anchor.status, 'UNVERIFIED');
  assert.match(anchor.detail, /offline\/unverified/);
  assert.match(anchor.detail, /do not cite as verified/);
});

test('judge demo CLI --offline exits 0 and prints PASS/UNVERIFIED + time', () => {
  const run = spawnSync(process.execPath,
    ['demo/judge-demo.mjs', '--offline'],
    { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /9 scenarios/);
  assert.match(run.stdout, /\[1\/9\] PASS/);
  assert.match(run.stdout, /\[2\/9\] PASS.*WILL FAIL/);
  assert.match(run.stdout, /\[4\/9\] PASS.*XDR modified/);
  assert.match(run.stdout, /\[9\/9\] UNVERIFIED/);
  assert.match(run.stdout, /8 PASS, 1 UNVERIFIED, 0 FAIL/);
  assert.match(run.stdout, /Pilot 0, reviewer 0, traction 0/);
});

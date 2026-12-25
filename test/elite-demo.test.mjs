import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { runEliteDemo, ELITE_FIXTURE } from '../demo/elite-demo.mjs';
import { verifyCertificate } from '../src/top5.mjs';

test('elite demo: firewall BLOCK -> autopilot repair + approval -> ALLOW -> certificate -> verifier -> tamper rejected', async () => {
  const r = await runEliteDemo();
  // Honest labels: simulation, nothing signed/submitted/settled.
  assert.equal(r.simulated, true);
  assert.equal(r.signed, false);
  assert.equal(r.submitted, false);
  assert.equal(r.settled, false);
  assert.equal(r.networkContacted, false);
  const byName = Object.fromEntries(r.steps.map(s => [s.name, s]));
  assert.equal(byName.firewall_block.decision, 'DENY');
  assert.equal(byName.firewall_block.block, true);
  assert.ok(byName.firewall_block.findings.includes('DESTINATION_SUBSTITUTION'));
  assert.equal(byName.autopilot_repair_plan.state, 'UNKNOWN');
  assert.equal(byName.autopilot_repair_plan.action, 'WAIT_NO_RETRY');
  assert.equal(byName.approval_and_revalidation.withoutApproval, 'REAPPROVAL_REQUIRED');
  assert.equal(byName.approval_and_revalidation.firewall, 'ALLOW');
  assert.equal(byName.approval_and_revalidation.gate, 'ALLOW');
  assert.equal(byName.reserve.duplicateBlocked, true);
  assert.equal(byName.independent_verifier.bundleStatus, 'VERIFIED');
  assert.equal(byName.independent_verifier.certStatus, 'VERIFIED');
  assert.equal(byName.tamper_rejected.certTamper, 'INVALID');
  assert.equal(byName.tamper_rejected.bundleTamper, 'INVALID');
  // Certificate binds the decision, hashes destination, claims no settlement.
  assert.equal(r.certificate.status, 'READY_FOR_HUMAN_SIGNING_NOT_SETTLED');
  assert.equal(r.certificate.evidenceHash, r.bundleHead);
  assert.ok(!JSON.stringify(r.certificate).includes(ELITE_FIXTURE.destination));
  assert.equal(verifyCertificate(r.certificate,
    { trustedIssuers: r.certificateTrustedIssuers }).result, 'VERIFIED');
  assert.equal(verifyCertificate({ ...r.certificate, amount: '999' },
    { trustedIssuers: r.certificateTrustedIssuers }).result, 'INVALID');
  assert.equal(verifyCertificate(r.certificate).result, 'INVALID');
});

test('elite demo CLI exits 0 and labels simulation vs testnet honestly', () => {
  const run = spawnSync(process.execPath, ['demo/elite-demo.mjs'],
    { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /SIMULATION/);
  assert.match(run.stdout, /BLOCK \(DENY/);
  assert.match(run.stdout, /REAPPROVAL_REQUIRED/);
  assert.match(run.stdout, /firewall ALLOW/);
  assert.match(run.stdout, /tamper INVALID/);
  assert.match(run.stdout, /Settled=false/);
});

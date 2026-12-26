#!/usr/bin/env node
// One guided command: npm run setup:guided
// Probes prerequisites for the x402/SDP testnet paths and prints
// the exact next command for each. --x402 then runs the real x402
// testnet settle; --sdp runs the SDP smoke only when SDP_BASE_URL
// names the operator's own tenant (otherwise NOT RUN, exit 2).
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessGuidedSetup } from '../src/guided-setup.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
async function probe(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
    return r.ok || r.status < 500;
  } catch { return false; }
}
const [horizonReachable, facilitatorReachable] = await Promise.all([
  probe('https://horizon-testnet.stellar.org/'),
  probe('https://channels.openzeppelin.com/x402/testnet'),
]);
const report = assessGuidedSetup({
  nodeMajor: Number(process.versions.node.split('.')[0]),
  depsInstalled: existsSync(join(root, 'node_modules', '@stellar', 'stellar-sdk')),
  horizonReachable, facilitatorReachable,
  sdpBaseUrl: process.env.SDP_BASE_URL || null,
});
for (const s of report.steps)
  console.log(`${s.ok ? 'READY' : 'MISSING'}  ${s.id}: ${s.detail}`);
console.log(report.honesty);
console.log('Next:');
for (const c of report.nextCommands) console.log('  ' + c);
if (process.argv.includes('--x402')) {
  if (!report.x402Ready) { console.log('NOT RUN: prerequisites missing above.'); process.exit(2); }
  process.exit(spawnSync('node', ['scripts/x402-live-testnet.mjs'],
    { cwd: root, stdio: 'inherit' }).status ?? 1);
}
if (process.argv.includes('--sdp')) {
  if (!report.sdpReady) {
    console.log('NOT RUN: SDP_BASE_URL not set. No SDP deployment was contacted.');
    process.exit(2);
  }
  process.exit(spawnSync('node', ['scripts/sdp-live-smoke.mjs'],
    { cwd: root, stdio: 'inherit', env: process.env }).status ?? 1);
}
process.exit(report.ready ? 0 : 2);

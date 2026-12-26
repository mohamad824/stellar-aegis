#!/usr/bin/env node
// Independent security verification CLI — recomputes everything from
// the bundle bytes with no production-engine imports (see
// src/independent-verifier.mjs). No network, no trust in the exporter.
//
// Usage:
//   node bin/praesidium-independent-verify.mjs <bundle.json>
//     [--expected-head <hash>] [--expected-count <n>]
//     [--prior-head <hash>] [--prior-count <n>]
//     [--network testnet|public] [--now-ms <ms>] [--max-age-ms <ms>]
//     [--require-recovery-complete]
//   node bin/praesidium-independent-verify.mjs --write-examples <dir>
//
// Output: machine-readable JSON on stdout.
// Exit: 0 VALID · 1 INVALID or INCOMPLETE · 2 usage / unreadable input.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { verifyIndependentBundle, buildExampleBundles }
  from '../src/independent-verifier.mjs';

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const num = name => { const v = flag(name); return v == null ? null : Number(v); };

const examplesDir = flag('--write-examples');
if (examplesDir) {
  mkdirSync(examplesDir, { recursive: true });
  const written = [];
  for (const [name, bundle] of Object.entries(buildExampleBundles())) {
    const file = join(examplesDir, `${name}.json`);
    writeFileSync(file, JSON.stringify(bundle, null, 2) + '\n');
    written.push(file);
  }
  console.log(JSON.stringify({ written }, null, 2));
  process.exit(0);
}

const file = args.find(a => !a.startsWith('--'));
if (!file) {
  console.error('usage: praesidium-independent-verify <bundle.json> '
    + '[--expected-head h] [--expected-count n] [--prior-head h] '
    + '[--prior-count n] [--network testnet|public] [--now-ms ms] '
    + '[--max-age-ms ms] [--require-recovery-complete]\n'
    + '       praesidium-independent-verify --write-examples <dir>');
  process.exit(2);
}
let text;
try { text = readFileSync(file, 'utf8'); }
catch (e) {
  console.log(JSON.stringify({ status: 'INCOMPLETE', ok: false,
    findings: [{ category: 'format', code: 'UNREADABLE_INPUT',
      detail: String(e.message), path: file, kind: 'incomplete' }] }, null, 2));
  process.exit(2);
}
const result = verifyIndependentBundle(text, {
  expectedHead: flag('--expected-head'),
  expectedCount: num('--expected-count'),
  priorHead: flag('--prior-head'),
  priorCount: num('--prior-count'),
  expectedNetwork: flag('--network'),
  nowMs: num('--now-ms') ?? Date.now(),
  maxAgeMs: num('--max-age-ms'),
  requireRecoveryComplete: args.includes('--require-recovery-complete'),
});
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);

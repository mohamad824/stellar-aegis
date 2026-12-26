#!/usr/bin/env node
// Standalone verifier — no trust in the app, no network.
// Usage: node bin/praesidium-verify.mjs <file.json|file.jsonl>
//   [--expected-head <hash>] [--expected-count <n>]
//   [--network testnet|public] [--max-age-ms <ms>] [--now-ms <ms>]
// Exit: 0 VERIFIED · 1 INVALID · 3 INCOMPLETE/EXPIRED/UNVERIFIED · 2 usage
// VERIFIED = internal integrity/binding/freshness only, NOT proof of
// payment; check each ledger hash on Horizon/explorer independently.
import { readFileSync } from 'node:fs';
import { verifyEvidence } from '../src/verifier.mjs';
const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--'));
if (!file) { console.error('usage: praesidium-verify <file> [--expected-head h] [--expected-count n] [--network testnet|public]'); process.exit(2); }
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const num = name => { const v = flag(name); return v == null ? null : Number(v); };
let text;
try { text = readFileSync(file, 'utf8'); }
catch (e) { console.log(JSON.stringify({ status: 'UNVERIFIED', ok: false, errors: [String(e.message)] }, null, 2)); process.exit(3); }
const result = verifyEvidence(text, {
  expectedHead: flag('--expected-head'),
  expectedCount: num('--expected-count'),
  expectedNetwork: flag('--network'),
  network: flag('--network'),
  maxAgeMs: num('--max-age-ms'),
  nowMs: num('--now-ms') ?? Date.now(),
});
console.log(JSON.stringify(result, null, 2));
process.exit(result.status === 'VERIFIED' ? 0 : result.status === 'INVALID' ? 1 : 3);

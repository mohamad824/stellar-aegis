#!/usr/bin/env node
// Standalone verifier — no trust in the app. Verifies a hash-chain export
// and/or a sealed receipt JSON file. Exit 0 = valid, 1 = invalid.
// Usage: node bin/aegis-verify.mjs <file.json> [--expected-head <hash>]
import { readFileSync } from 'node:fs';
import { importAndVerifyChain } from '../src/chain.mjs';
import { verifyReceipt } from '../src/evidence-receipt.mjs';
const file = process.argv[2];
if (!file) { console.error('usage: aegis-verify <file.json> [--expected-head <hash>]'); process.exit(2); }
const headIdx = process.argv.indexOf('--expected-head');
const expectedHead = headIdx >= 0 ? process.argv[headIdx + 1] : null;
const text = readFileSync(file, 'utf8');
let doc; try { doc = JSON.parse(text); } catch { console.log(JSON.stringify({ ok: false, errors: ['invalid JSON'] })); process.exit(1); }
let result;
if (doc.chain || Array.isArray(doc)) result = importAndVerifyChain(text, { expectedHead });
else if (doc.receipt) result = verifyReceipt(doc.receipt, doc.expectedDigest || null);
else result = verifyReceipt(doc);
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);

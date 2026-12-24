// Self-serve pilot kit: one command, real Aegis engine, no network,
// no keys, nothing signed or submitted. Pilot count is still 0 — this
// kit exists so the first operator can run it without the author.
// Usage: npm run pilot -- --destination G... --amount 25 --asset XLM
import { writeFileSync } from 'node:fs';
import { DuplicateGuard, MemoryGuardStore, reservePlan, verifyBeforeSigning, runSimulator } from '../src/index.mjs';
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };
const payout = { sender: arg('sender', 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'),
  destination: arg('destination', 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBR52'),
  asset: arg('asset', 'XLM'), amount: arg('amount', '25'), memo: arg('memo', 'pilot-1'),
  idempotencyKey: arg('key', 'pilot-' + Date.now()) };
const guard = new DuplicateGuard(new MemoryGuardStore());
const plan = { sender: payout.sender, steps: [{ step: 1, signer: payout.sender, payments: [payout] }] };
const first = reservePlan(plan, guard, 'pilot-operator');
const second = reservePlan(plan, guard, 'pilot-operator'); // duplicate attempt
const sim = runSimulator();
const lines = ['# Pilot run result (template — fill and publish)',
  '', `- Date: ${new Date().toISOString()}`, '- Operator: <your name/org>', '- Pilot count before this run: 0 (stated by project, 25 Dec 2026)',
  `- Payout: ${payout.amount} ${payout.asset} -> ${payout.destination} memo=${payout.memo} key=${payout.idempotencyKey}`,
  `- First reservation: ${JSON.stringify(first).slice(0, 300)}`,
  `- Duplicate attempt (must be refused): ${JSON.stringify(second).slice(0, 300)}`,
  `- Failure simulator scenarios: ${Array.isArray(sim) ? sim.length : Object.keys(sim || {}).length}`,
  '- Real payout executed through Aegis? <yes/no — if no, this is a dry run, not a pilot>',
  '- Ledger tx hash (if real): <hash + explorer link>', '- Problems found: <list, or none>',
  '', 'Nothing was signed or submitted by this script. Aegis is non-custodial.'];
writeFileSync('pilot-result.md', lines.join('\n') + '\n');
console.log(lines.join('\n'));
console.log('\nWrote pilot-result.md');

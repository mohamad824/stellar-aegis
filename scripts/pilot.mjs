// Self-serve pilot kit: one command, real Praesidium engine, no network,
// no keys, nothing signed or submitted. Pilot count is still 0 — this
// kit exists so the first operator can run it without the author.
// Usage: npm run pilot -- --destination G... --amount 25 --asset XLM --key stable-key
import { writeFileSync, existsSync } from 'node:fs';
import { DuplicateGuard, MemoryGuardStore, reservePlan, runSimulator,
  validateDestination } from '../src/index.mjs';
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };
const payout = { sender: arg('sender', 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'),
  destination: arg('destination', 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBR52'),
  asset: arg('asset', 'XLM'), amount: arg('amount', '25'), memo: arg('memo', 'pilot-1'),
  idempotencyKey: arg('key', 'pilot-1') };
const errors = [];
if (!validateDestination(payout.sender).ok) errors.push('sender is not a valid Stellar account id');
if (!validateDestination(payout.destination).ok) errors.push('destination is not a valid Stellar account id');
if (!/^\d+(\.\d{1,7})?$/.test(payout.amount) || Number(payout.amount) <= 0) errors.push('amount must be a positive <=7dp decimal');
if (payout.asset !== 'XLM' && !arg('issuer')) errors.push('non-native asset requires --issuer');
if (Buffer.byteLength(payout.memo, 'utf8') > 28) errors.push('memo exceeds 28 bytes');
if (errors.length) { console.error('Pilot input invalid:\n- ' + errors.join('\n- ')); process.exit(2); }
if (existsSync('pilot-result.md') && !process.argv.includes('--force')) {
  console.error('pilot-result.md exists; refusing to overwrite (pass --force).'); process.exit(2);
}
const guard = new DuplicateGuard(new MemoryGuardStore());
const plan = { sender: payout.sender, steps: [{ step: 1, signer: payout.sender, payments: [payout] }] };
const first = reservePlan(plan, guard, 'pilot-operator');
const second = reservePlan(plan, guard, 'pilot-operator');
const sim = runSimulator();
const verdict = first.reserved && !second.reserved ? 'PASS' : 'FAIL';
const lines = ['# Pilot run result (template — fill and publish)',
  '', `- Verdict (dry-run controls): **${verdict}** — first reservation ${first.reserved ? 'accepted' : 'REFUSED'}, duplicate ${second.reserved ? 'ACCEPTED (bad)' : 'refused'}`,
  `- Date: ${new Date().toISOString()}`, '- Operator: <your name/org>',
  '- Pilot count before this run: 0 (stated by project, 25 Dec 2026)',
  `- Payout: ${payout.amount} ${payout.asset} -> ${payout.destination} memo=${payout.memo} key=${payout.idempotencyKey}`,
  `- Failure simulator scenarios: ${Array.isArray(sim) ? sim.length : Object.keys(sim || {}).length}`,
  '- Real payout executed through Praesidium? <yes/no — if no, this is a dry run, not a pilot>',
  '- Ledger tx hash (if real): <hash + explorer link>', '- Problems found: <list, or none>',
  '', 'Nothing was signed or submitted by this script. Praesidium is non-custodial.'];
writeFileSync('pilot-result.md', lines.join('\n') + '\n');
console.log(lines.join('\n'));
console.log('\nWrote pilot-result.md');
process.exit(verdict === 'PASS' ? 0 : 1);

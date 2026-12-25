// Independent verification of pilot-validation evidence.
// 1) SHA-256 of docs/pilot-validation-evidence.json matches the recorded sum.
// 2) Every recorded tx hash is refetched from public Horizon testnet and
//    successful/ledger compared (authoritative network evidence).
// 3) Scenario verdicts are re-derived from the recorded statuses.
// Usage: node scripts/verify-pilot-evidence.mjs [--offline]
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const offline = process.argv.includes('--offline');
const raw = readFileSync(join(ROOT, 'docs/pilot-validation-evidence.json'));
const recorded = readFileSync(join(ROOT, 'docs/pilot-validation-evidence.sha256'), 'utf8')
  .trim().split(/\s+/)[0];
const actual = createHash('sha256').update(raw).digest('hex');
let fail = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} — ${detail}`);
  if (!ok) fail++;
};
check('evidence SHA-256', actual === recorded, actual);
const ev = JSON.parse(raw.toString('utf8'));
check('label operator-led, pilot 0', /OPERATOR-LED/.test(ev.label), ev.label);
check('testnet only', ev.network === 'Stellar Testnet' && ev.mainnetTouched === false,
  ev.network);
const pass = ev.scenarios.filter(s => s.status === 'PASS').length;
check('15 scenarios recorded', ev.scenarios.length === 15, `${pass}/15 PASS`);
check('verdict consistent', ev.verdict === (pass === 15 ? 'PASS' : pass >= 12 ? 'PARTIAL' : 'FAIL'),
  ev.verdict);
if (!offline) {
  for (const tx of ev.transactions) {
    if (!tx.hash) continue;
    const r = await fetch(`https://horizon-testnet.stellar.org/transactions/${tx.hash}`);
    const body = await r.json().catch(() => null);
    const ok = r.ok && (tx.successful == null || body.successful === tx.successful)
      && (tx.ledger == null || body.ledger === tx.ledger);
    check(`horizon ${tx.label}`, ok,
      `${tx.hash.slice(0, 12)}… successful=${body?.successful} ledger=${body?.ledger}`);
  }
} else console.log('SKIP horizon refetch (--offline)');
console.log(fail ? `RESULT FAIL (${fail})` : 'RESULT PASS');
process.exitCode = fail ? 1 : 0;

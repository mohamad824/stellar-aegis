// One-command independent-validation reproduction.
// Operator-run by whoever executes it; a pass here is NOT independent
// validation until someone other than the author publishes the result.
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const run = (label, cmd) => {
  try { const out = execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    console.log(`PASS ${label}`); return { label, cmd, ok: true, tail: out.trim().split('\n').slice(-6) }; }
  catch (e) { console.log(`FAIL ${label}`); return { label, cmd, ok: false,
    tail: String(e.stdout || e.message).trim().split('\n').slice(-10) }; }
};
const commit = (() => { try { return execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim(); } catch { return 'unknown'; } })();
// Real-count assertion (hardening 9/10): the expected counts in the
// labels below are ASSERTED against the actual suite output, not
// merely printed. A drifted count fails validation even when every
// test passes, so docs/anchor claims cannot cite unmeasured numbers.
const EXPECTED_JS = { pass: 613, fail: 0, skipped: 31 };
const runCounted = (label, cmd, parse, expected) => {
  let out = '';
  try { out = execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024 }); }
  catch (e) {
    console.log(`FAIL ${label}`);
    return { label, cmd, ok: false,
      tail: String(e.stdout || e.message).trim().split('\n').slice(-10) };
  }
  console.log(`PASS ${label}`);
  const r = { label, cmd, ok: true, tail: out.trim().split('\n').slice(-6) };
  const actual = parse(out);
  const ok = actual && Object.entries(expected)
    .every(([k, v]) => actual[k] === v);
  if (!ok) console.log(`FAIL ${label}: actual ${JSON.stringify(actual)} != expected ${JSON.stringify(expected)}`);
  return { ...r, ok, actual, expected };
};
const parseNodeTest = (out) => {
  const g = (k) => { const m = out.match(new RegExp(`(?:ℹ|#) ${k} (\\d+)`)); return m ? Number(m[1]) : null; };
  const pass = g('pass'), fail = g('fail'), skipped = g('skipped');
  return pass == null ? null : { pass, fail, skipped };
};
const parseCargo = (out) => {
  let pass = 0, fail = 0, seen = false;
  for (const m of out.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed/g)) {
    seen = true; pass += Number(m[1]); fail += Number(m[2]);
  }
  return seen ? { pass, fail } : null;
};
const results = [
  run('Judge path (expect 4/4 PASS: success, duplicate rejected, UNKNOWN investigated, recovery repaired)', 'npm run judge:path'),
  // Without AEGIS_PG_URL the PostgreSQL suites skip honestly; with
  // it set the counts differ, so only assert in the no-PG case and
  // say so.
  ...(process.env.AEGIS_PG_URL
    ? [run('JS suite (AEGIS_PG_URL set: PostgreSQL suites executed, count assertion skipped)', 'npm test')]
    : [runCounted('JS suite (expect 613 pass / 0 fail / 31 skipped without AEGIS_PG_URL; PostgreSQL suites run in CI)',
        'npm test', parseNodeTest, EXPECTED_JS)]),
  runCounted('Rust kernel (expect 62 pass / 0 fail)', 'cargo test --manifest-path rust/Cargo.toml',
    parseCargo, { pass: 62, fail: 0 }),
  // The verifier is UNANCHORED (exit 3) without an externally pinned
  // head — by design, a head taken from the document itself proves
  // nothing against a fully rewritten chain. Pin the sample bundle's
  // head/count here, outside the document, as the external anchor.
  run('Evidence verifier on sample bundle (externally pinned head/count; unanchored run is UNANCHORED by design)',
    'node bin/praesidium-verify.mjs docs/TESTNET-EVIDENCE-10.json'
    + ' --expected-head 39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467'
    + ' --expected-count 10'),
  run('Demo (simulated, nothing signed/submitted)', 'node bin/praesidium.mjs demo'),
];
const report = { kind: 'stellar-aegis/validation-run', commit, at: new Date().toISOString(),
  reviewer: process.env.AEGIS_REVIEWER || 'UNSET — set AEGIS_REVIEWER to your name/handle before publishing',
  independent: false, note: 'Independent only if run and published by someone other than the author. Publish pass or fail with this file.',
  results };
writeFileSync('validation-report.json', JSON.stringify(report, null, 2) + '\n');
console.log(`\nCommit ${commit}\nWrote validation-report.json — publish it (pass or fail) using docs/REVIEWER-RESULT-TEMPLATE.md`);
process.exit(results.every(r => r.ok) ? 0 : 1);

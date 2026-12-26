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
const results = [
  run('Judge path (expect 4/4 PASS: success, duplicate rejected, UNKNOWN investigated, recovery repaired)', 'npm run judge:path'),
  run('JS suite (expect 529 pass / 0 fail / 20 skipped without AEGIS_PG_URL; PostgreSQL suites run in CI)', 'npm test'),
  run('Rust kernel (expect 62 pass / 0 fail)', 'cargo test --manifest-path rust/Cargo.toml'),
  run('Evidence verifier on sample bundle', 'node bin/aegis-verify.mjs docs/TESTNET-EVIDENCE-10.json'),
  run('Demo (simulated, nothing signed/submitted)', 'node bin/aegis.mjs demo'),
];
const report = { kind: 'stellar-aegis/validation-run', commit, at: new Date().toISOString(),
  reviewer: process.env.AEGIS_REVIEWER || 'UNSET — set AEGIS_REVIEWER to your name/handle before publishing',
  independent: false, note: 'Independent only if run and published by someone other than the author. Publish pass or fail with this file.',
  results };
writeFileSync('validation-report.json', JSON.stringify(report, null, 2) + '\n');
console.log(`\nCommit ${commit}\nWrote validation-report.json — publish it (pass or fail) using docs/REVIEWER-RESULT-TEMPLATE.md`);
process.exit(results.every(r => r.ok) ? 0 : 1);

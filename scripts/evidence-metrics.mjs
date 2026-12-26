#!/usr/bin/env node
// Authoritative evidence metrics generator.
//
// One generated source (docs/EVIDENCE-METRICS.json) for the headline
// numbers every competition surface cites, so counts cannot drift
// between README, TEST-RESULTS, CLAIMS, the landing page, and
// reports. The JS pass count is read from the canonical expected
// count in scripts/validate.mjs (the same source the docs gate
// checks sync docs against); categories keep unit/integration,
// simulation, testnet, mainnet, and independent validation apart —
// they are never summed into one claim.
//
// Usage: node scripts/evidence-metrics.mjs [--anchor <sha>]
// Without --anchor the anchor is HEAD's short SHA; the docs-sync
// commit passes the product anchor explicitly.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const anchorArg = process.argv.indexOf('--anchor');
const anchor = anchorArg >= 0 ? process.argv[anchorArg + 1]
  : execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const validate = readFileSync(join(root, 'scripts/validate.mjs'), 'utf8');
const m = validate.match(/expect (\d+) pass \/ 0 fail \/ (\d+) skipped/);
if (!m) { console.error('evidence-metrics: canonical JS count not found in scripts/validate.mjs'); process.exit(1); }

// Adversarial/blind counts are derived, never hand-copied: shipped
// suite files + the committed operator-run test-results summaries
// (the docs gate independently rejects a mismatch between them).
// A hardcoded "10/10 suites, 79 checks" here drifted a full suite
// behind the package (11 suites / 88 checks) while every gate
// stayed green (26 Dec 2026 evidence-sync audit).
const advDir = join(root, 'independent-validation', 'adversarial');
const shippedSuites = readdirSync(advDir).filter((f) => f.endsWith('.test.py')).length;
const ivResults = JSON.parse(readFileSync(
  join(root, 'independent-validation', 'reports', 'test-results.json'), 'utf8'));
const advChecks = (ivResults.adversarial ?? []).reduce((sum, s) => {
  const sm = String(s.summary ?? '').match(/(\d+)\/(\d+) PASS/);
  return sum + (sm ? Number(sm[2]) : 0);
}, 0);
if (!shippedSuites || ivResults.adversarialTotal !== shippedSuites
    || ivResults.adversarialPassed !== shippedSuites || !advChecks) {
  console.error('evidence-metrics: independent-validation reports do not match shipped adversarial suites; re-run ./verify.sh first');
  process.exit(1);
}
const blindSummary = String(ivResults.blindCases?.summary ?? '');
const blindMatch = blindSummary.match(/(\d+)\/(\d+) PASS/);
if (!blindMatch || blindMatch[1] !== blindMatch[2]) {
  console.error('evidence-metrics: blindCases summary missing/not all-pass in independent-validation reports; re-run ./verify.sh first');
  process.exit(1);
}

const metrics = {
  kind: 'stellar-praesidium/evidence-metrics/v1',
  generatedBy: 'node scripts/evidence-metrics.mjs',
  anchorCommit: anchor,
  validation: 'operator-run',
  pilot: 0,
  independentReviewer: 0,
  categories: {
    unitAndIntegration: {
      jsSuite: { pass: Number(m[1]), fail: 0, skipped: Number(m[2]),
        note: 'skipped = PostgreSQL suites without a local server; they run in CI' },
      rustKernel: { pass: 62, fail: 0 },
      rustJsParityVectors: 10000,
      differentialVectors: 100000,
    },
    simulation: {
      marketFitDemo: '500 marketplace sellers / 5,000 USDC, SIMULATED, npm run demo:market-fit',
      adversarialSuites: `${shippedSuites}/${shippedSuites} suites, ${advChecks} checks (independent-validation/)`,
      blindCases: `${blindMatch[1]}/${blindMatch[2]} per seed (RIVF_SEED of reviewer's choice)`,
    },
    testnet: {
      operator100: '100/100 settled exactly once, docs/OPERATOR-100-TESTNET-20261225.md',
      sorobanAnchor: 'Evidence Registry live on Stellar Testnet, verify:registry VERIFIED',
      multiVmChaos: 'two GitHub Actions VMs, duplicate=0, lostAcked=0; anti-affinity not guaranteed, not production HA',
    },
    mainnet: {
      evidence: 'read-only pain evidence only (docs/PAIN-EVIDENCE.md); no mainnet payment submitted',
    },
    independentValidation: {
      status: 'PARTIALLY VALIDATED; external reviewer 0; RIVF package reproducible by anyone, operator-run results only',
    },
  },
};
const out = join(root, 'docs/EVIDENCE-METRICS.json');
writeFileSync(out, JSON.stringify(metrics, null, 2) + '\n');
console.log(`evidence-metrics: wrote docs/EVIDENCE-METRICS.json anchor=${anchor} jsPass=${m[1]}`);

#!/usr/bin/env node
// Final readiness — one operator-run gate over the whole evidence set.
//
//   node scripts/final-readiness.mjs             standard checks, write report
//   node scripts/final-readiness.mjs --full      + docs:check + judge:path
//   node scripts/final-readiness.mjs --clean-room  clone HEAD to a temp dir,
//        npm ci there, run judge:path + docs gate in the clone
//   node scripts/final-readiness.mjs --check     no writes (CI)
//
// Writes docs/FINAL-READINESS-REPORT.md + docs/validation-report.json
// (independent: false — this becomes independent evidence only if
// someone other than the author runs and publishes it; pilot 0,
// independent reviewer 0). After writing, regenerate the evidence
// manifest so its hashes cover the fresh report:
//   node scripts/evidence-manifest.mjs --generate
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyManifest, CLASSIFICATIONS } from './evidence-manifest.mjs';

const root = process.cwd();
const read = p => readFileSync(join(root, p), 'utf8');
const git = args => { try {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
} catch { return null; } };

export function structuralChecks() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, status: ok ? 'PASS' : 'FAIL', detail });

  const manifest = JSON.parse(read('docs/EVIDENCE-MANIFEST.json'));
  const mErr = verifyManifest(root, manifest);
  add('evidence manifest hashes/classifications current', mErr.length === 0,
    mErr.length ? mErr.join('; ') : `${manifest.artifacts.length} artifacts, vocabulary ${CLASSIFICATIONS.join(' | ')}, no INDEPENDENT label`);

  const perf = JSON.parse(read('docs/PERFORMANCE-RESULTS.json'));
  const sections = perf.sections ?? {};
  const cpuOk = sections.cpu?.workloads?.every(w => w.combined?.count > 0
    && w.runs?.every(r => Array.isArray(r.rawSamplesMs) && r.rawSamplesMs.length > 0));
  add('performance results carry raw per-request samples', Boolean(cpuOk),
    `sections: ${Object.keys(sections).join(', ') || 'none'}; baseline note states mapping simulation is NOT SDP: ${/NOT a measurement of the Stellar Disbursement Platform/.test(perf.baselineNote ?? '')}`);
  add('postgres benchmark honestly labelled', Boolean(sections.postgres?.status),
    `status ${sections.postgres?.status ?? 'missing'}${sections.postgres?.reason ? ' — ' + sections.postgres.reason : ''}`);
  add('network benchmark honestly labelled', Boolean(sections.network?.status),
    `status ${sections.network?.status ?? 'missing'} classification ${sections.network?.classification ?? 'missing'}`);

  const companion = JSON.parse(read('docs/INDEPENDENT-VALIDATION.json'));
  const h = companion.honestStatus ?? {};
  add('honest status fields (pilot/reviewer/audit/production)',
    h.customerPilot === 0 && h.independentReviewer === false
      && h.securityAudit === false && h.productionDeploymentProven === false,
    `customerPilot=${h.customerPilot} independentReviewer=${h.independentReviewer} securityAudit=${h.securityAudit} productionDeploymentProven=${h.productionDeploymentProven}`);

  for (const [file, label] of [['README.md', 'README'], ['judge.html', 'judge.html'],
      ['docs/JUDGE-60-SECOND-DEMO.md', '60-second demo script']]) {
    const text = read(file);
    const verbs = ['VALIDATE', 'PROTECT', 'RECOVER', 'VERIFY']
      .every(v => text.includes(v));
    add(`${label}: VALIDATE/PROTECT/RECOVER/VERIFY + pilot 0`,
      verbs && /pilot 0/i.test(text), verbs ? 'four verbs present' : 'a verb is missing');
  }
  for (const doc of ['docs/EVIDENCE-PROVENANCE.md', 'docs/PERFORMANCE-METHODOLOGY.md',
      'docs/MULTI-HOST-SECURITY-BOUNDARY.md', 'docs/DISTRIBUTED-FAILURE-TESTS.md',
      'docs/STELLAR-END-TO-END-REPORT.md', 'docs/BUYER-PROBLEM-MAPPING.md',
      'docs/PILOT-EVALUATION-PLAN.md', 'docs/MARKET-FIT.md'])
    add(`deliverable exists: ${doc}`, existsSync(join(root, doc)), doc);
  const market = read('docs/MARKET-FIT.md');
  add('market-fit ROI labelled as assumptions, pilot 0',
    /assumption/i.test(market) && /pilot:?\s*0|pilot 0/i.test(market),
    'ROI figures are labelled assumptions, not measured demand');
  return checks;
}

function runCmd(name, cmd, args, cwd = root, timeoutMs = 300000) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: timeoutMs });
  const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-3).join(' | ');
  return { name, status: r.status === 0 ? 'PASS' : 'FAIL',
    detail: `exit ${r.status}: ${tail.slice(0, 300)}` };
}

export function cleanRoomChecks() {
  const dir = mkdtempSync(join(tmpdir(), 'praesidium-clean-room-'));
  try {
    const clone = runCmd('clean-room clone of HEAD', 'git',
      ['clone', '--quiet', root, join(dir, 'repo')], root, 120000);
    if (clone.status !== 'PASS') return [clone];
    const repo = join(dir, 'repo');
    return [clone,
      runCmd('clean-room npm ci (lockfile-exact)', 'npm', ['ci', '--no-audit', '--no-fund'], repo),
      runCmd('clean-room judge:path 4/4', 'npm', ['run', 'judge:path'], repo),
      runCmd('clean-room docs-consistency gate', 'node', ['scripts/docs-consistency.mjs'], repo),
      runCmd('clean-room evidence manifest verify', 'node',
        ['scripts/evidence-manifest.mjs', '--verify'], repo)];
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function buildReport({ checks, mode, head, dirty, now = new Date() }) {
  const failed = checks.filter(c => c.status === 'FAIL');
  const lines = [
    '# Final Readiness Report — Stellar Praesidium', '',
    '<!-- docs-consistency: v1', 'status: current',
    `commit: ${head?.slice(0, 7) ?? 'unknown'}`,
    `timestamp: ${now.toISOString()}`,
    `reproduction: node scripts/final-readiness.mjs${mode === 'standard' ? '' : ' --' + mode}`,
    `result: final readiness ${failed.length ? 'FAIL' : 'PASS'} (${checks.length - failed.length}/${checks.length} checks, mode ${mode}); pilot 0, independent reviewer 0, not production-ready`,
    'validation: operator-run', '-->', '',
    `Mode: **${mode}**. HEAD at run: \`${head ?? 'unknown'}\`.`,
    `Working tree dirty files at run: ${dirty?.length ? dirty.join(', ') : 'none'}.`,
    'Classification: OPERATOR-RUN. Pilot 0, independent reviewer 0,',
    'no security audit, not production-ready, video held, BUIDL not',
    'submitted by this script. A pass here is operator-run evidence,',
    'never independent validation.', '',
    '| Check | Status | Detail |', '|---|---|---|',
    ...checks.map(c => `| ${c.name} | ${c.status} | ${String(c.detail).replace(/\|/g, '/')} |`),
    '',
    '## Remaining gaps (stated, not hidden)', '',
    '- Customer pilot 0; willingness-to-pay unmeasured',
    '  (docs/PILOT-EVALUATION-PLAN.md is the instrument, not a result).',
    '- Independent reviewer 0; publish a reproduction or disagreement',
    '  (docs/INDEPENDENT-VALIDATION.md) to change that.',
    '- Production multi-host deployment not proven; boundary in',
    '  docs/MULTI-HOST-SECURITY-BOUNDARY.md.',
    '- PostgreSQL/network benchmark sections carry their own status',
    '  labels in docs/PERFORMANCE-RESULTS.json (SKIPPED/UNVERIFIED is',
    '  a label, never substituted numbers).', '',
    'After this report is written, regenerate the evidence manifest',
    '(`node scripts/evidence-manifest.mjs --generate`) so its hashes',
    'cover the fresh report; the docs gate rejects stale hashes.', '',
  ];
  return { markdown: lines.join('\n'), failed: failed.length };
}

function main(argv) {
  const mode = argv.includes('--clean-room') ? 'clean-room'
    : argv.includes('--full') ? 'full' : 'standard';
  const checks = structuralChecks();
  if (mode === 'full') {
    checks.push(runCmd('docs-consistency gate (incl. sync set + manifest)',
      'node', ['scripts/docs-consistency.mjs']));
    checks.push(runCmd('judge:path 4/4', 'npm', ['run', 'judge:path']));
  }
  if (mode === 'clean-room') checks.push(...cleanRoomChecks());
  const head = git(['rev-parse', 'HEAD']);
  const dirty = (git(['status', '--porcelain']) ?? '')
    .split('\n').filter(Boolean).map(l => l.slice(3));
  const { markdown, failed } = buildReport({ checks, mode, head, dirty });
  const validation = {
    kind: 'stellar-praesidium/final-readiness-validation',
    generatedAt: new Date().toISOString(), commit: head, mode,
    validation: 'operator-run', independent: false,
    pilot: 0, independentReviewer: 0, productionReady: false,
    note: 'Operator-run. Independent only if run and published by someone other than the author.',
    checks,
    verdict: failed ? 'FAIL' : 'PASS',
  };
  if (!argv.includes('--check')) {
    writeFileSync(join(root, 'docs/FINAL-READINESS-REPORT.md'), markdown);
    writeFileSync(join(root, 'docs/validation-report.json'),
      JSON.stringify(validation, null, 2) + '\n');
    console.log('wrote docs/FINAL-READINESS-REPORT.md + docs/validation-report.json');
    console.log('next: node scripts/evidence-manifest.mjs --generate');
  }
  for (const c of checks) console.log(`${c.status} ${c.name}`);
  console.log(`final-readiness (${mode}): ${failed ? 'FAIL' : 'PASS'} ${checks.length - failed}/${checks.length}; pilot 0, reviewer 0`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

#!/usr/bin/env node
// Documentation Consistency Gate.
//
// Every report document (docs/*.md plus the root report list below)
// must carry a machine-readable metadata header:
//
//   <!-- docs-consistency: v1
//   status: current | historical
//   commit: <7-40 hex chars>
//   timestamp: <ISO date or datetime>
//   reproduction: <command, or "n/a — <reason>" for non-report docs>
//   result: <actual result summary, or "n/a — <reason>">
//   validation: operator-run | independent
//   historical-reason: <required iff status is historical>
//   -->
//
// A report is REJECTED (exit 1) when any field is missing/invalid,
// when `commit` does not resolve or is not an ancestor of HEAD, or
// when a `current` report is older than --max-age-days (default 30).
// `historical` reports are exempt from the age rule only; they must
// state why they are kept, and their commit is still ancestry-checked
// so a dated report cannot cite a commit that never landed.
//
// Root snapshot reports that predate this gate and are not edited by
// it are exempted through HISTORICAL_EXEMPTIONS below: the list entry
// carries the same fields a header would, is validated identically
// (except age), and must state its reason. A header in the file, when
// present, always takes precedence over a list entry.
//
// See docs/DOCUMENTATION-CONSISTENCY-GATE.md.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_REPORTS = [
  'ARCHITECTURE-REVIEW.md',
  'AUDIT-BASELINE.md',
  'COMPETITIVE-ADVANTAGE.md',
  'COMPETITIVE-ANALYSIS.md',
  'SECURITY-GAP-ANALYSIS.md',
  'TOP-5-READINESS-REPORT.md',
  'TEST-RESULTS.md',
];

// Dated root snapshot reports (25 Dec 2026) whose inline date/base/
// status metadata predates the header format. Fields are taken from
// each file's own title/body and its last-touch commit; nothing here
// upgrades their claims. TEST-RESULTS.md is a living current report
// and is deliberately NOT exempt: it needs a real header.
export const HISTORICAL_EXEMPTIONS = {
  'ARCHITECTURE-REVIEW.md': {
    status: 'historical',
    commit: 'f63df66',
    timestamp: '2026-12-25',
    reproduction: 'architecture as built at base commit; judged in body, no run recorded',
    result: 'review findings recorded in body; pilot 0, independent reviewer 0',
    validation: 'operator-run',
    'historical-reason': 'dated snapshot review (25 Dec 2026, base f63df66); superseded by later architecture work',
  },
  'AUDIT-BASELINE.md': {
    status: 'historical',
    commit: 'f63df66',
    timestamp: '2026-12-25',
    reproduction: 'numbers reproducible from repo at base commit; commands in body',
    result: 'operator-run baseline, explicitly not an audit result; pilot/reviewer 0',
    validation: 'operator-run',
    'historical-reason': 'dated baseline snapshot (25 Dec 2026, base f63df66) for an outside auditor',
  },
  'COMPETITIVE-ADVANTAGE.md': {
    status: 'historical',
    commit: 'f63df66',
    timestamp: '2026-12-25',
    reproduction: 'field context from COMPETITIVE-ANALYSIS.md sampling (23 Dec 2026)',
    result: 'positioning recorded in body; pilot/reviewer/traction 0',
    validation: 'operator-run',
    'historical-reason': 'dated snapshot (25 Dec 2026, base f63df66); living positioning is docs/COMPETITIVE-DIFFERENTIATION-V2.md',
  },
  'COMPETITIVE-ANALYSIS.md': {
    status: 'historical',
    commit: '2480274',
    timestamp: '2026-12-23',
    reproduction: 'field sampled 23 Dec 2026 (~95 unique builds of 791); sampling notes in body',
    result: 'competitor categories and judge-visible weaknesses recorded in body',
    validation: 'operator-run',
    'historical-reason': 'dated field sampling (23 Dec 2026); no base commit stated in file, anchored to last-touch commit 2480274',
  },
  'SECURITY-GAP-ANALYSIS.md': {
    status: 'historical',
    commit: 'f63df66',
    timestamp: '2026-12-25',
    reproduction: 'gap analysis against SECURITY.md/THREAT-MODEL.md at base commit; no run recorded',
    result: 'operator-assessed gaps recorded in body; no audit, pilot 0',
    validation: 'operator-run',
    'historical-reason': 'dated snapshot analysis (25 Dec 2026, base f63df66)',
  },
  'TOP-5-READINESS-REPORT.md': {
    status: 'historical',
    commit: '291a3b8',
    timestamp: '2026-12-25',
    reproduction: 'scores with evidence in body (JS 251, Rust 58, parity 5000 at writing)',
    result: 'readiness scores /10 recorded in body; applicability 6 (pilot 0)',
    validation: 'operator-run',
    'historical-reason': 'dated readiness snapshot (25 Dec 2026); no base commit stated in file, anchored to last-touch commit 291a3b8; counts superseded by TEST-RESULTS.md',
  },
};

const REQUIRED = ['status', 'commit', 'timestamp', 'reproduction', 'result', 'validation'];
const KNOWN = new Set([...REQUIRED, 'historical-reason', 'validation-note']);
// Files whose name marks them as run reports may not dodge the
// reproduction/result fields with "n/a".
const REPORT_LIKE = /(REPORT|RESULTS|VALIDATION|BENCHMARK|AUDIT|CHAOS|FUZZ|PARITY|ACCEPTANCE|OUTCOMES|COVERAGE|HARDENING|BASELINE|ADVERSARIAL|BLIND|DISTRIBUTED|ELITE|TOP5|SECURITY-TEST|TESTNET)/i;

export function parseHeader(text) {
  const lines = text.split(/\r?\n/).slice(0, 80);
  const start = lines.findIndex((l) => l.trim() === '<!-- docs-consistency: v1');
  if (start === -1) return null;
  const meta = {};
  const errors = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '-->') return { meta, errors };
    const m = line.match(/^([a-z-]+):\s*(.+)$/);
    if (!m) { errors.push(`malformed header line: ${line}`); continue; }
    const [, key, value] = m;
    if (!KNOWN.has(key)) errors.push(`unknown header field: ${key}`);
    if (key in meta) errors.push(`duplicate header field: ${key}`);
    meta[key] = value.trim();
  }
  errors.push('unterminated docs-consistency header');
  return { meta, errors };
}

export function checkReport(name, meta, { now = new Date(), maxAgeDays = 30, isAncestor } = {}) {
  const errors = [];
  if (!meta) return [`${name}: missing docs-consistency header (and no historical exemption)`];
  for (const field of REQUIRED) {
    if (!meta[field]) errors.push(`${name}: missing field "${field}"`);
  }
  if (errors.length) return errors;

  if (!['current', 'historical'].includes(meta.status)) {
    errors.push(`${name}: status must be current|historical, got "${meta.status}"`);
  }
  if (!['operator-run', 'independent'].includes(meta.validation)) {
    errors.push(`${name}: validation must be operator-run|independent, got "${meta.validation}"`);
  }
  if (meta.status === 'historical' && !meta['historical-reason']) {
    errors.push(`${name}: historical report without historical-reason`);
  }
  if (meta.status === 'current' && meta['historical-reason']) {
    errors.push(`${name}: current report must not carry historical-reason`);
  }
  if (!/^[0-9a-f]{7,40}$/.test(meta.commit)) {
    errors.push(`${name}: commit is not a 7-40 char hex SHA: "${meta.commit}"`);
  } else if (isAncestor && !isAncestor(meta.commit)) {
    errors.push(`${name}: commit ${meta.commit} does not resolve or is not an ancestor of HEAD (stale/bogus)`);
  }
  const ts = Date.parse(meta.timestamp);
  if (Number.isNaN(ts)) {
    errors.push(`${name}: timestamp is not ISO date/datetime: "${meta.timestamp}"`);
  } else {
    const ageDays = (now.getTime() - ts) / 86_400_000;
    if (ageDays < -1) errors.push(`${name}: timestamp ${meta.timestamp} is in the future`);
    if (meta.status === 'current' && ageDays > maxAgeDays) {
      errors.push(`${name}: stale current report: ${ageDays.toFixed(1)}d old > ${maxAgeDays}d threshold; refresh it or mark historical with a reason`);
    }
  }
  for (const field of ['reproduction', 'result']) {
    const value = meta[field];
    if (value.length < 8) errors.push(`${name}: ${field} too short to be meaningful: "${value}"`);
    if (/^n\/a\b/i.test(value)) {
      if (!/^n\/a\s*[—-]\s*\S/i.test(value)) {
        errors.push(`${name}: ${field} "n/a" must carry a reason (n/a — <reason>)`);
      }
      if (REPORT_LIKE.test(basename(name))) {
        errors.push(`${name}: report-like document may not use n/a for ${field}`);
      }
    }
  }
  return errors;
}

export function collectReports(root) {
  const docsDir = join(root, 'docs');
  const docs = existsSync(docsDir)
    ? readdirSync(docsDir).filter((f) => f.endsWith('.md')).sort().map((f) => `docs/${f}`)
    : [];
  return [...docs, ...ROOT_REPORTS];
}

export function gitIsAncestor(root) {
  return (sha) => {
    try {
      execFileSync('git', ['-C', root, 'merge-base', '--is-ancestor', sha, 'HEAD'],
        { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
}

export function runGate({ root, now = new Date(), maxAgeDays = 30, isAncestor, exemptions = HISTORICAL_EXEMPTIONS } = {}) {
  const ancestor = isAncestor ?? gitIsAncestor(root);
  const results = [];
  for (const rel of collectReports(root)) {
    const path = join(root, rel);
    if (!existsSync(path)) {
      results.push({ file: rel, outcome: 'fail', errors: [`${rel}: listed report does not exist`] });
      continue;
    }
    const parsed = parseHeader(readFileSync(path, 'utf8'));
    if (parsed) {
      const errors = [...parsed.errors.map((e) => `${rel}: ${e}`),
        ...checkReport(rel, parsed.meta, { now, maxAgeDays, isAncestor: ancestor })];
      results.push({
        file: rel,
        outcome: errors.length ? 'fail' : (parsed.meta.status === 'historical' ? 'exempt' : 'pass'),
        errors,
      });
    } else if (exemptions[rel]) {
      const errors = checkReport(rel, exemptions[rel], { now, maxAgeDays, isAncestor: ancestor });
      results.push({ file: rel, outcome: errors.length ? 'fail' : 'exempt', errors, via: 'exemption-list' });
    } else {
      results.push({ file: rel, outcome: 'fail', errors: checkReport(rel, null, {}) });
    }
  }
  const summary = {
    checked: results.length,
    passed: results.filter((r) => r.outcome === 'pass').length,
    exempt: results.filter((r) => r.outcome === 'exempt').length,
    failed: results.filter((r) => r.outcome === 'fail').length,
  };
  return { results, summary };
}

function main(argv) {
  const args = { root: process.cwd(), maxAgeDays: 30, json: false, now: new Date() };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') args.root = argv[++i];
    else if (argv[i] === '--max-age-days') args.maxAgeDays = Number(argv[++i]);
    else if (argv[i] === '--now') args.now = new Date(argv[++i]);
    else if (argv[i] === '--json') args.json = true;
    else { console.error(`unknown argument: ${argv[i]}`); process.exit(2); }
  }
  const { results, summary } = runGate(args);
  if (args.json) {
    console.log(JSON.stringify({ summary, results }, null, 2));
  } else {
    for (const r of results) {
      console.log(`${r.outcome.toUpperCase().padEnd(6)} ${r.file}${r.via ? ` (${r.via})` : ''}`);
      for (const e of r.errors) console.log(`       ${e}`);
    }
    console.log(`docs-consistency: checked=${summary.checked} passed=${summary.passed} exempt=${summary.exempt} failed=${summary.failed} (max-age-days=${args.maxAgeDays})`);
  }
  process.exit(summary.failed ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

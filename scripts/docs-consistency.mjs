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
// Living sync set (SYNC_DOCS below) — anti-stale rules added after
// the 25 Dec 2026 catch where TEST-RESULTS/INDEPENDENT-VALIDATION
// headers still cited 3ebeb92 while their bodies claimed the JS 344
// results of 4fbcdfa, SECURITY/CLAIMS still described 2c23fd5 /
// JS 336, and this gate stayed green because it only checked that a
// cited commit was *an* ancestor, never that it was the latest
// content commit, and never compared stated test counts:
//
//   * The anchor is the newest commit reachable from HEAD that
//     touches product paths (src/, rust/, contracts/, bin/, demo/,
//     ts/, types/, test/ except this gate's own fixture test,
//     scripts/ except this gate, package*.json, the demo HTML
//     pages). Documentation-only commits (*.md, docs/) and
//     gate-tooling commits (this script, its fixture test, its
//     workflow) do NOT move the anchor. That is what makes the
//     rule satisfiable: a sync commit citing the previous product
//     commit stays valid after it lands and HEAD moves past it,
//     while the next product commit moves the anchor and turns
//     this gate red until a follow-up sync commit re-cites it.
//     A product commit therefore cannot self-certify in its own
//     diff (its docs would cite its parent while claiming its
//     results — the exact stale state this rule rejects); the
//     two-commit dance (product, then docs sync) is required.
//   * Every SYNC_DOCS header must be status: current with
//     commit: <anchor>. A body "synchronized ... to `<sha>`"
//     statement, when present, must also name the anchor.
//   * The canonical JS pass count comes from the anchor commit
//     subject ("(JS N)") and/or the expected count in
//     scripts/validate.mjs; when both exist they must agree, and
//     when neither exists the gate fails rather than guessing.
//     Each sync doc's header result and current JS headline(s)
//     must state that count (TEST-RESULTS/INDEPENDENT-VALIDATION:
//     first headline only, later sections are dated history;
//     the other sync docs: every JS headline, they carry no
//     historical headline sections). The machine-readable
//     docs/INDEPENDENT-VALIDATION.json must agree on finalCommit
//     and the js-all passed count.
//   * Burn-registry claims in the sync docs that state them must
//     reflect the shipped mechanism: duplicate-signing burn
//     shared cross-process on one host / shared filesystem via
//     the locked file registry, explicitly not multi-host, with
//     the signing authorization itself remaining in-process.
//     Stale foregrounding ("burn is in-process by default" as
//     the headline claim) is rejected. Honest limits pilot 0 /
//     no independent reviewer must remain stated.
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
  // Living sync set (see SYNC_DOCS): current-status documents a
  // reviewer reads first. They were previously out of scope, which
  // is how SECURITY/CLAIMS/README/DEMO drifted a full stage behind
  // TEST-RESULTS while this gate stayed green.
  'SECURITY.md',
  'CLAIMS.md',
  'README.md',
  'DEMO.md',
];

// Living documents that must describe the anchor (latest product
// commit), not merely some ancestor. countScope 'first': only the
// first JS headline is the current claim, later ones are dated
// history sections. 'all': every JS headline must be current.
// burn: the doc states the duplicate-signing burn claim and must
// carry the cross-process one-host form with its multi-host limit.
export const SYNC_DOCS = [
  { file: 'TEST-RESULTS.md', countScope: 'first', burn: false },
  { file: 'docs/INDEPENDENT-VALIDATION.md', countScope: 'first', burn: true },
  { file: 'SECURITY.md', countScope: 'all', burn: true },
  { file: 'CLAIMS.md', countScope: 'all', burn: true },
  { file: 'README.md', countScope: 'all', burn: true },
  { file: 'DEMO.md', countScope: 'all', burn: false },
  { file: 'docs/JUDGE-BRIEFING.md', countScope: 'all', burn: false },
  { file: 'docs/REVIEWER-RESULT-TEMPLATE.md', countScope: 'all', burn: false },
];
export const SYNC_JSON = 'docs/INDEPENDENT-VALIDATION.json';

// Paths whose change can alter product behaviour or the JS suite
// count, and therefore move the anchor. Documentation and this
// gate's own tooling deliberately do not (see header comment);
// changing the gate fixture test *count* changes the suite count
// and must be treated as a product change (new anchor subject +
// docs sync), the exclusion only covers assert-level edits.
const ANCHOR_PREFIXES = ['src/', 'rust/', 'contracts/', 'bin/', 'demo/', 'ts/', 'types/'];
const ANCHOR_FILES = new Set([
  'package.json', 'package-lock.json',
  'index.html', 'verify.html', 'evidence.html',
]);
const NON_ANCHOR_FILES = new Set([
  'scripts/docs-consistency.mjs',
  'test/docs-consistency.test.mjs',
  '.github/workflows/docs-consistency.yml',
]);

export function isAnchorPath(path) {
  if (NON_ANCHOR_FILES.has(path)) return false;
  if (ANCHOR_FILES.has(path)) return true;
  if (path.startsWith('test/') || path.startsWith('scripts/')) return true;
  return ANCHOR_PREFIXES.some((p) => path.startsWith(p));
}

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

// Newest commit reachable from HEAD touching an anchor path, with
// its subject. Returns null when history has no product commit
// (or git is unavailable / shallow): sync checks then fail closed
// with that reason instead of silently passing.
export function gitAnchor(root) {
  let out;
  try {
    out = execFileSync('git', ['-C', root, 'log', 'HEAD',
      '--pretty=format:%x01%H%x00%s', '--name-only'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
  for (const block of out.split('\x01')) {
    if (!block.trim()) continue;
    const [head, ...rest] = block.split('\n');
    const [sha, subject = ''] = head.split('\x00');
    const paths = rest.map((l) => l.trim()).filter(Boolean);
    if (paths.some(isAnchorPath)) return { sha, subject };
  }
  return null;
}

// Canonical JS pass count: anchor subject "(JS N)" and/or the
// expected count scripts/validate.mjs states. Both present must
// agree; neither present is an error, never a guess.
export function canonicalJsCount(root, anchor) {
  const sources = [];
  const fromSubject = anchor?.subject.match(/\(JS (\d+)\)|\bJS (\d+)\b/);
  if (fromSubject) sources.push({ from: `anchor subject "${anchor.subject}"`, count: Number(fromSubject[1] ?? fromSubject[2]) });
  const validatePath = join(root, 'scripts/validate.mjs');
  if (existsSync(validatePath)) {
    const m = readFileSync(validatePath, 'utf8').match(/expect (\d+) pass/);
    if (m) sources.push({ from: 'scripts/validate.mjs expected count', count: Number(m[1]) });
  }
  if (!sources.length) {
    return { count: null, errors: ['canonical JS count unknown: anchor subject states no "(JS N)" and scripts/validate.mjs states no expected count; state one so sync docs can be checked against it'] };
  }
  const counts = [...new Set(sources.map((s) => s.count))];
  if (counts.length > 1) {
    return { count: null, errors: [`canonical JS count disagreement: ${sources.map((s) => `${s.from} = ${s.count}`).join('; ')}`] };
  }
  return { count: counts[0], errors: [] };
}

const JS_HEADLINE_RE = /JS(?: suite)?:?\s*\**(\d+) pass \/ (\d+) fail \/ (\d+) skipped/g;
const STALE_BURN_RES = [
  /burn\** is in-process by default/i,
  /duplicate-signing burn is in-process/i,
  /authorization\/burn registry is in-process/i,
  /burn registry is in-process/i,
];

function checkBurnClaim(name, text, errors) {
  const flat = text.replace(/\s+/g, ' ');
  for (const re of STALE_BURN_RES) {
    if (re.test(flat)) {
      errors.push(`${name}: stale burn claim matching ${re}; state the shipped form: duplicate-signing burn shared cross-process on one host/shared filesystem via the locked file registry (authorization itself in-process), not multi-host`);
    }
  }
  const required = [
    [/cross-process/i, 'cross-process'],
    [/one host|single-host/i, 'one host / single-host'],
    [/shared filesystem/i, 'shared filesystem'],
    [/not (?:a )?multi-host/i, 'not multi-host limit'],
    [/authorization[^.]{0,80}in-process|in-process[^.]{0,80}authorization/i, 'authorization remains in-process'],
  ];
  for (const [re, label] of required) {
    if (!re.test(flat)) errors.push(`${name}: burn claim missing "${label}" (cross-process one-host/shared-filesystem registry, not multi-host; authorization in-process)`);
  }
}

export function checkSyncDoc({ file, countScope, burn }, text, { anchor, canonical }) {
  const errors = [];
  const parsed = parseHeader(text);
  if (!parsed) {
    errors.push(`${file}: living sync doc without docs-consistency header (must cite anchor ${anchor.sha.slice(0, 7)})`);
  }
  const meta = parsed?.meta ?? {};
  if (meta.status !== 'current') {
    errors.push(`${file}: living sync doc status must be current, got "${meta.status}"`);
  }
  if (!meta.commit || !anchor.sha.startsWith(meta.commit)) {
    errors.push(`${file}: stale sync metadata: header commit ${meta.commit ?? '(missing)'} != anchor ${anchor.sha.slice(0, 7)} (latest product commit "${anchor.subject}"); re-sync this doc to the anchor in a docs-only commit`);
  }
  const headerCount = meta.result?.match(/JS (\d+) pass/);
  if (!headerCount) {
    errors.push(`${file}: header result states no "JS N pass" count to check against canonical ${canonical}`);
  } else if (Number(headerCount[1]) !== canonical) {
    errors.push(`${file}: header result JS ${headerCount[1]} pass != canonical JS ${canonical} pass at anchor ${anchor.sha.slice(0, 7)}`);
  }
  const headlines = [...text.matchAll(JS_HEADLINE_RE)];
  if (!headlines.length) {
    errors.push(`${file}: no current "JS suite: N pass / N fail / N skipped" headline found`);
  }
  const checked = countScope === 'first' ? headlines.slice(0, 1) : headlines;
  for (const m of checked) {
    if (Number(m[1]) !== canonical || Number(m[2]) !== 0) {
      errors.push(`${file}: stale JS headline "${m[0].replace(/\s+/g, ' ')}" != canonical JS ${canonical} pass / 0 fail at anchor ${anchor.sha.slice(0, 7)}${countScope === 'first' ? ' (first headline is the current claim; dated history belongs below it)' : ''}`);
    }
  }
  for (const m of text.matchAll(/synchronized[^)\n]*?`([0-9a-f]{7,40})`/gi)) {
    if (!anchor.sha.startsWith(m[1])) {
      errors.push(`${file}: body status synchronized to ${m[1]} != anchor ${anchor.sha.slice(0, 7)} (stale status line)`);
    }
  }
  if (burn) checkBurnClaim(file, text, errors);
  if (!/pilot(?: is)?[: ]+0|customer pilot: 0|pilot 0/i.test(text)) {
    errors.push(`${file}: honest limit missing: pilot 0 must stay stated`);
  }
  if (!/no independent reviewer|independent reviewer 0|reviewer 0/i.test(text)) {
    errors.push(`${file}: honest limit missing: no independent reviewer / reviewer 0 must stay stated`);
  }
  return errors;
}

export function checkSyncJson(text, { anchor, canonical }) {
  const errors = [];
  let doc;
  try { doc = JSON.parse(text); } catch (e) {
    return [`${SYNC_JSON}: invalid JSON (${e.message})`];
  }
  const finalCommit = doc.testResults?.finalCommit;
  if (!finalCommit || !anchor.sha.startsWith(finalCommit)) {
    errors.push(`${SYNC_JSON}: stale testResults.finalCommit ${finalCommit ?? '(missing)'} != anchor ${anchor.sha.slice(0, 7)}`);
  }
  const jsAll = (doc.testResults?.suites ?? []).find((s) => s.name === 'js-all');
  if (!jsAll) errors.push(`${SYNC_JSON}: testResults.suites has no js-all entry`);
  else if (jsAll.passed !== canonical) {
    errors.push(`${SYNC_JSON}: js-all passed ${jsAll.passed} != canonical JS ${canonical} at anchor ${anchor.sha.slice(0, 7)}`);
  }
  checkBurnClaim(SYNC_JSON, JSON.stringify(doc), errors);
  return errors;
}

export function runSyncChecks(root, { anchor, syncDocs = SYNC_DOCS } = {}) {
  const resolvedAnchor = anchor ?? gitAnchor(root);
  if (!resolvedAnchor) {
    return [{ file: '(sync)', outcome: 'fail', errors: ['sync check: no anchor product commit reachable from HEAD (shallow clone? fetch-depth: 0 required); failing closed'] }];
  }
  const { count: canonical, errors: canonicalErrors } = canonicalJsCount(root, resolvedAnchor);
  if (canonicalErrors.length) {
    return [{ file: '(sync)', outcome: 'fail', errors: canonicalErrors.map((e) => `sync check: ${e}`) }];
  }
  const results = [];
  for (const spec of syncDocs) {
    const path = join(root, spec.file);
    if (!existsSync(path)) {
      results.push({ file: spec.file, outcome: 'fail', errors: [`${spec.file}: living sync doc does not exist`], via: 'sync' });
      continue;
    }
    const errors = checkSyncDoc(spec, readFileSync(path, 'utf8'),
      { anchor: resolvedAnchor, canonical });
    results.push({ file: spec.file, outcome: errors.length ? 'fail' : 'pass', errors, via: 'sync' });
  }
  const jsonPath = join(root, SYNC_JSON);
  if (existsSync(jsonPath)) {
    const errors = checkSyncJson(readFileSync(jsonPath, 'utf8'),
      { anchor: resolvedAnchor, canonical });
    results.push({ file: SYNC_JSON, outcome: errors.length ? 'fail' : 'pass', errors, via: 'sync' });
  }
  return results;
}

export function runGate({ root, now = new Date(), maxAgeDays = 30, isAncestor, exemptions = HISTORICAL_EXEMPTIONS, anchor, syncDocs = SYNC_DOCS } = {}) {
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
  // Living sync set: merge sync errors into the per-file result
  // above (sync docs are also collected reports), appending only
  // surfaces not already listed (the JSON companion, or a sync
  // failure with no file, e.g. no anchor / no canonical count).
  for (const sync of runSyncChecks(root, { anchor, syncDocs })) {
    const existing = results.find((r) => r.file === sync.file);
    if (existing && sync.file !== SYNC_JSON) {
      existing.errors.push(...sync.errors);
      if (existing.errors.length) existing.outcome = 'fail';
    } else {
      results.push(sync);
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

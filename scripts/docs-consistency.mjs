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
//   * Semantic claim gate (25 Dec 2026, after SECURITY.md and
//     docs/INDEPENDENT-VALIDATION.json still said "no key
//     rotation/revocation registry yet" in one paragraph while
//     the shipped registry was described in another, and
//     JUDGE-BRIEFING still called multi-host behaviour
//     "simulated on one VM" after the two-VM run): the key
//     claims in SEMANTIC_CLAIMS below are checked for meaning,
//     not just headers/counts. Every sync doc is scanned for
//     contradiction phrasing (present-tense negation of a
//     shipped mechanism, or a positive upgrade of an honest
//     limit: key registry, burn scope, in-process signing
//     authorization, dual-Horizon limits, two-VM/anti-affinity
//     limits, pilot/reviewer/audit/production status, reviewer
//     package readiness); docs that state a claim must also
//     carry its canonical form (required patterns). Sentences
//     explicitly marked historical/superseded are exempt from
//     the contradiction scan so dated history is not rewritten.
//     This is a curated claim registry, not NLP: new shipped
//     mechanisms and new honest limits must be added here in
//     the same change that ships them, or drift can return.
//
// See docs/DOCUMENTATION-CONSISTENCY-GATE.md.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyManifest, MANIFEST_REL } from './evidence-manifest.mjs';
import { checkConceptClaims } from '../src/claim-consistency.mjs';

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
  { file: 'TEST-RESULTS.md', countScope: 'first', burn: false,
    semantic: ['key-registry', 'two-vm', 'honest-status', 'reviewer-package'] },
  { file: 'docs/INDEPENDENT-VALIDATION.md', countScope: 'first', burn: true,
    semantic: ['key-registry', 'burn', 'signing-auth', 'dual-horizon', 'two-vm', 'honest-status', 'reviewer-package'] },
  { file: 'SECURITY.md', countScope: 'all', burn: true,
    semantic: ['key-registry', 'burn', 'signing-auth', 'dual-horizon', 'two-vm', 'honest-status'] },
  { file: 'CLAIMS.md', countScope: 'all', burn: true,
    semantic: ['key-registry', 'burn', 'signing-auth', 'dual-horizon', 'two-vm', 'honest-status'] },
  // 26 Dec 2026 (Zul): README shortened for judges; the full semantic
  // claim set moved with the technical detail to TECHNICAL-REFERENCE,
  // which now carries the same requirements README used to. README
  // keeps honest-status here and abc-scope/strict-default in TRUTH_DOCS.
  { file: 'README.md', countScope: 'all', burn: false,
    semantic: ['honest-status'] },
  { file: 'docs/TECHNICAL-REFERENCE.md', countScope: 'all', burn: true,
    semantic: ['key-registry', 'burn', 'signing-auth', 'dual-horizon', 'two-vm', 'honest-status', 'reviewer-package'] },
  { file: 'DEMO.md', countScope: 'all', burn: false,
    semantic: ['two-vm', 'honest-status'] },
  { file: 'docs/JUDGE-BRIEFING.md', countScope: 'all', burn: false,
    semantic: ['key-registry', 'burn', 'signing-auth', 'dual-horizon', 'two-vm', 'honest-status'] },
  { file: 'docs/REVIEWER-RESULT-TEMPLATE.md', countScope: 'all', burn: false,
    semantic: ['key-registry', 'honest-status', 'reviewer-package'] },
  // Competition reports (added 25 Dec 2026, anchor 5529e69): these
  // were current-status reports outside the sync set, so they sat at
  // 077a08e / JS 362 while the anchor moved to 666511d and 5529e69.
  { file: 'docs/TOP5_TECHNICAL_REPORT.md', countScope: 'all', burn: true,
    semantic: ['key-registry', 'burn', 'signing-auth', 'dual-horizon', 'two-vm', 'honest-status'] },
  { file: 'docs/MARKET_FIT_REPORT.md', countScope: 'all', burn: false,
    semantic: ['honest-status'] },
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
  // Hardening 9/10: every judge-facing surface moves the anchor,
  // not only index/verify/evidence.
  'dashboard.html', 'start.html', 'judge.html', 'live.html',
  'compare.html',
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
  // Workflow changes alter what CI actually proves (markers,
  // REQUIRE flags, pins), so they move the anchor too; only this
  // gate's own workflow is exempt (NON_ANCHOR_FILES above).
  if (path.startsWith('.github/workflows/')) return true;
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
const parseCount = (v) => Number(String(v).replace(/,/g, ''));
export function canonicalJsCount(root, anchor) {
  const sources = [];
  let skipped = null;
  const fromSubject = anchor?.subject.match(/\(JS ([\d,]+)\)|\bJS ([\d,]+)\b/);
  if (fromSubject) sources.push({ from: `anchor subject "${anchor.subject}"`, count: parseCount(fromSubject[1] ?? fromSubject[2]) });
  const validatePath = join(root, 'scripts/validate.mjs');
  if (existsSync(validatePath)) {
    const text = readFileSync(validatePath, 'utf8');
    const m = text.match(/expect ([\d,]+) pass \/ ([\d,]+) fail \/ ([\d,]+) skipped/);
    if (m) {
      sources.push({ from: 'scripts/validate.mjs expected count', count: parseCount(m[1]) });
      // Canonical skipped (hardening 9/10): headline skipped counts
      // were never validated, so a doc could hide not-run suites
      // behind a wrong skipped number while pass matched.
      skipped = parseCount(m[3]);
      if (parseCount(m[2]) !== 0)
        return { count: null, skipped, errors: ['scripts/validate.mjs expected fail count must be 0'] };
    } else {
      const m2 = text.match(/expect ([\d,]+) pass/);
      if (m2) sources.push({ from: 'scripts/validate.mjs expected count', count: parseCount(m2[1]) });
    }
  }
  if (!sources.length) {
    return { count: null, skipped, errors: ['canonical JS count unknown: anchor subject states no "(JS N)" and scripts/validate.mjs states no expected count; state one so sync docs can be checked against it'] };
  }
  const counts = [...new Set(sources.map((s) => s.count))];
  if (counts.length > 1) {
    return { count: null, skipped, errors: [`canonical JS count disagreement: ${sources.map((s) => `${s.from} = ${s.count}`).join('; ')}`] };
  }
  return { count: counts[0], skipped, errors: [] };
}

// Real-count assertion (hardening 9/10): canonical counts above are
// claims in a commit subject / validate label. When a real suite
// run result is supplied (PRAESIDIUM_JS_RESULT_FILE, JSON
// {pass, fail, skipped} written by the runner that actually ran
// `npm test`), it must equal the canonical claim exactly — a
// headline number nobody measured cannot pass this gate in CI.
export function checkRealSuiteCount(result, { canonical, canonicalSkipped }) {
  const errors = [];
  if (!result || typeof result !== 'object')
    return ['real JS suite result missing/not an object; run npm test and supply {pass, fail, skipped}'];
  if (result.pass !== canonical)
    errors.push(`real JS suite pass ${result.pass} != canonical JS ${canonical}; re-measure and re-sync docs/validate/anchor subject`);
  if (result.fail !== 0)
    errors.push(`real JS suite fail ${result.fail} != 0`);
  if (canonicalSkipped != null && result.skipped !== canonicalSkipped)
    errors.push(`real JS suite skipped ${result.skipped} != canonical skipped ${canonicalSkipped}; skipped suites must be stated honestly, not hidden`);
  return errors;
}

const JS_HEADLINE_RE = /JS(?: suite)?:?\s*\**([\d,]+) pass \/ ([\d,]+) fail \/ ([\d,]+) skipped/g;
const STALE_BURN_RES = [
  /burn\** is in-process by default/i,
  /duplicate-signing burn is in-process/i,
  /authorization\/burn registry is in-process/i,
  /burn registry is in-process/i,
];


// Canonical key claims at the anchor, checked for meaning across
// the living sync set. `required`: patterns a doc that states the
// claim must carry (its canonical form, incl. the honest limit).
// `forbidden`: contradiction phrasing rejected in EVERY sync doc
// (and the JSON companion), sentence by sentence; `allowIf`
// exempts the correctly negated form of the same sentence, and
// explicitly historical/superseded sentences are exempt so dated
// history sections are not rewritten. Curated registry, not NLP:
// ship a mechanism or change a limit -> update this table in the
// same change.
export const SEMANTIC_CLAIMS = {
  'key-registry': {
    canonical: 'operator key rotation/revocation registry shipped (append-only hash-chained, pinned registry admin, proof of possession); operator-run ceremony drill with ephemeral keys run 25 Dec 2026 (19/19, testnet-anchored), not a production ceremony',
    required: [
      [/operator key rotation\/revocation registry/i, 'operator key rotation/revocation registry named'],
      [/append-only/i, 'append-only event log'],
      [/pinned (?:registry )?admin/i, 'pinned registry admin key'],
      [/proof of possession/i, 'proof of possession on register/rotate'],
      [/operator-run ceremony drill/i, 'operator-run ceremony drill (ephemeral keys, not a production ceremony)'],
    ],
    forbidden: [
      { re: /\b(?:no|not|without|never|lacks?|missing)\b[^.,;|]{0,40}\b(?:key rotation|rotation\/revocation|operator key)\b[^.,;|]{0,30}\bregistry\b/i },
      { re: /\b(?:key rotation|rotation\/revocation)(?:\/revocation)? registry\b[^.|]{0,40}\b(?:not|never)\b[^.|]{0,20}\b(?:implemented|shipped|available|exists?)\b/i },
      { re: /\brotation\/revocation\b[^.|]{0,30}\bnot (?:yet )?(?:implemented|supported|available)\b/i },
    ],
  },
  burn: {
    canonical: 'duplicate-signing burn: in-process by default; file registry shared cross-process on one host/shared filesystem (not multi-host); PostgreSQL burn registry shared across hosts sharing one PostgreSQL database; not production HA proof',
    required: [
      [/cross-process/i, 'cross-process'],
      [/one host|single-host/i, 'one host / single-host (file registry)'],
      [/shared filesystem/i, 'shared filesystem (file registry)'],
      [/PostgreSQL[^.]{0,80}burn|burn[^.]{0,80}PostgreSQL/i, 'PostgreSQL burn registry named'],
      [/shared across hosts|across hosts sharing/i, 'PostgreSQL burn shared across hosts sharing one database'],
      [/not production HA|not a production/i, 'not production HA limit'],
    ],
    forbidden: [
      { re: /\bburn registry\b[^.|]{0,40}\b(?:is|are)\b[^.|]{0,20}\bmulti-host\b/i,
        allowIf: /\b(?:not|never|PostgreSQL)\b/i },
      { re: /\bfile (?:burn )?registry\b[^.|]{0,80}\b(?:across hosts|multi-host)\b/i,
        allowIf: /\b(?:not|never|no)\b/i },
    ],
  },
  'signing-auth': {
    // Anchor 5529e69 shipped the durable registry: the old
    // "authorization is in-process only" canonical form is now
    // false for the signed path and must not be stated unqualified.
    canonical: 'A in-memory unsigned authorization is in-process only; B file-backed durable authorization (signed, pinned authorizer key, nonce + expiry) in the durable signing authorization registry is consumed exactly once cross-process on one host/shared filesystem, not multi-host; C PostgreSQL-backed signed authorization is consumed exactly once across hosts sharing one PostgreSQL database, database outage fails closed, not production HA proof; a serialized token alone never authorizes signing',
    required: [
      [/unsigned authorization[^.]{0,80}in-process|in-process[^.]{0,80}unsigned authorization/i, 'unsigned authorization is in-process only'],
      [/durable signing authorization registry/i, 'durable signing authorization registry named'],
      [/pinned authorizer key/i, 'pinned authorizer key'],
      [/seriali[sz]ed (?:verdict|token)[^.]{0,60}(?:never|alone|refused|not)/i, 'serialized token alone never authorizes / is refused'],
      [/one host\/shared filesystem/i, 'file-backed form: one host/shared filesystem, not multi-host'],
      [/PostgreSQL-backed signed authorization/i, 'PostgreSQL-backed signed authorization form named'],
      [/across hosts sharing one PostgreSQL/i, 'PostgreSQL form shared across hosts sharing one database'],
    ],
    forbidden: [
      { re: /\bunsigned authorization\b[^.|]{0,80}\b(?:cross-process|shared across|multi-host)\b/i,
        allowIf: /\b(?:not|never|no)\b/i },
      { re: /\b(?:unsigned|file-backed|file registry)\b[^.|]{0,80}\bmulti-host\b/i,
        allowIf: /\b(?:not|never|no)\b/i },
      { re: /\bseriali[sz]ed (?:verdict|token)\b[^.|]{0,40}\b(?:authorizes|is accepted|can sign)\b/i,
        allowIf: /\b(?:never|not|refused|does not)\b/i },
    ],
  },
  'abc-scope': {
    // Truth audit (26 Dec 2026): duplicated signing/burn scope
    // statements outside the sync set still stated the file form
    // (or the in-process form) as the ceiling after the
    // PostgreSQL form shipped. Exact A/B/C distinctions:
    canonical: 'A. In-memory unsigned authorization is single-process only. B. File-backed signed authorization and the file burn registry are cross-process on one host/shared filesystem, not multi-host. C. PostgreSQL-backed signed authorization and the PostgreSQL burn registry are shared across hosts using the same PostgreSQL database; not proof of production HA',
    required: [
      [/in-memory[^.]{0,80}(?:single-process|in-process) only/i, 'A: in-memory unsigned authorization is single-process only'],
      [/file-backed.{0,280}one host\/shared filesystem[^.]{0,60}not multi-host/i, 'B: file-backed form one host/shared filesystem, not multi-host'],
      [/PostgreSQL-backed.{0,280}across hosts (?:using|sharing) (?:one|the same) PostgreSQL/i, 'C: PostgreSQL-backed form shared across hosts using the same PostgreSQL database'],
      [/file burn[^.]{0,100}one host/i, 'file burn registry one host/shared filesystem'],
      [/PostgreSQL burn[^.]{0,100}across hosts/i, 'PostgreSQL burn registry shared across hosts'],
      [/not proof of production HA|not production HA proof/i, 'C is not proof of production HA'],
    ],
    forbidden: [
      { re: /\bsigning authorization \+ (?:duplicate-signing )?burn are in-process only\b/i },
      { re: /\bsigning authorization and duplicate-signing burn are in-process\b/i },
      { re: /\bburn\/authorization (?:registry|registries|stores)\b[^.|]{0,100}\b(?:one host|single-host)\b[^.|]{0,60}\bnot multi-host\b/i,
        allowIf: /\b(?:file|PostgreSQL)\b/i },
      { re: /\bsingle-host stores for burn\/authorization\b/i },
      { re: /\bshared signing-burn registry is single-host\b/i,
        allowIf: /\bfile\b/i },
      { re: /\bsigning authorization \(in-process only\)/i },
      { re: /\bsigning authorization (?:one-time )?in-process\b/i,
        allowIf: /\bunsigned\b/i },
      { re: /\bone-time in-process authorization\b/i,
        allowIf: /\bunsigned\b/i },
      { re: /\bmulti-host shared burn\/authorization registry\b/i },
      { re: /\bmulti-host arbiter is PostgreSQL, and only for reservations\b/i },
      { re: /\bPostgreSQL-backed\b[^.|]{0,100}\b(?:not multi-host|single-host only|one host only)\b/i },
      { re: /\bfile (?:burn|authorization) registry\b[^.|]{0,80}\bshared across hosts\b/i,
        allowIf: /\b(?:not|never)\b/i },
      { re: /\bsigned authorization requires\b[^.|]{0,160}\bone host\/shared filesystem, not multi-host\b/i,
        allowIf: /\bPostgreSQL\b/i },
      { re: /\bduplicate-signing burn\b[^.|]{0,160}\bone host\/shared filesystem\b[^.|]{0,80}\bnot multi-host\b/i,
        allowIf: /\b(?:file|PostgreSQL)\b/i },
      // V2 (26 Dec 2026): unqualified ceiling statements. A signed
      // authorization / durable registry / burn described as
      // one-host-not-multi-host WITHOUT naming the file form (or
      // the PostgreSQL form) in the same clause states the file
      // ceiling as the product ceiling — contradictory even when
      // a correct A/B/C paragraph exists elsewhere in the doc.
      { re: /\bsigned authorization\b[^.|;]{0,220}\b(?:one host\/shared filesystem|single-host|one host only)\b[^.|;]{0,60}\bnot multi-host\b/i,
        allowIf: /\bfile-backed\b|FileSigning|\bfile registry\b|\bPostgreSQL-backed\b/i },
      { re: /\bsigning authorization\b[^.|;]{0,160}\b(?:one host\/shared filesystem|single-host|one host only)\b[^.|;]{0,60}\bnot multi-host\b/i,
        allowIf: /\bfile-backed\b|FileSigning|\bfile registry\b|\bPostgreSQL-backed\b|\bunsigned\b/i },
      { re: /\bdurable signing authorization registry\b[^.|;]{0,220}\bnot multi-host\b/i,
        allowIf: /\bfile-backed\b|FileSigning|\bfile registry\b|\bPostgreSQL\b/i },
      { re: /\b(?:duplicate-signing )?burn registry\b[^.|;]{0,80}\b(?:is|are)\b[^.|;]{0,40}\b(?:single-host|one host only)\b/i,
        allowIf: /\bfile\b|FileSigning/i },
      { re: /\bPostgreSQL (?:burn|signed authorization|authorization)\b[^.|;]{0,140}\b(?:single-host|one host only|file-only|file registry only|not multi-host)\b/i },
      { re: /\bPostgreSQL-backed\b[^.|;]{0,140}\bfile-only\b/i },
    ],
  },
  'strict-default': {
    canonical: 'strict mode is opt-in, not automatic; the unconfigured default is permissive single-operator (warned); production must configure strict/multi-operator explicitly',
    required: [
      [/strict (?:mode )?is \**opt-in/i, 'strict mode is opt-in'],
      [/default (?:mode )?is permissive/i, 'unconfigured default is permissive'],
    ],
    forbidden: [
      { re: /\bstrict mode is automatic\b/i, allowIf: /\b(?:not|never)\b/i },
      { re: /\bdefault (?:mode )?is strict\b/i },
      { re: /\bstrict by default\b/i,
        allowIf: /PRAESIDIUM_STRICT_DEFAULT|\bopt-in\b|\bnot automatic\b/i },
    ],
  },
  'production-ha': {
    canonical: 'automated failover controller + durable PostgreSQL fencing authority exist and are tested; production HA / real multi-host orchestrator proof does not exist',
    required: [
      [/not proof of production HA|production HA (?:is )?not proven|not production HA/i, 'production HA not proven'],
    ],
    forbidden: [
      { re: /\bproduction HA (?:is )?(?:proven|ready|complete)\b/i,
        allowIf: /\b(?:not|never|no)\b/i },
      { re: /\bautomated failover (?:is )?not implemented\b/i,
        allowIf: /\b(?:described as|historical|previously)\b/i },
      { re: /\bno automated failover\b/i,
        allowIf: /\b(?:claimed|historical|previously)\b/i },
      { re: /\bpromotion is manual\b/i,
        allowIf: /\b(?:historical|previously|manual promotion)\b/i },
    ],
  },
  'dual-horizon': {
    canonical: 'dual-Horizon: >=2 distinct-origin sources must agree exactly, disagreement is UNKNOWN/UNVERIFIED, no single-source fallback, corroborates the indexer view not consensus, mock-source tests, live dual-source run recorded operator-run',
    required: [
      [/dual[- ]horizon/i, 'dual-Horizon named'],
      [/distinct[- ]origin|independent origins/i, 'distinct-origin sources'],
      [/agree exactly/i, 'sources must agree exactly'],
      [/disagreement[^.]{0,60}(?:UNKNOWN|UNVERIFIED)/i, 'disagreement is UNKNOWN/UNVERIFIED'],
      [/no (?:silent )?single-source fallback/i, 'no single-source fallback'],
      [/corroborates[^.]{0,60}(?:indexer|not consensus)|not (?:a )?(?:second )?consensus/i, 'corroborates indexer view, not consensus'],
      [/mock sources|mock-source|fake fetch/i, 'mock-source tests labelled'],
      [/live dual[- ]source run recorded/i, 'live dual-source run recorded'],
    ],
    forbidden: [
      { re: /\bdual[- ]horizon\b[^.|]{0,100}\b(?:consensus proof|proves consensus|second consensus)\b/i,
        allowIf: /\b(?:not|never|no)\b/i },
      { re: /\bdual[- ]horizon\b[^.|]{0,100}\bsingle-source fallback\b/i,
        allowIf: /\b(?:no|never|without)\b[^.]{0,30}\bsingle-source fallback\b/i },
      { re: /\blive dual[- ]source run\b[^.|]{0,40}\b(?:passed|completed|proven|claimed)\b/i,
        allowIf: /\b(?:no|not|never)\b/i },
    ],
  },
  'two-vm': {
    canonical: 'one operator-run physical two-VM chaos PASS (run 51739053477, verdict 16/16, standby 63/63, 3 partition cycles, fencing epoch 1-2, lostSyncAcked=0/10; strengthened over run 51722520659, 13/13); chassis/AZ anti-affinity not guaranteed; not a production multi-server deployment',
    required: [
      [/two[- ]VM|two separate[^.]{0,40}runner VMs/i, 'two-VM evidence stated'],
      [/51739053477/, 'two-VM strengthened run 51739053477 cited'],
      [/anti-affinity[^.]{0,50}(?:not guaranteed|limit)|does not guarantee[^.]{0,50}anti-affinity|no chassis\/AZ anti-affinity guarantee/i, 'anti-affinity not guaranteed'],
      [/not (?:a )?production (?:multi-(?:host|server)|deployment)/i, 'not a production multi-server deployment'],
    ],
    forbidden: [
      { re: /\bmulti-host behaviou?r is simulated on one (?:vm|host)\b/i },
      { re: /\banti-affinity\b[^.|]{0,30}\bguaranteed\b/i,
        allowIf: /\b(?:not|no|does not|never)\b/i },
      { re: /\bproduction multi-(?:host|server)\b[^.|]{0,50}\b(?:proven|deployed|ready)\b/i,
        allowIf: /\b(?:not|no|never)\b/i },
      { re: /\bphysical (?:multi-host|two-vm)\b[^.|]{0,60}\b(?:not run|not proven|never run)\b/i },
      { re: /\bpostgre?sql evidence is (?:only )?multi-client simulation on one server\b/i },
    ],
  },
  'honest-status': {
    canonical: 'pilot 0, independent reviewer 0, no security audit, not production-ready',
    required: [
      [/pilot(?: is| count)?:? 0|customer pilot: 0|pilot 0/i, 'pilot 0'],
      [/no independent reviewer|independent reviewer 0|reviewer 0/i, 'independent reviewer 0'],
      [/not production-ready/i, 'not production-ready'],
    ],
    forbidden: [
      { re: /\b(?:customer )?pilot(?: count)?[: ]+[1-9]\d*\b/i },
      { re: /\bindependent reviewer[: ]+[1-9]\d*\b/i },
      { re: /\bindependent reviewer (?:has|have) (?:validated|reproduced|published|completed)\b/i,
        allowIf: /\b(?:no|not|never)\b/i },
      { re: /\bindependent validation (?:is )?(?:complete|completed|done|passed)\b/i,
        allowIf: /\b(?:no|not|never)\b/i },
      { re: /\bsecurity audit (?:completed|passed|done)\b/i,
        allowIf: /\b(?:no|not|never)\b/i },
      { re: /\b(?:is|are|now) production-ready\b/i,
        allowIf: /\b(?:not|never)\b/i },
      { re: /\bpraesidium (?:signs|submits|custodies|holds (?:the )?keys)\b/i,
        allowIf: /\b(?:never|does not|no)\b/i },
    ],
  },
  'reviewer-package': {
    canonical: 'reviewer package ready for an independent party: one command (npm run validate), expected output stated, result template + publication checklist; independent reviewer still 0',
    required: [
      [/npm run validate/, 'one command: npm run validate'],
      [/judge:path[^.]{0,40}4\/4|4\/4 PASS/i, 'expected judge:path 4/4'],
      [/rust[^.]{0,30}62\s*(?:pass|\/)/i, 'expected Rust 62 pass'],
      [/REVIEWER-RESULT-TEMPLATE/, 'reviewer result template linked'],
      [/publication checklist/i, 'publication checklist'],
      [/validation-report\.json/, 'validation-report.json published with the result'],
    ],
    forbidden: [
      { re: /\breviewer package\b[^.|]{0,60}\b(?:validated|approved) by (?:an? )?independent\b/i,
        allowIf: /\b(?:no|not|never)\b/i },
    ],
  },
};

const HISTORICAL_SENTENCE_RE = /\b(?:historical|previously|superseded|dated snapshot|at that (?:stage|checkpoint)|before the anchor)\b/i;

export const TRUTH_CLAIM_IDS = ['burn', 'signing-auth', 'abc-scope', 'strict-default', 'production-ha'];

export function checkSemanticClaims(name, text, requiredIds = [], forbiddenIds = null) {
  // V3 concept layer: paraphrase/synonym-normalized subject+scope
  // assertions, judged clause by clause alongside the curated
  // phrase registry below. Still rule-based, not NLP/formal proof.
  const errors = [...checkConceptClaims(name, text)];
  const flat = text.replace(/\s+/g, ' ');
  // V2: validate EVERY claim occurrence at clause level. Clauses
  // split on sentence ends, semicolons and table-cell pipes, so a
  // contradiction hidden in a table row or a long multi-clause
  // sentence is judged on its own clause — a correct A/B/C
  // statement elsewhere (or a historical label in another clause)
  // cannot exempt it. `allowIf` is tested only in a narrow window
  // around the match (qualifier/negation must belong to this
  // occurrence), never against the whole sentence/document.
  const clauses = flat.split(/(?<=[.!?])\s+|;|\|/);
  for (const [id, claim] of Object.entries(SEMANTIC_CLAIMS)) {
    if (forbiddenIds && !forbiddenIds.includes(id)) continue;
    for (const clause of clauses) {
      if (HISTORICAL_SENTENCE_RE.test(clause)) continue;
      for (const { re, allowIf } of claim.forbidden) {
        const m = clause.match(re);
        if (!m) continue;
        const window = clause.slice(Math.max(0, m.index - 160),
          m.index + m[0].length + 40);
        if (allowIf && allowIf.test(window)) continue;
        const at = Math.max(0, m.index - 60);
        errors.push(`${name}: semantic contradiction [${id}] "...${clause.slice(at, m.index + m[0].length + 60).trim()}..." contradicts canonical claim: ${claim.canonical}`);
      }
    }
    if (requiredIds.includes(id)) {
      for (const [re, label] of claim.required) {
        if (!re.test(flat)) {
          errors.push(`${name}: semantic claim [${id}] missing "${label}" (canonical: ${claim.canonical})`);
        }
      }
    }
  }
  return errors;
}

function checkBurnClaim(name, text, errors) {
  const flat = text.replace(/\s+/g, ' ');
  for (const re of STALE_BURN_RES) {
    if (re.test(flat)) {
      errors.push(`${name}: stale burn claim matching ${re}; state the shipped form: duplicate-signing burn shared cross-process on one host/shared filesystem via the locked file registry (unsigned authorization in-process only; signed durable-registry authorization bounded to one host/shared filesystem), not multi-host`);
    }
  }
  const required = [
    [/cross-process/i, 'cross-process'],
    [/one host|single-host/i, 'one host / single-host'],
    [/shared filesystem/i, 'shared filesystem'],
    [/not (?:a )?multi-host/i, 'not multi-host limit'],
    [/unsigned authorization[^.]{0,80}in-process|in-process[^.]{0,80}unsigned authorization/i, 'unsigned authorization is in-process only'],
  ];
  for (const [re, label] of required) {
    if (!re.test(flat)) errors.push(`${name}: burn claim missing "${label}" (cross-process one-host/shared-filesystem registry, not multi-host; unsigned authorization in-process only, signed durable-registry path bounded as in SEMANTIC_CLAIMS signing-auth)`);
  }
}

export function checkSyncDoc({ file, countScope, burn, semantic = [] }, text, { anchor, canonical, canonicalSkipped = null }) {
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
  const headerCount = meta.result?.match(/JS ([\d,]+) pass/);
  if (!headerCount) {
    errors.push(`${file}: header result states no "JS N pass" count to check against canonical ${canonical}`);
  } else if (parseCount(headerCount[1]) !== canonical) {
    errors.push(`${file}: header result JS ${headerCount[1]} pass != canonical JS ${canonical} pass at anchor ${anchor.sha.slice(0, 7)}`);
  }
  const headlines = [...text.matchAll(JS_HEADLINE_RE)];
  if (!headlines.length) {
    errors.push(`${file}: no current "JS suite: N pass / N fail / N skipped" headline found`);
  }
  const checked = countScope === 'first' ? headlines.slice(0, 1) : headlines;
  for (const m of checked) {
    if (parseCount(m[1]) !== canonical || parseCount(m[2]) !== 0
        || (canonicalSkipped != null && parseCount(m[3]) !== canonicalSkipped)) {
      errors.push(`${file}: stale JS headline "${m[0].replace(/\s+/g, ' ')}" != canonical JS ${canonical} pass / 0 fail${canonicalSkipped != null ? ` / ${canonicalSkipped} skipped` : ''} at anchor ${anchor.sha.slice(0, 7)}${countScope === 'first' ? ' (first headline is the current claim; dated history belongs below it)' : ''}`);
    }
  }
  for (const m of text.matchAll(/synchronized[^)\n]*?`([0-9a-f]{7,40})`/gi)) {
    if (!anchor.sha.startsWith(m[1])) {
      errors.push(`${file}: body status synchronized to ${m[1]} != anchor ${anchor.sha.slice(0, 7)} (stale status line)`);
    }
  }
  if (burn) checkBurnClaim(file, text, errors);
  errors.push(...checkSemanticClaims(file, text, semantic));
  if (!/pilot(?: is)?[: ]+0|customer pilot: 0|pilot 0/i.test(text)) {
    errors.push(`${file}: honest limit missing: pilot 0 must stay stated`);
  }
  if (!/no independent reviewer|independent reviewer 0|reviewer 0/i.test(text)) {
    errors.push(`${file}: honest limit missing: no independent reviewer / reviewer 0 must stay stated`);
  }
  return errors;
}


// P0 count consistency (26 Dec 2026, Zul catch: README/TEST-RESULTS
// and living docs outside SYNC_DOCS carried 400-448 while canonical
// was 489, gate green): EVERY status:current report — not only the
// sync set — must state the canonical JS count in its header result
// (when it states one) and in its first body JS headline (when it
// has one). Dated snapshots must be status: historical instead.
export function checkCurrentDocCounts(file, meta, text, canonical, anchorSha = null, canonicalSkipped = null) {
  const errors = [];
  if (meta?.status !== 'current' || !canonical) return errors;
  const headerCount = meta.result?.match(/JS ([\d,]+) pass/);
  if (headerCount && parseCount(headerCount[1]) !== canonical) {
    errors.push(`${file}: current header result JS ${headerCount[1]} pass != canonical JS ${canonical} pass; sync the count or relabel the doc historical with a dated reason`);
  }
  const first = [...text.matchAll(JS_HEADLINE_RE)][0];
  if (first && (parseCount(first[1]) !== canonical || parseCount(first[2]) !== 0
      || (canonicalSkipped != null && parseCount(first[3]) !== canonicalSkipped))) {
    errors.push(`${file}: current first JS headline "${first[0].replace(/\s+/g, ' ')}" != canonical JS ${canonical} pass / 0 fail${canonicalSkipped != null ? ` / ${canonicalSkipped} skipped` : ''}; sync it or label that section historical above the headline`);
  }
  // Evidence-sync audit (26 Dec 2026): a bulk count update rewrote
  // JS 489 -> 513 in 22 current docs but left "anchor a07e01d"
  // (the JS 489 product commit) beside it, and this gate stayed
  // green because it never compared the cited anchor. A current
  // doc's header result is a current claim: any anchor it cites
  // must be the product anchor. Dated evidence records cite their
  // run commit in the header `commit:` field instead and make no
  // anchor claim in `result:`.
  if (anchorSha) {
    for (const m of String(meta.result ?? '').matchAll(/anchor\s+`?([0-9a-f]{7,40})`?/gi)) {
      if (!anchorSha.startsWith(m[1])) {
        errors.push(`${file}: current header result cites anchor ${m[1]} != product anchor ${anchorSha.slice(0, 7)}; re-sync the doc to the anchor or relabel it historical with a dated reason`);
      }
    }
    // Body pairing: the canonical count attributed to a different
    // anchor on the same claim ("at anchor `a07e01d`: JS suite:
    // 513 pass") is drift even outside the header. Historical
    // pairings carry their stage count (!= canonical) and pass.
    const flat = text.replace(/\s+/g, ' ');
    const pairings = [
      ...[...flat.matchAll(/anchor\s+`?([0-9a-f]{7,40})`?[^.]{0,120}?JS(?: suite)?:?\s*\**([\d,]+) pass/gi)]
        .map((m) => ({ sha: m[1], count: parseCount(m[2]), text: m[0] })),
      ...[...flat.matchAll(/JS(?: suite)?:?\s*\**([\d,]+) pass[^.]{0,120}?anchor\s+`?([0-9a-f]{7,40})`?/gi)]
        .map((m) => ({ sha: m[2], count: parseCount(m[1]), text: m[0] })),
    ];
    for (const { sha, count, text: claim } of pairings) {
      if (count === canonical && sha && !anchorSha.startsWith(sha)
          && !/historical|superseded/i.test(claim)) {
        errors.push(`${file}: body attributes canonical JS ${canonical} pass to anchor ${sha} != product anchor ${anchorSha.slice(0, 7)}; re-sync or label that section historical`);
      }
    }
    // Body anchor claims (26 Dec 2026, SECURITY.md): the header was
    // re-synced to the product anchor while the body still said
    // "Current anchor `5529e69` adds ..." and JUDGE-BRIEFING said
    // "Anchor `5529e69`." — stale current claims the header/pairing
    // checks never saw. A current doc may cite older anchors only
    // as dated history, never as the current anchor or as a bare
    // standalone anchor statement.
    for (const m of flat.matchAll(/\bcurrent anchor\s+`?([0-9a-f]{7,40})`?/gi)) {
      if (!anchorSha.startsWith(m[1])) {
        errors.push(`${file}: body says current anchor ${m[1]} != product anchor ${anchorSha.slice(0, 7)}; re-sync the claim or label that checkpoint historical`);
      }
    }
    for (const m of flat.matchAll(/\bAnchor `([0-9a-f]{7,40})`\./g)) {
      if (!anchorSha.startsWith(m[1])) {
        errors.push(`${file}: body bare anchor statement "Anchor \`${m[1]}\`." != product anchor ${anchorSha.slice(0, 7)}; re-sync or label that checkpoint historical`);
      }
    }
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
  errors.push(...checkSemanticClaims(SYNC_JSON, JSON.stringify(doc),
    ['key-registry', 'burn', 'signing-auth', 'dual-horizon', 'two-vm',
     'honest-status', 'reviewer-package']));
  const currentCommit = doc.product?.currentCommit;
  if (!currentCommit || !anchor.sha.startsWith(currentCommit)) {
    errors.push(`${SYNC_JSON}: stale product.currentCommit ${currentCommit ?? '(missing)'} != anchor ${anchor.sha.slice(0, 7)}`);
  }
  // historicalStages is history: a "(current)" stage marker there
  // drifted to JS391/5529e69 while finalCommit moved on (26 Dec
  // 2026 audit). Current state lives in finalCommit/js-all above.
  if (/\(current\)/i.test(String(doc.testResults?.historicalStages ?? ''))) {
    errors.push(`${SYNC_JSON}: testResults.historicalStages must not mark a stage "(current)"; current anchor is ${anchor.sha.slice(0, 7)}`);
  }
  const honest = doc.honestStatus ?? {};
  if (honest.customerPilot !== 0) errors.push(`${SYNC_JSON}: honestStatus.customerPilot must be 0, got ${honest.customerPilot}`);
  if (honest.independentReviewer !== false) errors.push(`${SYNC_JSON}: honestStatus.independentReviewer must be false until a reviewer publishes`);
  if (honest.independentValidation !== false) errors.push(`${SYNC_JSON}: honestStatus.independentValidation must be false until a reviewer publishes`);
  if (honest.securityAudit !== false) errors.push(`${SYNC_JSON}: honestStatus.securityAudit must be false (no audit yet)`);
  if (honest.productionDeploymentProven !== false) errors.push(`${SYNC_JSON}: honestStatus.productionDeploymentProven must be false`);
  return errors;
}

// independent-validation/ package sync (25 Dec 2026 catch: its
// README/VALIDATION-PROTOCOL still promised 6 suites / 32 checks
// and the committed rivf-report.json still cited dfc7199 after the
// package grew to 10 suites / 67 checks at 59a1c82, gate green).
// Canonical suite/check counts come from the shipped adversarial
// files and the committed test-results summaries; the committed
// rivf report must cite the anchor, and the ephemeral-key limit
// must stay stated where a reviewer reads it.
// Living surfaces that state the adversarial suite/check counts as
// a current claim. Evidence-sync audit (26 Dec 2026): the package
// grew to 11 suites / 88 checks while these still said 10/10 / 79
// (or "ten adversarial suites"), gate green, because only the
// package README/VALIDATION-PROTOCOL were scanned. Dated snapshot
// reports are deliberately NOT in this list.
export const ADVERSARIAL_SURFACES = [
  'docs/INDEPENDENT-VALIDATION.md',
  'docs/REVIEWER-RESULT-TEMPLATE.md',
  'docs/BUIDL-DRAFT.md',
  'docs/DEMO-SCRIPT.md',
  'docs/EXTERNAL-REVIEW-PACKAGE.md',
  'docs/TOP5_TECHNICAL_REPORT.md',
  'docs/EVIDENCE-METRICS.json',
  'independent-validation/RIVF.md',
  'judge.html',
];

export function adversarialCounts(root) {
  const advDir = join(root, 'independent-validation', 'adversarial');
  if (!existsSync(advDir)) return null;
  const suites = readdirSync(advDir).filter((f) => f.endsWith('.test.py')).length;
  let checks = null;
  let blindTotal = null;
  try {
    const t = JSON.parse(readFileSync(
      join(root, 'independent-validation', 'reports', 'test-results.json'), 'utf8'));
    checks = (t.adversarial ?? []).reduce((sum, s) => {
      const m = String(s.summary ?? '').match(/(\d+)\/(\d+) PASS/);
      return sum + (m ? Number(m[2]) : 0);
    }, 0) || null;
    blindTotal = t.blindCases?.raw?.total ?? null;
  } catch { /* unreadable reports are reported by the package check */ }
  return { suites, checks, blindTotal };
}

export function checkIndependentValidationPackage(root, { anchor } = {}) {
  const errors = [];
  const base = join(root, 'independent-validation');
  const advDir = join(base, 'adversarial');
  if (!existsSync(advDir)) return ['independent-validation/adversarial: package missing'];
  const suites = readdirSync(advDir).filter((f) => f.endsWith('.test.py')).length;
  let checks = null;
  try {
    const t = JSON.parse(readFileSync(join(base, 'reports/test-results.json'), 'utf8'));
    if (t.adversarialTotal !== suites || t.adversarialPassed !== suites) {
      errors.push(`independent-validation/reports/test-results.json: adversarial ${t.adversarialPassed}/${t.adversarialTotal} != ${suites} shipped suites`);
    }
    checks = (t.adversarial ?? []).reduce((sum, s) => {
      const m = String(s.summary ?? '').match(/(\d+)\/(\d+) PASS/);
      return sum + (m ? Number(m[2]) : 0);
    }, 0);
    if (!checks) errors.push('independent-validation/reports/test-results.json: no adversarial check counts in summaries');
    // Raw blind result (26 Dec 2026): a summary line alone is not
    // reproducible evidence. The committed report must carry the
    // reviewer's exact seed string, derived seed, per-check raw
    // JSON and unedited stdout, all-pass and summary-consistent.
    const blind = t.blindCases ?? {};
    const raw = blind.raw;
    if (!raw || typeof raw.rawSeed !== 'string' || !raw.rawSeed
        || !Number.isInteger(raw.seed) || raw.passed !== raw.total
        || !Array.isArray(raw.checks) || raw.checks.length !== raw.total
        || raw.checks.some((c) => c.pass !== true)
        || typeof blind.output !== 'string' || !blind.output.includes(raw.rawSeed === String(raw.seed) ? `seed=${raw.seed}` : 'blind-cases')) {
      errors.push('independent-validation/reports/test-results.json: blindCases raw JSON missing/inconsistent (rawSeed, derived seed, per-check outcomes, unedited output required); re-run RIVF_SEED=<seed> ./verify.sh');
    } else if (!String(blind.summary ?? '').includes(`${raw.passed}/${raw.total} PASS`)) {
      errors.push(`independent-validation/reports/test-results.json: blindCases summary "${blind.summary}" != raw ${raw.passed}/${raw.total} PASS`);
    }
  } catch (e) {
    errors.push(`independent-validation/reports/test-results.json: unreadable (${e.message})`);
  }
  try {
    const r = JSON.parse(readFileSync(join(base, 'reports/rivf-report.json'), 'utf8'));
    // Package anchor: newest commit touching package code (not its
    // docs/reports, so committing a fresh report cannot stale
    // itself). The committed report must cite that commit.
    let pkgAnchor = null;
    try {
      pkgAnchor = execFileSync('git', ['-C', root, 'log', '-1', '--format=%H', '--',
        'independent-validation/verifier', 'independent-validation/adversarial',
        'independent-validation/blind', 'independent-validation/tools',
        'independent-validation/reproduce.sh'],
        { encoding: 'utf8' }).trim() || null;
    } catch { /* shallow/no git: fail closed below */ }
    if (!pkgAnchor) {
      errors.push('independent-validation/reports/rivf-report.json: cannot resolve package anchor commit (shallow clone?); failing closed');
    } else if (!r.commit || !pkgAnchor.startsWith(r.commit.slice(0, 7)) || !r.commit.startsWith(pkgAnchor.slice(0, 7))) {
      errors.push(`independent-validation/reports/rivf-report.json: stale commit ${String(r.commit ?? '(missing)').slice(0, 7)} != package anchor ${pkgAnchor.slice(0, 7)}; re-run ./reproduce.sh and commit the fresh report`);
    }
  } catch (e) {
    errors.push(`independent-validation/reports/rivf-report.json: unreadable (${e.message})`);
  }
  for (const rel of ['independent-validation/README.md',
                     'independent-validation/VALIDATION-PROTOCOL.md']) {
    const path = join(root, rel);
    if (!existsSync(path)) { errors.push(`${rel}: missing`); continue; }
    const text = readFileSync(path, 'utf8');
    for (const m of text.matchAll(/(\d+)\/(\d+) suites/g)) {
      if (Number(m[1]) !== suites || Number(m[2]) !== suites) {
        errors.push(`${rel}: stale adversarial claim "${m[0]}" != ${suites}/${suites} suites shipped`);
      }
    }
    if (!new RegExp(`${suites}/${suites} suites`).test(text)) {
      errors.push(`${rel}: must state current adversarial result ${suites}/${suites} suites`);
    }
    if (checks) {
      for (const m of text.matchAll(/(\d+) checks/g)) {
        if (Number(m[1]) !== checks) {
          errors.push(`${rel}: stale adversarial claim "${m[0]}" != ${checks} checks in committed test-results`);
        }
      }
      if (!new RegExp(`${checks} checks`).test(text)) {
        errors.push(`${rel}: must state current adversarial total ${checks} checks`);
      }
    }
  }
  for (const rel of ADVERSARIAL_SURFACES) {
    const path = join(root, rel);
    if (!existsSync(path)) continue; // fixture repos carry a subset
    const flat = readFileSync(path, 'utf8').replace(/\s+/g, ' ');
    const stale = (claim, want) =>
      errors.push(`${rel}: stale adversarial claim "${claim}" != ${want} (shipped package: ${suites} suites${checks ? `, ${checks} checks` : ''}); re-sync this living surface`);
    for (const m of flat.matchAll(/(\d+)\/(\d+) suites/g)) {
      if (Number(m[1]) !== suites || Number(m[2]) !== suites) stale(m[0], `${suites}/${suites} suites`);
    }
    for (const m of flat.matchAll(/adversarial (\d+)\/(\d+)(?!\d)(?!\s+suites)/gi)) {
      if (Number(m[1]) !== suites || Number(m[2]) !== suites) stale(m[0], `adversarial ${suites}/${suites}`);
    }
    for (const m of flat.matchAll(/(\d+) (?:attack |adversarial )?suites\s*(?:\/|\(|,)?\s*(\d+) checks/g)) {
      if (Number(m[1]) !== suites || (checks && Number(m[2]) !== checks)) {
        stale(m[0], `${suites} suites, ${checks} checks`);
      }
    }
    for (const m of flat.matchAll(/(\d+) (?:attack suites|adversarial suites|attack classes)/g)) {
      if (Number(m[1]) !== suites) stale(m[0], `${suites} suites/classes`);
    }
    for (const m of flat.matchAll(/adversarial suite \((\d+) classes\)/gi)) {
      if (Number(m[1]) !== suites) stale(m[0], `adversarial suite (${suites} classes)`);
    }
    if (/\bten adversarial suites\b/i.test(flat) && suites !== 10) {
      stale('ten adversarial suites', `${suites} adversarial suites`);
    }
    if (checks) {
      for (const m of flat.matchAll(/adversarial[^.]{0,80}?(\d+) checks/gi)) {
        if (Number(m[1]) !== checks) stale(m[0].slice(-40), `${checks} checks`);
      }
    }
  }
  const readme = existsSync(join(base, 'README.md'))
    ? readFileSync(join(base, 'README.md'), 'utf8') : '';
  if (!/ephemeral/i.test(readme) || !/does not prove identity/i.test(readme)
      || !/out-of-band/i.test(readme)) {
    errors.push('independent-validation/README.md: ephemeral-key limit missing (an ephemeral Ed25519 seal does not prove identity; the public key must be published/pinned out-of-band)');
  }
  return errors;
}

// Evidence freshness (26 Dec 2026): generated evidence must not
// predate the script that generates it. JUDGE-READY-9-RESULTS.json
// once carried a timestamp from before the crash/restart fix in
// scripts/judge-ready-9.mjs, so it did not prove the fixed script
// had ever been re-run. generatedAt must be >= the last commit
// touching the generator script; otherwise regenerate with
// `npm run judge:ready9 -- --write` and commit the fresh JSON.
export function checkJudgeReadyFreshness(jsonText, scriptCommitIso) {
  const errors = [];
  let data;
  try { data = JSON.parse(jsonText); }
  catch (e) { return [`docs/JUDGE-READY-9-RESULTS.json: invalid JSON (${e.message})`]; }
  const generatedAt = Date.parse(data.generatedAt ?? '');
  if (!Number.isFinite(generatedAt))
    errors.push('docs/JUDGE-READY-9-RESULTS.json: generatedAt missing/invalid; regenerate with npm run judge:ready9 -- --write');
  const scriptAt = Date.parse(scriptCommitIso ?? '');
  if (!Number.isFinite(scriptAt))
    errors.push('docs/JUDGE-READY-9-RESULTS.json: cannot determine last commit time of scripts/judge-ready-9.mjs (shallow clone?); failing closed');
  if (Number.isFinite(generatedAt) && Number.isFinite(scriptAt) && generatedAt < scriptAt)
    errors.push(`docs/JUDGE-READY-9-RESULTS.json: generatedAt ${data.generatedAt} predates scripts/judge-ready-9.mjs last change ${scriptCommitIso}; stale evidence does not prove the current script ran — regenerate with npm run judge:ready9 -- --write`);
  if (data.pass !== true)
    errors.push('docs/JUDGE-READY-9-RESULTS.json: pass is not true');
  return errors;
}


// Truth-audit surfaces (26 Dec 2026): documents that duplicate the
// signing/burn scope claim must carry the exact A/B/C form, and
// living no-header documents + evidence JSON are scanned for the
// same contradictions as the sync set. Historical snapshots are
// exempt (labelled, dated); current documents are not.
export const TRUTH_DOCS = [
  { file: 'README.md', required: ['abc-scope', 'strict-default'] },
  { file: 'SECURITY.md', required: ['abc-scope', 'strict-default'] },
  { file: 'CLAIMS.md', required: ['abc-scope'] },
  { file: 'docs/INDEPENDENT-VALIDATION.md', required: ['abc-scope'] },
  { file: 'docs/JUDGE-BRIEFING.md', required: ['abc-scope'] },
  { file: 'docs/TOP5_TECHNICAL_REPORT.md', required: ['abc-scope'] },
  { file: 'docs/BUIDL-DRAFT.md', required: ['abc-scope'] },
  { file: 'docs/DEMO-SCRIPT.md', required: ['abc-scope'] },
  { file: 'docs/MULTI-HOST-SECURITY-BOUNDARY.md', required: ['abc-scope'] },
  { file: 'docs/FINAL-READINESS-AUDIT.md', required: ['abc-scope'] },
  { file: 'docs/DISTRIBUTED-RELIABILITY.md', required: ['abc-scope'] },
  { file: 'docs/INTERFACES.md', required: ['abc-scope'] },
  { file: 'docs/SECURITY-VALIDATION.md', required: ['abc-scope'] },
  { file: 'docs/SECURITY-GAP-ANALYSIS.md', required: ['abc-scope', 'strict-default'] },
  { file: 'ARCHITECTURE.md', required: ['abc-scope'] },
  { file: 'LIMITATIONS.md', required: ['abc-scope'] },
  { file: 'THREAT-MODEL.md', required: ['abc-scope'] },
  { file: 'docs/SECURITY_MODEL.md', required: ['abc-scope'] },
  { file: 'docs/SECURITY-MODEL.md', required: ['abc-scope'] },
];
export const TRUTH_JSON = [
  'docs/DISTRIBUTED-RELIABILITY.json',
  'docs/VALIDATION-RESULTS.json',
  'docs/EVIDENCE-METRICS.json',
];
export const LIVING_NO_HEADER = [
  'ARCHITECTURE.md', 'DEPLOYMENT.md', 'LIMITATIONS.md',
  'THREAT-MODEL.md', 'PRAESIDIUM-ENGINEERING-AUDIT.md',
  'independent-validation/README.md',
  'independent-validation/RIVF.md',
  'independent-validation/THREAT-MODEL.md',
  'independent-validation/VALIDATION-PROTOCOL.md',
];

export function checkTruthSurfaces(root) {
  const results = [];
  const seen = new Set();
  for (const { file, required } of TRUTH_DOCS) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    seen.add(file);
    const errors = checkSemanticClaims(file, readFileSync(path, 'utf8'),
      required, TRUTH_CLAIM_IDS);
    results.push({ file, outcome: errors.length ? 'fail' : 'pass', errors, via: 'truth' });
  }
  for (const file of [...LIVING_NO_HEADER, ...TRUTH_JSON]) {
    if (seen.has(file)) continue;
    const path = join(root, file);
    if (!existsSync(path)) continue;
    seen.add(file);
    const errors = checkSemanticClaims(file, readFileSync(path, 'utf8'),
      [], TRUTH_CLAIM_IDS);
    results.push({ file, outcome: errors.length ? 'fail' : 'pass', errors, via: 'truth' });
  }
  // V2: scan EVERY current documentation file, not only the sync
  // set — any .md in the tree whose header says status: current,
  // plus living no-header docs already listed above. Historical
  // snapshots (status: historical) stay exempt as labelled.
  const walk = (dir, rel) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); }
    catch { return; }
    for (const e of entries) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), childRel);
      else if (e.name.endsWith('.md') && !seen.has(childRel)) {
        const text = readFileSync(join(dir, e.name), 'utf8');
        const parsed = parseHeader(text);
        if (parsed?.meta?.status !== 'current') continue;
        seen.add(childRel);
        const errors = checkSemanticClaims(childRel, text, [], TRUTH_CLAIM_IDS);
        results.push({ file: childRel, outcome: errors.length ? 'fail' : 'pass', errors, via: 'truth-all-current' });
      }
    }
  };
  walk(root, '');
  return results;
}

export function runSyncChecks(root, { anchor, syncDocs = SYNC_DOCS } = {}) {
  const resolvedAnchor = anchor ?? gitAnchor(root);
  if (!resolvedAnchor) {
    return [{ file: '(sync)', outcome: 'fail', errors: ['sync check: no anchor product commit reachable from HEAD (shallow clone? fetch-depth: 0 required); failing closed'] }];
  }
  const { count: canonical, skipped: canonicalSkipped, errors: canonicalErrors } = canonicalJsCount(root, resolvedAnchor);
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
      { anchor: resolvedAnchor, canonical, canonicalSkipped });
    results.push({ file: spec.file, outcome: errors.length ? 'fail' : 'pass', errors, via: 'sync' });
  }
  const jsonPath = join(root, SYNC_JSON);
  if (existsSync(jsonPath)) {
    const errors = checkSyncJson(readFileSync(jsonPath, 'utf8'),
      { anchor: resolvedAnchor, canonical });
    results.push({ file: SYNC_JSON, outcome: errors.length ? 'fail' : 'pass', errors, via: 'sync' });
  }
  // Authoritative generated metrics (docs/EVIDENCE-METRICS.json,
  // scripts/evidence-metrics.mjs): when present it must cite the
  // anchor and the canonical JS count, so headline numbers have one
  // generated source instead of hand-copied drift.
  const metricsPath = join(root, 'docs/EVIDENCE-METRICS.json');
  if (existsSync(metricsPath)) {
    const errors = [];
    let metrics;
    try { metrics = JSON.parse(readFileSync(metricsPath, 'utf8')); }
    catch (e) { errors.push(`docs/EVIDENCE-METRICS.json: invalid JSON (${e.message})`); }
    if (metrics) {
      if (!metrics.anchorCommit || !resolvedAnchor.sha.startsWith(metrics.anchorCommit))
        errors.push(`docs/EVIDENCE-METRICS.json: stale anchorCommit ${metrics.anchorCommit ?? '(missing)'} != anchor ${resolvedAnchor.sha.slice(0, 7)}; regenerate with node scripts/evidence-metrics.mjs --anchor ${resolvedAnchor.sha.slice(0, 7)}`);
      const jsPass = metrics.categories?.unitAndIntegration?.jsSuite?.pass;
      if (jsPass !== canonical)
        errors.push(`docs/EVIDENCE-METRICS.json: jsSuite.pass ${jsPass ?? '(missing)'} != canonical JS ${canonical}`);
      if (metrics.pilot !== 0 || metrics.independentReviewer !== 0)
        errors.push('docs/EVIDENCE-METRICS.json: pilot/independentReviewer must stay 0 until real validation exists');
      const adv = adversarialCounts(root);
      const advClaim = metrics.categories?.simulation?.adversarialSuites;
      if (adv?.suites && adv?.checks
          && advClaim !== `${adv.suites}/${adv.suites} suites, ${adv.checks} checks (independent-validation/)`)
        errors.push(`docs/EVIDENCE-METRICS.json: adversarialSuites "${advClaim}" != derived ${adv.suites}/${adv.suites} suites, ${adv.checks} checks; regenerate with node scripts/evidence-metrics.mjs --anchor ${resolvedAnchor.sha.slice(0, 7)}`);
      const blindClaim = String(metrics.categories?.simulation?.blindCases ?? '');
      if (adv?.blindTotal && !blindClaim.startsWith(`${adv.blindTotal}/${adv.blindTotal} per seed`))
        errors.push(`docs/EVIDENCE-METRICS.json: blindCases "${blindClaim}" != derived ${adv.blindTotal}/${adv.blindTotal} per seed; regenerate metrics`);
    }
    results.push({ file: 'docs/EVIDENCE-METRICS.json', outcome: errors.length ? 'fail' : 'pass', errors, via: 'sync' });
  }
  const judgeReadyPath = join(root, 'docs/JUDGE-READY-9-RESULTS.json');
  if (existsSync(judgeReadyPath)) {
    let scriptCommitIso = null;
    try {
      scriptCommitIso = execFileSync('git',
        ['log', '-1', '--format=%cI', '--', 'scripts/judge-ready-9.mjs'],
        { cwd: root, encoding: 'utf8' }).trim() || null;
    } catch { scriptCommitIso = null; }
    const errors = checkJudgeReadyFreshness(
      readFileSync(judgeReadyPath, 'utf8'), scriptCommitIso);
    results.push({ file: 'docs/JUDGE-READY-9-RESULTS.json',
      outcome: errors.length ? 'fail' : 'pass', errors, via: 'sync' });
  }
  if (process.env.PRAESIDIUM_JS_RESULT_FILE) {
    let errors = [];
    try {
      const result = JSON.parse(readFileSync(
        process.env.PRAESIDIUM_JS_RESULT_FILE, 'utf8'));
      errors = checkRealSuiteCount(result, { canonical, canonicalSkipped });
    } catch (e) {
      errors = [`PRAESIDIUM_JS_RESULT_FILE unreadable: ${e.message}`];
    }
    results.push({ file: '(real-js-suite-count)', outcome: errors.length ? 'fail' : 'pass', errors, via: 'sync' });
  }
  const ivErrors = checkIndependentValidationPackage(root, { anchor: resolvedAnchor });
  results.push({ file: 'independent-validation/', outcome: ivErrors.length ? 'fail' : 'pass', errors: ivErrors, via: 'sync' });
  // Evidence provenance manifest (26 Dec 2026): catalogued artifacts
  // must hash-match docs/EVIDENCE-MANIFEST.json with a classification
  // from the closed vocabulary; INDEPENDENT is forbidden while
  // reviewer is 0. A changed artifact without manifest regeneration
  // is stale evidence and fails this gate (CI included).
  const manifestPath = join(root, MANIFEST_REL);
  if (existsSync(manifestPath)) {
    let errors = [];
    try { errors = verifyManifest(root, JSON.parse(readFileSync(manifestPath, 'utf8'))); }
    catch (e) { errors = [`${MANIFEST_REL}: unreadable (${e.message})`]; }
    results.push({ file: MANIFEST_REL, outcome: errors.length ? 'fail' : 'pass', errors, via: 'sync' });
  }
  results.push(...checkTruthSurfaces(root));
  return results;
}

export function runGate({ root, now = new Date(), maxAgeDays = 30, isAncestor, exemptions = HISTORICAL_EXEMPTIONS, anchor, syncDocs = SYNC_DOCS } = {}) {
  const ancestor = isAncestor ?? gitIsAncestor(root);
  const resolvedAnchor = anchor ?? gitAnchor(root);
  const canonicalInfo = resolvedAnchor ? canonicalJsCount(root, resolvedAnchor) : { count: null, skipped: null };
  const canonical = canonicalInfo.count;
  const results = [];
  for (const rel of collectReports(root)) {
    const path = join(root, rel);
    if (!existsSync(path)) {
      results.push({ file: rel, outcome: 'fail', errors: [`${rel}: listed report does not exist`] });
      continue;
    }
    const parsed = parseHeader(readFileSync(path, 'utf8'));
    if (parsed) {
      const text = readFileSync(path, 'utf8');
      const errors = [...parsed.errors.map((e) => `${rel}: ${e}`),
        ...checkReport(rel, parsed.meta, { now, maxAgeDays, isAncestor: ancestor }),
        ...checkCurrentDocCounts(rel, parsed.meta, text, canonical, resolvedAnchor?.sha, canonicalInfo.skipped),
        ...(parsed.meta.status === 'current' && !SYNC_DOCS.some((s) => s.file === rel)
          ? checkSemanticClaims(rel, text, [], TRUTH_CLAIM_IDS) : [])];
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
      for (const e of sync.errors) if (!existing.errors.includes(e)) existing.errors.push(e);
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

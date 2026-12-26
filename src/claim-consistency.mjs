// Claim consistency — cross-document honesty gate.
//
// The repo states its limits in many places (README, CLAIMS,
// TEST-RESULTS, competitive docs). Numbers drifted before: README
// quoted an older JS pass count while TEST-RESULTS and the V2 report
// quoted newer ones, and CLAIMS lacked the V2 surfaces entirely.
// This checker makes drift a failing test instead of a review catch:
//   * every checked document must carry the honest limits
//     (pilot 0 / no independent reviewer / not production-ready),
//     in negated form — a bare positive claim fails;
//   * the headline JS pass count must be IDENTICAL in README,
//     CLAIMS and TEST-RESULTS (one canonical marker line each);
//   * forbidden upgrades fail anywhere: "production-ready" without
//     negation, "audited" as a positive claim, pilot/reviewer/traction
//     claimed above zero, digest seal called a signature.
// Pure function over {path: text}; the test feeds it the real files
// and mutated fixtures.
export const CLAIM_DOCS = Object.freeze([
  'README.md', 'CLAIMS.md', 'TEST-RESULTS.md',
  'docs/COMPETITIVE-DIFFERENTIATION-V2.md',
]);
// Canonical headline marker, e.g. `JS suite: 260 pass / 0 fail / 16 skipped`.
export const JS_HEADLINE_RE =
  /JS suite: (\d+) pass \/ (\d+) fail \/ (\d+) skipped/;

const REQUIRED_LIMITS = [
  { name: 'pilot-zero', re: /pilot\s+(?:is\s+)?(?:0|zero)/i },
  { name: 'no-independent-reviewer',
    re: /no independent reviewer|independent reviewer (?:is )?0|reviewer 0/i },
  { name: 'not-production-ready', re: /not\s+production-ready/i },
];
const FORBIDDEN = [
  { name: 'production-ready-positive',
    re: /(?<!not )(?<!never )production-ready/i },
  { name: 'security-audit-positive',
    re: /(?<!no )(?<!not )(?<!never )(?:security[- ]audited|independently audited|has been audited|is audited)\b/i },
  { name: 'pilot-positive', re: /pilot (?:is )?[1-9]\d*/i },
  { name: 'digest-seal-is-signature',
    re: /digest seal is (?:a )?signature(?!-not)/i },
];

export function checkClaimConsistency(docs) {
  const errors = [];
  if (!docs || typeof docs !== 'object' || Array.isArray(docs))
    return { ok: false, errors: ['docs must be an object {path: text}'],
      headlines: {} };
  for (const path of CLAIM_DOCS) {
    const text = docs[path];
    if (typeof text !== 'string' || !text.length) {
      errors.push(`${path}: missing or empty`);
      continue;
    }
    for (const { name, re } of REQUIRED_LIMITS)
      if (!re.test(text)) errors.push(`${path}: missing honest limit "${name}"`);
    // Strip negated forms first (incl. line-wrapped "not\nproduction-
    // ready") so only positive claims remain for the forbidden scan.
    const positive = text
      .replace(/\bnot\s+production-ready\b/gi, '')
      .replace(/\b(?:not|no|never)\s+(?:security[- ]audited|independently audited|audited)\b/gi, '');
    for (const { name, re } of FORBIDDEN)
      if (re.test(positive)) errors.push(`${path}: forbidden claim "${name}"`);
  }
  const headlines = {};
  for (const path of ['README.md', 'CLAIMS.md', 'TEST-RESULTS.md']) {
    const m = typeof docs[path] === 'string'
      ? JS_HEADLINE_RE.exec(docs[path]) : null;
    if (!m) errors.push(`${path}: missing canonical "JS suite: N pass / N fail / N skipped" headline`);
    else headlines[path] = { pass: Number(m[1]), fail: Number(m[2]),
      skipped: Number(m[3]) };
  }
  const values = Object.values(headlines);
  if (values.length > 1
      && values.some(v => JSON.stringify(v) !== JSON.stringify(values[0])))
    errors.push(`JS headline drift across docs: ${JSON.stringify(headlines)}`);
  if (values.length && values[0].fail !== 0)
    errors.push(`JS headline reports ${values[0].fail} failing tests; fix tests or state the failure plainly elsewhere`);
  return { ok: errors.length === 0, errors, headlines };
}

// ------------------------------------------------------------------
// Concept-level claim checking (26 Dec 2026, semantic gate V3).
// The curated phrase registry cannot catch paraphrases. This layer
// normalizes synonyms to canonical concepts (one machine/server/
// node/box -> single-host; several machines -> multi-host; on-disk/
// local file -> file; shared database/db-backed -> postgres;
// process-local -> in-process; highly available -> production HA)
// and then judges SUBJECT + SCOPE assertions generically, clause by
// clause. It is still rule-based — not NLP, not a formal proof that
// every conceivable contradictory sentence is caught — but a
// contradiction no longer escapes merely by rewording, and the
// mutation fixtures in test/semantic-concept-gate.test.mjs generate
// paraphrase variants programmatically to keep it honest.
const SYNONYMS = [
  [/\b(?:one|a single|single|the same)\s+(?:machine|server|node|box|computer|instance)\b/gi, ' single-host '],
  [/\b(?:multiple|several|many|different|separate)\s+(?:machines|servers|nodes|boxes|computers|instances|hosts)\b/gi, ' multi-host '],
  [/\bacross\s+(?:machines|servers|nodes|instances|hosts|boxes|computers)\b/gi, ' across hosts '],
  [/\bon[- ]disk\b|\blocal file\b|\bfile on disk\b/gi, ' file '],
  [/\bshared database\b|\bdatabase[- ]backed\b|\bdb[- ]backed\b|\bpostgres(?:ql)?\b/gi, ' postgres '],
  [/\bprocess[- ]local\b|\bwithin (?:one|a single) process\b|\bin memory\b/gi, ' in-process '],
  [/\bhighly available\b|\bhigh availability\b/gi, ' production ha '],
  [/\bduplicate[- ]signing burn\b|\bsigning burn\b/gi, ' burn '],
  [/\bsigning authorization\b|\bsigned authorization\b|\bauthorization registry\b/gi, ' authorization '],
  [/\bapproval replay\b/gi, ' authorization '],
];
export function normalizeClaimConcepts(text) {
  let t = ` ${String(text)
    .replace(/postgre ?sql/gi, ' postgres ')
    .replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
    .replace(/[-_/]+/g, ' ')} `;
  for (const [re, rep] of SYNONYMS) t = t.replace(re, rep);
  return t.replace(/[-_/]+/g, ' ').replace(/\s+/g, ' ');
}
const NEGATED = /\b(?:not|never|no|without|false|isn't|is not|does not|do not|cannot|refused|refuses)\b/;
const HISTORICAL = /\b(?:historical|previously|superseded|dated snapshot|at that stage|before the anchor)\b/;

/** Concept contradictions in one document text. Returns error
 *  strings; empty = no contradiction detected by this layer. */
export function checkConceptClaims(name, text) {
  const errors = [];
  const clauses = String(text).replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+|;|\|/)
    // JSON evidence blobs have no sentence punctuation: split
    // over-long clauses on commas so unrelated fields in one blob
    // are not judged as one assertion.
    .flatMap(c => c.length > 240 ? c.split(',') : [c]);
  for (const raw of clauses) {
    if (HISTORICAL.test(raw.toLowerCase())) continue;
    // Meta clauses describing the checker/fixtures themselves
    // ("forbidden forms: ...", "fixture: PostgreSQL-burn-as-file-
    // only") quote contradictions; they do not assert them.
    if (/\b(?:forbidden|fixture|checker|gate detects|contradiction|misdescribed|ceiling without|corrected|correction)\b/i
        .test(raw)) continue;
    const c = normalizeClaimConcepts(raw);
    const neg = NEGATED.test(c);
    const has = (...words) => words.some(w =>
      new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(c));
    const flag = (id, why) => errors.push(
      `${name}: concept contradiction [${id}] "${raw.trim().slice(0, 160)}" — ${why}`);
    // PostgreSQL form described as one-host/file-only.
    if (has('postgres') && has('authorization', 'burn', 'registry', 'guard')
        && has('single host', 'one host', 'file only', 'not multi host')
        && !has('file backed', 'file registry', 'file burn',
          'across hosts', 'simulation', 'multi client', 'sqlite'))
      flag('postgres-as-single-host',
        'PostgreSQL-shared form is shared across hosts using the same database');
    // File form described as multi-host.
    if (has('file') && has('authorization', 'burn', 'registry')
        && has('multi host', 'across hosts') && !neg
        && !has('postgres'))
      flag('file-as-multi-host',
        'file form is cross-process on one host/shared filesystem, not multi-host');
    // Unqualified ceiling: authorization/burn capped at one host
    // without naming file (B) or postgres (C) form in the clause.
    if (has('authorization', 'burn')
        && has('single host', 'one host')
        && has('not multi host', 'only', 'ceiling', 'confined', 'limited')
        && !has('file', 'postgres', 'unsigned', 'in process'))
      flag('unqualified-ceiling',
        'state the A/B/C form; the file ceiling is not the product ceiling');
    // In-process form described as shared.
    if (has('in process') && has('authorization', 'burn')
        && has('multi host', 'across hosts', 'cross process') && !neg
        && !has('file', 'postgres'))
      flag('in-process-as-shared',
        'in-memory unsigned form is single-process only');
    // Production HA / failover proven, any wording.
    if (has('production ha', 'failover')
        && has('proven', 'ready', 'guaranteed', 'battle tested')
        && !neg)
      flag('production-ha-claim',
        'production HA is not proven; shared PostgreSQL is not HA proof');
    // Strict automatic / default strict (outside explicit env opt-in).
    if (has('strict') && has('automatic', 'by default', 'default is strict')
        && !neg && !c.includes('praesidium strict default'))
      flag('strict-automatic',
        'strict mode is opt-in; unconfigured default is permissive single-operator (warned), production/multi-operator must configure strict + PostgreSQL explicitly');
    // Market validation upgrades, paraphrased.
    if (has('pilot', 'pilots', 'customer', 'customers', 'operator', 'operators')
        && has('onboarded', 'are using', 'in production use', 'signed up and paying', 'paying customer')
        && !neg && !has('pilot 0', 'pilot is 0', 'zero'))
      flag('market-adoption-claim',
        'pilot 0; no adoption may be claimed without external evidence');
    if (has('audited by', 'audit completed', 'audit passed', 'externally reviewed and approved')
        && !neg)
      flag('audit-claim', 'no security audit exists');
    if (has('willingness to pay', 'wtp')
        && has('measured at', 'is $', 'validated at', 'operators will pay')
        && !neg && !has('not measured', 'unmeasured', 'unknown'))
      flag('wtp-claim', 'willingness-to-pay is not measured');
  }
  return errors;
}

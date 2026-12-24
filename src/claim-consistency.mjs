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

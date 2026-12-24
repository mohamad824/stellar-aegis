#!/usr/bin/env node
// Mutation testing for the critical safety modules (Top-5 Elite V2).
//
// Each mutation is a real, anchored source edit (invert a comparison,
// delete a gate, loosen UNKNOWN, ...) applied to a THROWAWAY COPY of
// the repo in a temp directory — the working tree is never touched.
// The related test subset is run against the mutated copy:
//   killed   = at least one test fails (the suite detects the defect)
//   survived = all tests still pass (a finding: the suite is blind
//              to that defect; fix the tests, do not lower the bar)
// A baseline run of every test subset on the unmutated copy must pass
// first, otherwise the score would be meaningless and we abort.
//
// Usage: node scripts/mutation-test.mjs [--json] [--only id,id]
//        [--list] [--timeout-ms n] [--keep-temp]
// Exit: 0 every mutation killed · 1 at least one survived ·
//       2 harness/baseline/anchor error.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync,
  symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const IV = 'test/independent-verifier.test.mjs';
const SETTLE = ['test/top5-final-hardening.test.mjs', 'test/aegis.test.mjs', IV];
const GUARD = ['test/aegis.test.mjs', 'test/top5-final-hardening.test.mjs',
  'test/roadmap.test.mjs', IV];
const STATES = ['test/signing-and-recovery-states.test.mjs',
  'test/top5-adversarial.test.mjs', IV];
const EVIDENCE = ['test/verifier.test.mjs', 'test/final-hardening.test.mjs', IV];
const V2 = ['test/distributed2-outcomes-stages.test.mjs',
  'test/negative-auth.test.mjs'];

export const MUTATIONS = [
  { id: 'settle-amount-invert', file: 'src/engines/settlement-evidence.mjs',
    find: 'parseStroops(op.amount) === wantStroops',
    replace: 'parseStroops(op.amount) !== wantStroops',
    description: 'invert the settlement amount comparison (wrong amount settles)',
    tests: SETTLE },
  { id: 'settle-successful-gate-removed', file: 'src/engines/settlement-evidence.mjs',
    find: 'if (evidence.successful !== true)', replace: 'if (false)',
    description: 'delete the successful-transaction gate (failed tx settles)',
    tests: SETTLE },
  { id: 'settle-freshness-invert', file: 'src/engines/settlement-evidence.mjs',
    find: 'if (nowMs - evidence.fetchedAtMs > maxEvidenceAgeMs)',
    replace: 'if (nowMs - evidence.fetchedAtMs < maxEvidenceAgeMs)',
    description: 'invert evidence freshness (stale evidence settles, fresh rejected)',
    tests: SETTLE },
  { id: 'settle-bound-index-ignored', file: 'src/engines/settlement-evidence.mjs',
    find: 'const index = boundIndex ?? claimedIndex;',
    replace: 'const index = claimedIndex;',
    description: 'ignore the reservation-bound operation index',
    tests: SETTLE },
  { id: 'settle-completeness-gate-removed', file: 'src/engines/settlement-evidence.mjs',
    find: 'if (evidence.operationsComplete !== true || !Array.isArray(evidence.operations))',
    replace: 'if (!Array.isArray(evidence.operations))',
    description: 'accept partial operation lists as settlement proof',
    tests: SETTLE },
  { id: 'guard-duplicate-check-removed', file: 'src/engines/guard.mjs',
    find: 'if (!e) return { key, digest: key, fingerprint, allowed: true',
    replace: 'if (true) return { key, digest: key, fingerprint, allowed: true',
    description: 'delete the duplicate-reservation block (same idempotency key reserves twice)',
    tests: GUARD },
  { id: 'guard-zero-amount-allowed', file: 'src/engines/guard.mjs',
    find: '&& stroops > 0n', replace: '&& stroops >= 0n',
    description: 'allow zero-amount payouts as well-formed',
    tests: GUARD },
  { id: 'guard-expiry-boundary', file: 'src/engines/guard.mjs',
    find: 'Date.parse(e.expiresAt) <= now', replace: 'Date.parse(e.expiresAt) < now',
    description: 'reservation still blocks at its exact expiry instant',
    tests: GUARD },
  { id: 'guard-evidence-reuse-allowed', file: 'src/engines/guard.mjs',
    find: "if (other) return { outcome: 'reused', record: e, other };",
    replace: "if (false) return { outcome: 'reused', record: e, other };",
    description: 'one ledger operation settles two reservations',
    tests: GUARD },
  { id: 'submission-confirm-gate-removed', file: 'src/engines/submission-state.mjs',
    find: "if (c.state !== 'CONFIRMED')", replace: 'if (false)',
    description: 'tracker confirms without the classifier reaching CONFIRMED',
    tests: STATES },
  { id: 'submission-unknown-loosened', file: 'src/engines/submission-state.mjs',
    find: "return verdict('UNKNOWN',\n      'ledger lookup errored/timed out after submission",
    replace: "return verdict('CONFIRMED',\n      'ledger lookup errored/timed out after submission",
    description: 'lookup error after submission classified CONFIRMED instead of UNKNOWN',
    tests: STATES },
  { id: 'recovery-confirmed-gate-removed', file: 'src/recovery-machine.mjs',
    find: "if (to === 'CONFIRMED' && evidence.ledgerProven !== true)",
    replace: 'if (false)',
    description: 'recovery reaches CONFIRMED without ledger proof',
    tests: STATES },
  { id: 'recovery-reissue-limit-raised', file: 'src/recovery-machine.mjs',
    find: 'if (this.reissueCount >= 1)', replace: 'if (this.reissueCount >= 99)',
    description: 'reissue may be proposed repeatedly (duplicate prevention off)',
    tests: STATES },
  { id: 'chain-hash-check-removed', file: 'src/chain.mjs',
    find: 'if (e.hash !== chainEntryHash(e))', replace: 'if (false)',
    description: 'tampered chain entry hash no longer detected',
    tests: EVIDENCE },
  { id: 'chain-prevhash-check-removed', file: 'src/chain.mjs',
    find: 'if (e.prevHash !== wantPrev)', replace: 'if (false)',
    description: 'chain fork/reorder via prevHash no longer detected',
    tests: EVIDENCE },
  { id: 'receipt-digest-check-removed', file: 'src/evidence-receipt.mjs',
    find: '|| r.integrityDigest !== receiptDigest(r))', replace: '|| false)',
    description: 'forged/modified receipt digest accepted',
    tests: EVIDENCE },
  { id: 'receipt-verified-proven-invert', file: 'src/evidence-receipt.mjs',
    find: "|| r.ledgerVerificationResult !== 'proven'",
    replace: "|| r.ledgerVerificationResult === 'proven'",
    description: 'VERIFIED receipt gate inverted on ledger verification result',
    tests: EVIDENCE },
  { id: 'fencing-restore-resurrection-allowed',
    file: 'src/recovery-intelligence.mjs',
    find: 'if ((snapFenced[id] ?? 0) < token && snap.highestToken === this.highestToken)',
    replace: 'if (false)',
    description: 'equal-token restore may unfence a writer (resurrection)',
    tests: V2 },
  { id: 'duplicate-voter-blocker-removed',
    file: 'src/recovery-intelligence.mjs',
    find: 'if (duplicateIds.length)',
    replace: 'if (false)',
    description: 'duplicate node ids no longer block promotion',
    tests: V2 },
  { id: 'ambiguous-ledger-success-accepted',
    file: 'src/recovery-intelligence.mjs',
    find: 'const successful = ledgerPayments.filter(p => p?.successful === true);',
    replace: 'const successful = ledgerPayments.filter(p => p?.successful !== false);',
    description: 'missing success flag counts as settled',
    tests: V2 },
  { id: 'rest-empty-apikey-allowed', file: 'src/rest.mjs',
    find: '|| apiKey !== apiKey.trim())',
    replace: '&& false)',
    description: 'empty/whitespace apiKey no longer throws (auth silently off)',
    tests: V2 },
  { id: 'proof-stages-trust-upgraded', file: 'src/proof-network.mjs',
    find: "stage('trust-anchor', anchored ? 'PASS' : 'UNANCHORED', [],",
    replace: "stage('trust-anchor', 'PASS', [],",
    description: 'unanchored package reported as anchored/trusted',
    tests: V2 },
  { id: 'verifier-head-check-removed', file: 'src/verifier.mjs',
    find: 'if (doc.headDigest && doc.headDigest !== headHash)',
    replace: 'if (false)',
    description: 'bundle headDigest mismatch (truncation) no longer detected',
    tests: EVIDENCE },
];

const args = process.argv.slice(2);
// `node --test` discovers this file by its *-test.mjs name; it is a
// harness, not a test. Under the test runner with no CLI arguments,
// exit cleanly instead of recursively running the mutation suite.
if (process.env.NODE_TEST_CONTEXT && args.length === 0) process.exit(0);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const asJson = args.includes('--json');
const timeoutMs = Number(flag('--timeout-ms') ?? 180_000);
const only = flag('--only')?.split(',').filter(Boolean) ?? null;
const selected = only ? MUTATIONS.filter(m => only.includes(m.id)) : MUTATIONS;

if (args.includes('--list')) {
  for (const m of MUTATIONS) console.log(`${m.id}\t${m.file}\t${m.description}`);
  process.exit(0);
}
if (only && selected.length !== only.length) {
  console.error(`unknown mutation id(s): ${only.filter(id =>
    !MUTATIONS.some(m => m.id === id)).join(', ')}`);
  process.exit(2);
}

// Anchor sanity against the real tree before copying anything: every
// anchor must occur exactly once, or the mutation would be ambiguous.
for (const m of selected) {
  const source = readFileSync(join(ROOT, m.file), 'utf8');
  const occurrences = source.split(m.find).length - 1;
  if (occurrences !== 1) {
    console.error(`anchor error: ${m.id} occurs ${occurrences}x in ${m.file} (want 1)`);
    process.exit(2);
  }
}

const work = mkdtempSync(join(tmpdir(), 'aegis-mutation-'));
const COPY = ['src', 'test', 'bin', 'docs', 'scripts', 'demo',
  'test-vectors', 'types', 'package.json', 'index.html',
  'evidence.html', 'verify.html',
  // Claim-consistency test reads these from the repo root.
  'README.md', 'CLAIMS.md', 'TEST-RESULTS.md'];
try {
  for (const entry of COPY) {
    const from = join(ROOT, entry);
    if (existsSync(from)) cpSync(from, join(work, entry), { recursive: true });
  }
  const modules = join(ROOT, 'node_modules');
  if (existsSync(modules)) symlinkSync(modules, join(work, 'node_modules'), 'dir');

  const runTests = tests => {
    const started = Date.now();
    const r = spawnSync(process.execPath, ['--test', ...tests],
      { cwd: work, encoding: 'utf8', timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024 });
    const output = `${r.stdout || ''}\n${r.stderr || ''}`;
    const failing = [...output.matchAll(/^[✖✗] (.+)$/gm)]
      .map(m => m[1].replace(/\s*\(\d+(\.\d+)?ms\)\s*$/, '').trim());
    return { exitCode: r.status, timedOut: r.error?.code === 'ETIMEDOUT',
      durationMs: Date.now() - started,
      pass: Number(/# pass (\d+)|ℹ pass (\d+)/.exec(output)?.slice(1).find(Boolean) ?? NaN),
      fail: Number(/# fail (\d+)|ℹ fail (\d+)/.exec(output)?.slice(1).find(Boolean) ?? NaN),
      failingTests: [...new Set(failing)].slice(0, 5) };
  };

  // Baseline: each distinct subset must pass unmutated.
  const subsets = new Map();
  for (const m of selected) subsets.set(m.tests.join(' '), m.tests);
  for (const tests of subsets.values()) {
    const base = runTests(tests);
    if (base.exitCode !== 0) {
      console.error(`baseline FAILED for ${tests.join(' ')} `
        + `(exit ${base.exitCode}); mutation score would be meaningless, aborting.`);
      if (!asJson) console.error(base.failingTests.join('\n'));
      process.exit(2);
    }
    if (!asJson) console.log(`baseline ok: ${tests.join(' ')} `
      + `(${base.pass} pass, ${(base.durationMs / 1000).toFixed(1)}s)`);
  }

  const results = [];
  for (const m of selected) {
    const target = join(work, m.file);
    const original = readFileSync(target, 'utf8');
    let run;
    try {
      writeFileSync(target, original.replace(m.find, m.replace));
      run = runTests(m.tests);
    } finally {
      writeFileSync(target, original); // restore the copy, always
    }
    const killed = run.exitCode !== 0 && !run.timedOut;
    results.push({ id: m.id, file: m.file, description: m.description,
      status: run.timedOut ? 'timeout' : killed ? 'killed' : 'survived',
      tests: m.tests, durationMs: run.durationMs,
      failingTests: run.failingTests });
    if (!asJson) console.log(`${killed ? 'KILLED  ' : 'SURVIVED'} ${m.id}`
      + ` — ${m.description}`
      + (run.failingTests.length ? `\n         caught by: ${run.failingTests[0]}` : ''));
  }

  const killed = results.filter(r => r.status === 'killed').length;
  const survived = results.filter(r => r.status === 'survived');
  const score = results.length ? killed / results.length : 0;
  const summary = { total: results.length, killed,
    survived: survived.map(r => r.id),
    timeouts: results.filter(r => r.status === 'timeout').map(r => r.id),
    mutationScore: Number(score.toFixed(4)),
    mutationScorePercent: `${(score * 100).toFixed(1)}%`, results };
  if (asJson) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(`\nmutation score: ${killed}/${results.length} killed `
      + `= ${summary.mutationScorePercent}`);
    if (survived.length)
      console.log(`SURVIVORS (findings — tests are blind to these defects): `
        + survived.map(r => r.id).join(', '));
  }
  process.exit(survived.length || summary.timeouts.length ? 1 : 0);
} finally {
  if (!args.includes('--keep-temp')) rmSync(work, { recursive: true, force: true });
  else console.error(`temp copy kept at ${work}`);
}

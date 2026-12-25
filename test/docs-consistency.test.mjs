// Documentation Consistency Gate: fresh passes, stale rejected,
// historical exempt, bogus commit rejected. Fixtures are temp git
// repos so ancestry checks run against real git history.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT_REPORTS, checkReport, checkSyncDoc, isAnchorPath, parseHeader, runGate } from '../scripts/docs-consistency.mjs';

const NOW = new Date('2026-12-25T12:00:00Z');

function fixtureRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'docs-consistency-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'fixture');
  mkdirSync(join(root, 'docs'));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'scripts'));
  writeFileSync(join(root, 'src', 'seed.mjs'), 'export {};\n');
  writeFileSync(join(root, 'scripts', 'validate.mjs'),
    "// expect 10 pass / 0 fail\n");
  git('add', '.');
  // Anchor product commit: states the canonical JS count.
  git('commit', '-qm', 'seed product (JS 10)');
  const sha = git('rev-parse', 'HEAD');
  // Root reports the gate always expects; give them valid headers.
  for (const name of ROOT_REPORTS) {
    writeFileSync(join(root, name), header({ commit: sha }));
  }
  // Living sync docs must cite the anchor, state the canonical
  // count, keep pilot/reviewer limits, and (where they claim it)
  // state the cross-process one-host burn registry form.
  const burn = 'Duplicate-signing burn shared cross-process on one host / shared filesystem via the locked file registry; signing authorization remains in-process; not multi-host. Pilot 0, no independent reviewer.';
  const syncBody = (extra = '') => header({
    commit: sha, result: 'JS 10 pass / 0 fail / 0 skipped; pilot 0, independent reviewer 0',
  }) + `JS suite: 10 pass / 0 fail / 0 skipped. Pilot 0, no independent reviewer. ${extra}\n`;
  for (const name of ['TEST-RESULTS.md', 'DEMO.md']) {
    writeFileSync(join(root, name), syncBody());
  }
  for (const name of ['SECURITY.md', 'CLAIMS.md', 'README.md']) {
    writeFileSync(join(root, name), syncBody(burn));
  }
  writeFileSync(join(root, 'docs', 'INDEPENDENT-VALIDATION.md'), syncBody(burn));
  writeFileSync(join(root, 'docs', 'JUDGE-BRIEFING.md'), syncBody());
  writeFileSync(join(root, 'docs', 'REVIEWER-RESULT-TEMPLATE.md'), syncBody());
  writeFileSync(join(root, 'docs', 'INDEPENDENT-VALIDATION.json'), JSON.stringify({
    testResults: { finalCommit: sha.slice(0, 7),
      suites: [{ name: 'js-all', passed: 10 }] },
    limits: [burn],
  }));
  return { root, sha };
}

function header(over = {}) {
  const meta = {
    status: 'current',
    commit: 'abc1234',
    timestamp: '2026-12-25T00:00:00Z',
    reproduction: 'npm test',
    result: '10 pass / 0 fail',
    validation: 'operator-run',
    ...over,
  };
  const lines = Object.entries(meta)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${v}`);
  return `# Report\n\n<!-- docs-consistency: v1\n${lines.join('\n')}\n-->\n\nBody.\n`;
}

function gate(t, files) {
  const { root, sha } = fixtureRepo(t);
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(root, 'docs', name), text.replaceAll('__SHA__', sha));
  }
  return runGate({ root, now: NOW, exemptions: {} });
}

test('fresh current report passes', (t) => {
  const { summary, results } = gate(t, { 'FRESH-REPORT.md': header({ commit: '__SHA__' }) });
  assert.equal(summary.failed, 0, JSON.stringify(results));
  assert.equal(results.find((r) => r.file === 'docs/FRESH-REPORT.md').outcome, 'pass');
});

test('stale current report is rejected (age > threshold)', (t) => {
  const { summary, results } = gate(t, {
    'OLD-REPORT.md': header({ commit: '__SHA__', timestamp: '2026-10-01T00:00:00Z' }),
  });
  assert.equal(summary.failed, 1);
  assert.match(results.find((r) => r.file === 'docs/OLD-REPORT.md').errors.join(' '),
    /stale current report/);
});

test('historical report is exempt from age but needs a reason', (t) => {
  const ok = gate(t, {
    'DATED-REPORT.md': header({
      commit: '__SHA__', status: 'historical', timestamp: '2020-01-01',
      'historical-reason': 'dated snapshot kept as evidence',
    }),
  });
  assert.equal(ok.summary.failed, 0, JSON.stringify(ok.results));
  assert.equal(ok.results.find((r) => r.file === 'docs/DATED-REPORT.md').outcome, 'exempt');

  const noReason = gate(t, {
    'DATED-REPORT.md': header({
      commit: '__SHA__', status: 'historical', timestamp: '2020-01-01',
    }),
  });
  assert.equal(noReason.summary.failed, 1);
  assert.match(noReason.results.find((r) => r.file === 'docs/DATED-REPORT.md').errors.join(' '),
    /without historical-reason/);
});

test('commit that is not an ancestor of HEAD is rejected', (t) => {
  // Living-sync stale class (25 Dec 2026): header cites an older
  // ancestor while the body claims newer results, count drifted,
  // burn claim foregrounded as in-process. Ancestor-only checks
  // passed this; sync checks must not.
  const anchor = { sha: '4fbcdfab2c9649a2c89543bb2fa0021a38d25408', subject: 'product (JS 344)' };
  const stale = checkSyncDoc(
    { file: 'CLAIMS.md', countScope: 'all', burn: true },
    header({ commit: '3ebeb92', result: 'JS 336 pass / 0 fail; pilot 0, reviewer 0' })
      + 'JS suite: 336 pass / 0 fail / 18 skipped. Pilot 0, no independent reviewer. '
      + 'The duplicate-signing burn is in-process by default.\n',
    { anchor, canonical: 344 });
  assert.match(stale.join(' '), /stale sync metadata: header commit 3ebeb92 != anchor 4fbcdfa/);
  assert.match(stale.join(' '), /header result JS 336 pass != canonical JS 344/);
  assert.match(stale.join(' '), /stale JS headline/);
  assert.match(stale.join(' '), /stale burn claim/);
  const fresh = checkSyncDoc(
    { file: 'CLAIMS.md', countScope: 'all', burn: true },
    header({ commit: '4fbcdfa', result: 'JS 344 pass / 0 fail; pilot 0, reviewer 0' })
      + 'JS suite: 344 pass / 0 fail / 18 skipped. Pilot 0, no independent reviewer. '
      + 'Duplicate-signing burn shared cross-process on one host / shared filesystem '
      + 'via the locked file registry; signing authorization remains in-process; not multi-host.\n',
    { anchor, canonical: 344 });
  assert.deepEqual(fresh, []);
  // Docs-only and gate-tooling commits do not move the anchor;
  // product paths do. This is what lets a docs sync commit citing
  // the previous product commit stay green after HEAD moves.
  assert.equal(isAnchorPath('TEST-RESULTS.md'), false);
  assert.equal(isAnchorPath('docs/INDEPENDENT-VALIDATION.md'), false);
  assert.equal(isAnchorPath('scripts/docs-consistency.mjs'), false);
  assert.equal(isAnchorPath('test/docs-consistency.test.mjs'), false);
  assert.equal(isAnchorPath('src/operator-key-registry.mjs'), true);
  assert.equal(isAnchorPath('test/operator-key-rotation.test.mjs'), true);
  assert.equal(isAnchorPath('scripts/validate.mjs'), true);
  const { summary, results } = gate(t, {
    'BOGUS-REPORT.md': header({ commit: 'deadbee' }),
  });
  assert.equal(summary.failed, 1);
  assert.match(results.find((r) => r.file === 'docs/BOGUS-REPORT.md').errors.join(' '),
    /not an ancestor of HEAD/);
});

test('missing header and missing fields are rejected', (t) => {
  const { summary } = gate(t, {
    'NOHEADER-REPORT.md': '# Report\n\nNo metadata.\n',
    'PARTIAL-REPORT.md': header({ commit: '__SHA__', result: undefined }),
  });
  assert.equal(summary.failed, 2);
});

test('report-like document may not dodge with n/a; reference doc may', (t) => {
  const { summary, results } = gate(t, {
    'RUN-REPORT.md': header({ commit: '__SHA__', reproduction: 'n/a — not run' }),
    'INTERFACES.md': header({
      commit: '__SHA__',
      reproduction: 'n/a — living reference document',
      result: 'n/a — no measured result claimed',
    }),
  });
  assert.equal(results.find((r) => r.file === 'docs/RUN-REPORT.md').outcome, 'fail');
  assert.equal(results.find((r) => r.file === 'docs/INTERFACES.md').outcome, 'pass');
  assert.equal(summary.failed, 1);
});

test('exemption list entry is validated like a header', (t) => {
  const { root, sha } = fixtureRepo(t);
  writeFileSync(join(root, 'ARCHITECTURE-REVIEW.md'), '# Review\n\nNo header.\n');
  const exemptions = {
    'ARCHITECTURE-REVIEW.md': {
      status: 'historical', commit: sha, timestamp: '2020-01-01',
      reproduction: 'npm test', result: '10 pass / 0 fail',
      validation: 'operator-run',
      'historical-reason': 'dated snapshot',
    },
  };
  const ok = runGate({ root, now: NOW, exemptions });
  assert.equal(ok.results.find((r) => r.file === 'ARCHITECTURE-REVIEW.md').outcome, 'exempt');
  exemptions['ARCHITECTURE-REVIEW.md'].commit = 'deadbee';
  const bad = runGate({ root, now: NOW, exemptions });
  assert.equal(bad.results.find((r) => r.file === 'ARCHITECTURE-REVIEW.md').outcome, 'fail');
});

test('parseHeader rejects unknown/duplicate fields; checkReport rejects bad enums', () => {
  const parsed = parseHeader('# T\n\n<!-- docs-consistency: v1\nstatus: current\nstatus: current\nbogus: x\n-->\n');
  assert.match(parsed.errors.join(' '), /duplicate header field: status/);
  assert.match(parsed.errors.join(' '), /unknown header field: bogus/);
  const errors = checkReport('docs/X-REPORT.md', {
    status: 'fresh', commit: 'abc1234', timestamp: '2026-12-25',
    reproduction: 'npm test', result: 'ok result', validation: 'self-certified',
  }, { now: NOW, isAncestor: () => true });
  assert.match(errors.join(' '), /status must be/);
  assert.match(errors.join(' '), /validation must be/);
});

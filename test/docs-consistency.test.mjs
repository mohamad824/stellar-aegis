// Documentation Consistency Gate: fresh passes, stale rejected,
// historical exempt, bogus commit rejected. Fixtures are temp git
// repos so ancestry checks run against real git history.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkReport, parseHeader, runGate } from '../scripts/docs-consistency.mjs';

const NOW = new Date('2026-12-25T12:00:00Z');

function fixtureRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'docs-consistency-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'fixture');
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'seed.txt'), 'seed\n');
  git('add', '.');
  git('commit', '-qm', 'seed');
  const sha = git('rev-parse', 'HEAD');
  // Root reports the gate always expects; give them valid headers.
  for (const name of ['ARCHITECTURE-REVIEW.md', 'AUDIT-BASELINE.md',
    'COMPETITIVE-ADVANTAGE.md', 'COMPETITIVE-ANALYSIS.md',
    'SECURITY-GAP-ANALYSIS.md', 'TOP-5-READINESS-REPORT.md',
    'TEST-RESULTS.md']) {
    writeFileSync(join(root, name), header({ commit: sha }));
  }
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
  writeFileSync(join(root, 'TEST-RESULTS.md'), '# Test results\n\nNo header.\n');
  const exemptions = {
    'TEST-RESULTS.md': {
      status: 'historical', commit: sha, timestamp: '2020-01-01',
      reproduction: 'npm test', result: '10 pass / 0 fail',
      validation: 'operator-run',
      'historical-reason': 'dated snapshot',
    },
  };
  const ok = runGate({ root, now: NOW, exemptions });
  assert.equal(ok.results.find((r) => r.file === 'TEST-RESULTS.md').outcome, 'exempt');
  exemptions['TEST-RESULTS.md'].commit = 'deadbee';
  const bad = runGate({ root, now: NOW, exemptions });
  assert.equal(bad.results.find((r) => r.file === 'TEST-RESULTS.md').outcome, 'fail');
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

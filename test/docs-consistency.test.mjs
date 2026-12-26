// Documentation Consistency Gate: fresh passes, stale rejected,
// historical exempt, bogus commit rejected. Fixtures are temp git
// repos so ancestry checks run against real git history.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT_REPORTS, checkCurrentDocCounts, checkJudgeReadyFreshness, checkRealSuiteCount, checkReport, checkSemanticClaims, checkSyncDoc, checkSyncJson, isAnchorPath, parseHeader, runGate } from '../scripts/docs-consistency.mjs';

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
  mkdirSync(join(root, 'independent-validation', 'adversarial'), { recursive: true });
  writeFileSync(join(root, 'independent-validation', 'adversarial', 'x.test.py'), '# fixture\n');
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
  const burn = 'A. In-memory unsigned authorization is single-process only. B. File-backed signed authorization and the file burn registry are cross-process on one host/shared filesystem, not multi-host. C. PostgreSQL-backed signed authorization and the PostgreSQL burn registry are shared across hosts using the same PostgreSQL database; not proof of production HA. Duplicate-signing burn shared cross-process on one host / shared filesystem via the locked file registry, not multi-host; PostgreSQL burn registry shared across hosts sharing one PostgreSQL database; not production HA proof. Unsigned authorization is in-process only; file-backed signed authorization in the durable signing authorization registry (pinned authorizer key) consumable exactly once cross-process on one host/shared filesystem, not multi-host; PostgreSQL-backed signed authorization consumable exactly once across hosts sharing one PostgreSQL database; a serialized token alone never authorizes signing. Strict mode is opt-in, not automatic; the unconfigured default is permissive single-operator. Pilot 0, no independent reviewer.';
  // Canonical semantic claims (SEMANTIC_CLAIMS): every sync doc
  // fixture carries the shipped meaning, so the gate's required
  // patterns pass and only injected contradictions fail.
  const semantic = burn + ' Operator key rotation/revocation registry: append-only hash-chained, pinned registry admin key, proof of possession; operator-run ceremony drill with ephemeral keys run 25 Dec 2026, not a production ceremony. '
    + 'Dual-Horizon: two distinct-origin sources must agree exactly, disagreement is UNKNOWN/UNVERIFIED, no single-source fallback, corroborates the indexer view not consensus, mock sources in tests, live dual-source run recorded operator-run. '
    + 'Physical two-VM chaos run 51739053477 PASS 16/16; chassis/AZ anti-affinity not guaranteed; not a production multi-server deployment. '
    + 'Pilot 0, independent reviewer 0, no security audit, not production-ready. '
    + 'Reviewer package: npm run validate, judge:path 4/4 PASS, Rust 62 pass / 0 fail, docs/REVIEWER-RESULT-TEMPLATE.md publication checklist, validation-report.json.';
  const syncBody = (extra = '') => header({
    commit: sha, result: 'JS 10 pass / 0 fail / 0 skipped; pilot 0, independent reviewer 0',
  }) + `JS suite: 10 pass / 0 fail / 0 skipped. Pilot 0, no independent reviewer. ${semantic} ${extra}\n`;
  for (const name of ['TEST-RESULTS.md', 'DEMO.md']) {
    writeFileSync(join(root, name), syncBody());
  }
  for (const name of ['SECURITY.md', 'CLAIMS.md', 'README.md']) {
    writeFileSync(join(root, name), syncBody(burn));
  }
  writeFileSync(join(root, 'docs', 'INDEPENDENT-VALIDATION.md'), syncBody(burn));
  writeFileSync(join(root, 'docs', 'JUDGE-BRIEFING.md'), syncBody());
  writeFileSync(join(root, 'docs', 'TECHNICAL-REFERENCE.md'), syncBody(burn));
  writeFileSync(join(root, 'docs', 'REVIEWER-RESULT-TEMPLATE.md'), syncBody());
  writeFileSync(join(root, 'docs', 'TOP5_TECHNICAL_REPORT.md'), syncBody(burn));
  writeFileSync(join(root, 'docs', 'MARKET_FIT_REPORT.md'), syncBody());
  writeFileSync(join(root, 'docs', 'INDEPENDENT-VALIDATION.json'), JSON.stringify({
    product: { currentCommit: sha.slice(0, 7) },
    honestStatus: { customerPilot: 0, independentReviewer: false,
      independentValidation: false, securityAudit: false,
      productionDeploymentProven: false },
    testResults: { finalCommit: sha.slice(0, 7),
      suites: [{ name: 'js-all', passed: 10 }] },
    limits: [burn, semantic],
  }));
  // independent-validation package fixture: 1 suite / 2 checks,
  // report citing the package anchor (the seed commit), ephemeral
  // limit stated.
  mkdirSync(join(root, 'independent-validation', 'reports'), { recursive: true });
  writeFileSync(join(root, 'independent-validation', 'reports', 'test-results.json'),
    JSON.stringify({ adversarialPassed: 1, adversarialTotal: 1,
      adversarial: [{ summary: 'x: 2/2 PASS' }],
      blindCases: { exitCode: 0, summary: 'blind-cases seed=7: 2/2 PASS',
        raw: { rawSeed: 'fixture-seed', seed: 7, passed: 2, total: 2,
          checks: [{ label: 'a', pass: true }, { label: 'b', pass: true }] },
        output: 'blind-cases seed=7: 2/2 PASS' } }));
  writeFileSync(join(root, 'independent-validation', 'reports', 'rivf-report.json'),
    JSON.stringify({ commit: sha }));
  const ivDoc = 'adversarial 1/1 suites PASS (2 checks). An ephemeral Ed25519 seal does not prove identity; pin the public key out-of-band.\n';
  writeFileSync(join(root, 'independent-validation', 'README.md'), ivDoc);
  writeFileSync(join(root, 'independent-validation', 'VALIDATION-PROTOCOL.md'), ivDoc);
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
  // P0 count consistency: current docs outside SYNC_DOCS must state
  // the canonical count; historical docs keep their stage counts.
  assert.equal(checkCurrentDocCounts('docs/X.md', { status: 'current', result: 'JS 413 pass' }, 'JS suite: 413 pass / 0 fail / 18 skipped', 489).length, 2);
  assert.equal(checkCurrentDocCounts('docs/X.md', { status: 'current', result: 'JS 489 pass' }, 'JS suite: 489 pass / 0 fail / 18 skipped', 489).length, 0);
  assert.equal(checkCurrentDocCounts('docs/X.md', { status: 'historical', result: 'JS 308 pass' }, 'JS suite: 308 pass / 0 fail / 18 skipped', 489).length, 0);
  // Evidence-sync audit (26 Dec 2026): canonical count beside a
  // stale anchor is drift, in the header result and in the body.
  const anchorSha = '23874aed1b80aa58ffc4cbfeaba8ac0b60ed2b5d';
  assert.equal(checkCurrentDocCounts('docs/X.md',
    { status: 'current', result: 'synchronized to anchor a07e01d; JS 513 pass' },
    'JS suite: 513 pass / 0 fail / 18 skipped', 513, anchorSha).length, 1);
  assert.equal(checkCurrentDocCounts('docs/X.md',
    { status: 'current', result: 'synchronized to anchor 23874ae; JS 513 pass' },
    'at anchor `a07e01d`: JS suite: 513 pass / 0 fail / 18 skipped', 513, anchorSha).length, 1);
  assert.equal(checkCurrentDocCounts('docs/X.md',
    { status: 'current', result: 'synchronized to anchor 23874ae; JS 513 pass' },
    'JS suite: 513 pass / 0 fail / 18 skipped at anchor `23874ae`; historical JS 489 pass at anchor `a07e01d`',
    513, anchorSha).length, 0);
  // SECURITY.md drift (26 Dec 2026): header at the product anchor,
  // body still claiming an older "current anchor" / bare anchor.
  assert.equal(checkCurrentDocCounts('SECURITY.md',
    { status: 'current', result: 'synchronized to anchor 23874ae; JS 513 pass' },
    'JS suite: 513 pass / 0 fail / 18 skipped. Current anchor `5529e69` adds the registry.',
    513, anchorSha).length, 1);
  assert.equal(checkCurrentDocCounts('docs/JUDGE-BRIEFING.md',
    { status: 'current', result: 'synchronized to anchor 23874ae; JS 513 pass' },
    'JS suite: 513 pass / 0 fail / 18 skipped. Anchor `5529e69`. Canonical workflow:',
    513, anchorSha).length, 1);
  assert.equal(checkCurrentDocCounts('SECURITY.md',
    { status: 'current', result: 'synchronized to anchor 23874ae; JS 513 pass' },
    'JS suite: 513 pass / 0 fail / 18 skipped. Current anchor `23874ae`. An earlier historical checkpoint (`5529e69`) added the registry.',
    513, anchorSha).length, 0);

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
  // Semantic contradiction class (25 Dec 2026): correct header and
  // counts, wrong meaning. Each injected sentence must fail with
  // its claim id; the canonical form and explicitly historical
  // sentences must not.
  const injected = [
    ['key-registry', 'There is no key rotation/revocation registry yet.'],
    ['burn', 'The burn registry is multi-host and shared across hosts.'],
    ['signing-auth', 'The signing authorization is cross-process and a serialized verdict authorizes signing.'],
    ['dual-horizon', 'Dual-Horizon is a consensus proof with a single-source fallback.'],
    ['dual-horizon', 'A live dual-source run passed yesterday.'],
    ['two-vm', 'PostgreSQL multi-host behaviour is simulated on one VM.'],
    ['two-vm', 'Chassis/AZ anti-affinity guaranteed; production multi-server deployment proven.'],
    ['honest-status', 'Customer pilot: 1. Independent reviewer has validated this. It is production-ready.'],
    ['honest-status', 'Praesidium signs and submits payments itself.'],
    // Truth audit (26 Dec 2026): A/B/C ceiling contradictions,
    // strict-default and production-HA upgrades.
    ['abc-scope', 'Signing authorization + duplicate-signing burn are in-process only.'],
    ['abc-scope', 'The burn/authorization registry is one host/shared filesystem, not multi-host.'],
    ['abc-scope', 'Single-host stores for burn/authorization registries.'],
    ['abc-scope', 'The shared signing-burn registry is single-host/shared-filesystem.'],
    ['abc-scope', 'Signing authorization (in-process only) via verifyBeforeSigning.'],
    ['abc-scope', 'Not proven: multi-host shared burn/authorization registry.'],
    ['abc-scope', 'The multi-host arbiter is PostgreSQL, and only for reservations.'],
    ['abc-scope', 'PostgreSQL-backed signed authorization is not multi-host.'],
    ['abc-scope', 'The file burn registry is shared across hosts.'],
    ['strict-default', 'Strict mode is automatic and strict by default.'],
    ['strict-default', 'The default mode is strict.'],
    ['production-ha', 'Production HA proven; automated failover is not implemented.'],
    ['production-ha', 'Promotion is manual, no automated failover.'],
  ];
  for (const [id, sentence] of injected) {
    const errors = checkSemanticClaims('INJECTED.md', sentence, []);
    assert.match(errors.join(' '), new RegExp(`semantic contradiction \\[${id}\\]`),
      `${id}: ${sentence} -> ${errors.join(' ')}`);
  }
  assert.deepEqual(checkSemanticClaims('HISTORY.md',
    'Historical: at that stage there was no key rotation/revocation registry yet.', []), []);
  // Canonical A/B/C + strict + HA forms pass required checks;
  // a doc stating only the file ceiling fails them.
  const abc = 'A. In-memory unsigned authorization is single-process only. '
    + 'B. File-backed signed authorization and the file burn registry are '
    + 'cross-process on one host/shared filesystem, not multi-host. '
    + 'C. PostgreSQL-backed signed authorization and the PostgreSQL burn '
    + 'registry are shared across hosts using the same PostgreSQL database; '
    + 'not proof of production HA. Strict mode is opt-in, not automatic; '
    + 'the unconfigured default is permissive single-operator.';
  assert.deepEqual(checkSemanticClaims('ABC.md', abc,
    ['abc-scope', 'strict-default', 'production-ha']), []);
  assert.ok(checkSemanticClaims('CEILING.md',
    'File-backed signed authorization on one host/shared filesystem, not multi-host.',
    ['abc-scope']).length >= 3, 'file-ceiling-only doc must fail A/B/C required checks');
  assert.deepEqual(checkSemanticClaims('HISTORY2.md',
    'Historical snapshot: signing authorization + duplicate-signing burn are in-process only.', []), []);
  // Semantic gate V2 adversarial fixtures (26 Dec 2026): a correct
  // A/B/C statement must not exempt a contradictory occurrence
  // elsewhere; historical exemption is clause-local only.
  const v2Fail = [
    // correct A/B/C + outdated single-host-only claim
    abc + ' A signed authorization registered in the durable signing authorization registry may be consumed exactly once cross-process on one host/shared filesystem, not multi-host.',
    // PostgreSQL authorization described as single-host
    'The PostgreSQL signed authorization is single-host only.',
    // file registry described as multi-host
    'The file burn registry is shared across hosts.',
    // PostgreSQL burn described as file-only
    'The PostgreSQL burn registry is file-only.',
    // correct current claim + outdated claim in separate paragraph
    abc + '\n\nThe duplicate-signing burn is shared cross-process on one host/shared filesystem, not multi-host.',
    // contradiction hidden in a table
    '| Scope | Signing authorization is consumed on one host/shared filesystem, not multi-host |',
    // contradiction hidden in a long sentence (correct PG clause first)
    'Although the PostgreSQL-backed signed authorization is shared across hosts using the same PostgreSQL database, operators should note that a signed authorization in the durable signing authorization registry is consumed exactly once on one host/shared filesystem, not multi-host, which is the documented ceiling.',
    // historical label in one clause must not hide current claim
    'Historical snapshot: burn was in-process only. The burn registry is single-host.',
  ];
  for (const doc of v2Fail) {
    assert.ok(checkSemanticClaims('V2.md', doc, ['abc-scope'])
      .some((e) => e.includes('semantic contradiction [abc-scope]')),
      `V2 fixture must fail: ${doc.slice(0, 90)}`);
  }
  // Clearly labelled historical snapshot remains valid.
  assert.deepEqual(checkSemanticClaims('V2HIST.md',
    'Historical snapshot: a signed authorization was consumed on one host/shared filesystem, not multi-host.', []), []);
  const jsonStale = checkSyncJson(JSON.stringify({
    product: { currentCommit: 'f051500' },
    honestStatus: { customerPilot: 1, independentReviewer: true,
      independentValidation: false, securityAudit: false,
      productionDeploymentProven: false },
    testResults: { finalCommit: '4fbcdfa', suites: [{ name: 'js-all', passed: 344 }] },
    limits: ['no operator key rotation/revocation registry yet'],
  }), { anchor, canonical: 344 });
  assert.match(jsonStale.join(' '), /semantic contradiction \[key-registry\]/);
  assert.match(jsonStale.join(' '), /stale product\.currentCommit f051500/);
  assert.match(jsonStale.join(' '), /customerPilot must be 0/);
  const fresh = checkSyncDoc(
    { file: 'CLAIMS.md', countScope: 'all', burn: true,
      semantic: ['key-registry', 'burn', 'signing-auth', 'dual-horizon', 'two-vm', 'honest-status'] },
    header({ commit: '4fbcdfa', result: 'JS 344 pass / 0 fail; pilot 0, reviewer 0' })
      + 'JS suite: 344 pass / 0 fail / 18 skipped. Pilot 0, no independent reviewer. '
      + 'Duplicate-signing burn shared cross-process on one host / shared filesystem '
      + 'via the locked file registry, not multi-host; PostgreSQL burn registry '
      + 'shared across hosts sharing one PostgreSQL database; not production HA proof. '
      + 'Unsigned authorization is in-process only; '
      + 'file-backed signed authorization in the durable signing authorization registry '
      + '(pinned authorizer key) consumable exactly once cross-process on one '
      + 'host/shared filesystem, not multi-host; PostgreSQL-backed signed authorization '
      + 'consumable exactly once across hosts sharing one PostgreSQL database; '
      + 'a serialized token alone never authorizes signing. '
      + 'Operator key rotation/revocation registry: append-only hash-chained, pinned '
      + 'registry admin key, proof of possession; operator-run ceremony drill with ephemeral keys run 25 Dec 2026, not a production ceremony. '
      + 'Dual-Horizon: two distinct-origin sources must agree exactly, disagreement is '
      + 'UNKNOWN/UNVERIFIED, no single-source fallback, corroborates the indexer view '
      + 'not consensus, mock sources in tests, live dual-source run recorded operator-run. '
      + 'Physical two-VM chaos run 51739053477 PASS 16/16; chassis/AZ anti-affinity '
      + 'not guaranteed; not a production multi-server deployment. Not production-ready.\n',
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
  // Hardening 9/10: every judge surface + workflows move the anchor.
  for (const f of ['dashboard.html', 'start.html', 'judge.html',
    'live.html', 'compare.html', '.github/workflows/ci.yml',
    '.github/workflows/database-integrity.yml'])
    assert.equal(isAnchorPath(f), true, f);
  assert.equal(isAnchorPath('.github/workflows/docs-consistency.yml'), false);
  // Comma-formatted counts parse; skipped is validated, not ignored.
  assert.equal(checkCurrentDocCounts('docs/X.md',
    { status: 'current', result: 'JS 1,234 pass' },
    'JS suite: 1,234 pass / 0 fail / 23 skipped', 1234, null, 23).length, 0);
  assert.ok(checkCurrentDocCounts('docs/X.md',
    { status: 'current', result: 'JS 1,234 pass' },
    'JS suite: 1,234 pass / 0 fail / 99 skipped', 1234, null, 23).length > 0,
    'wrong skipped count must fail');
  // Real suite count must equal the canonical claim exactly.
  assert.deepEqual(checkRealSuiteCount(
    { pass: 552, fail: 0, skipped: 23 },
    { canonical: 552, canonicalSkipped: 23 }), []);
  assert.ok(checkRealSuiteCount({ pass: 551, fail: 0, skipped: 24 },
    { canonical: 552, canonicalSkipped: 23 }).length >= 2);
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
    }) + 'A. In-memory unsigned authorization is single-process only. '
      + 'B. File-backed signed authorization and the file burn registry are '
      + 'cross-process on one host/shared filesystem, not multi-host. '
      + 'C. PostgreSQL-backed signed authorization and the PostgreSQL burn '
      + 'registry are shared across hosts using the same PostgreSQL database; '
      + 'not proof of production HA.\n',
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
  // Evidence freshness: JSON older than its generator script is stale.
  const stale = checkJudgeReadyFreshness(
    JSON.stringify({ generatedAt: '2026-12-26T02:09:28.845Z', pass: true }),
    '2026-12-26T02:11:34+00:00');
  assert.match(stale.join(' '), /predates scripts\/judge-ready-9\.mjs/);
  assert.deepEqual(checkJudgeReadyFreshness(
    JSON.stringify({ generatedAt: '2026-12-26T02:41:06.732Z', pass: true }),
    '2026-12-26T02:11:34+00:00'), []);
});

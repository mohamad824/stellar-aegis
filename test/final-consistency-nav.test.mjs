import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// Final consistency 26 Dec 2026: one product, three pillars, four-item nav everywhere.
const pages = ['index.html','start.html','compare.html','dashboard.html','evidence.html','judge.html','live.html','verify.html'];
test('every HTML page: primary nav Overview/Protect/Recover/Verify, rest advanced', () => {
  for (const f of pages) {
    const s = readFileSync(f, 'utf8');
    const m = s.match(/<nav aria-label="Primary"[^>]*>([\s\S]*?)<\/nav>/);
    assert.ok(m, `${f} has primary nav`);
    const primary = m[1].split('<details')[0];
    for (const x of ['>Overview<','>Protect<','>Recover<','>Verify<'])
      assert.ok(primary.includes(x), `${f} primary ${x}`);
    for (const x of ['>Payments<','>Integrations<','>Settings<','>Documentation<'])
      assert.ok(!primary.includes(x), `${f} primary must not contain ${x}`);
    assert.match(m[1], /Advanced details/, `${f} advanced`);
  }
});
test('judge/evidence/live: VALIDATE is inside Protect, not a pillar', () => {
  for (const f of ['judge.html','evidence.html','live.html']) {
    const s = readFileSync(f, 'utf8');
    assert.ok(!s.includes('VALIDATE → PROTECT'), f);
    assert.ok(!s.includes('Four stages') && !s.includes('four stages'), f);
    assert.match(s, /PROTECT/, f);
  }
  assert.match(readFileSync('judge.html','utf8'), /Three pillars/);
});
test('dashboard: 60-second demo immediately discoverable', () => {
  const d = readFileSync('dashboard.html','utf8');
  assert.match(d, /60-second demo: duplicate blocked/);
  assert.ok(d.indexOf('60-second demo') < d.indexOf('id="overview"'), 'CTA above overview');
});
test('historical engine names labelled in SECURITY and CLAIMS', () => {
  for (const f of ['SECURITY.md','CLAIMS.md'])
    assert.match(readFileSync(f,'utf8'), /historical engine names, not separate active/);
});

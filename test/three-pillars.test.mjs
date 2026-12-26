import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const POSITIONING = 'Stellar Praesidium is payment assurance infrastructure for marketplace payout operators. It prevents duplicate payments, safely recovers uncertain transactions, and verifies Stellar settlements.';

test('three pillars and canonical positioning on judge surfaces', () => {
  const readme = read('README.md');
  const judge = read('docs/JUDGE-GUIDE.md');
  const index = read('index.html');
  const dash = read('dashboard.html');
  for (const doc of [readme, judge]) {
    assert.ok(doc.includes(POSITIONING), 'canonical positioning');
    assert.match(doc, /PROTECT/); assert.match(doc, /RECOVER/); assert.match(doc, /VERIFY/);
    assert.doesNotMatch(doc, /1\. \*\*VALIDATE\*\*/, 'validate is inside Protect, not a pillar');
  }
  assert.ok(index.includes(POSITIONING));
  assert.match(index, /PROTECT → RECOVER → VERIFY/);
  for (const s of ['Protect Payments', 'Recover Payments', 'Verify Settlement',
    'PROTECTED', 'NEEDS REVIEW', 'RECOVERED', 'VERIFIED', 'FAILED'])
    assert.ok(dash.includes(s), `dashboard: ${s}`);
  assert.doesNotMatch(dash, /<h3>VALIDATE<\/h3>/);
});

test('simplification audit records no-deletion decision and honest limits', () => {
  const audit = read('docs/PRODUCT-SIMPLIFICATION-AUDIT-20261226.md');
  assert.match(audit, /No module was deleted/);
  assert.match(audit, /Pilot operator 0/);
  assert.match(audit, /not proof of production HA/);
});

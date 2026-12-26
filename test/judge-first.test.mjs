import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const readme = read('README.md');
const index = read('index.html');
const guide = read('docs/JUDGE-GUIDE.md');

test('judge-first: README order is problem, solution, how, screenshot, quick start, proof', () => {
  const order = ['Never Lose Track of a Stellar Payout', '## The problem',
    '## The solution — three benefits', '## How it works',
    'docs/ux/after-dashboard-1280.png', '## Quick start (5 steps)',
    '## Proof and honest status', '## Plain-language glossary',
    '## Technical documentation'];
  let last = -1;
  for (const s of order) {
    const i = readme.indexOf(s);
    assert.ok(i > last, `README out of judge order at: ${s}`);
    last = i;
  }
  const front = readme.slice(0, readme.indexOf('## Technical documentation'));
  for (const jargon of ['PostgreSQL idempotency', 'replay registry',
    'semantic gate', 'fuzzing', 'Rust kernel'])
    assert.ok(!front.includes(jargon), `technical jargon in README front: ${jargon}`);
  for (const benefit of ['Prevent duplicate payments',
    'Recover uncertain payments', 'Verify payment settlement'])
    assert.ok(front.includes(benefit), `benefit missing: ${benefit}`);
  assert.ok(existsSync(new URL('../docs/ux/after-dashboard-1280.png', import.meta.url)),
    'README screenshot must be a real app screenshot file');
});

test('judge-first: landing hero, problem, how, demo, trust hierarchy', () => {
  for (const s of ['Never Lose Track of a',
    'was the seller paid or not? Payment assurance infrastructure for marketplace payout operators.',
    'Try Interactive Demo', 'How It Works', 'The problem', 'Duplicate payouts',
    'Uncertain outcomes', 'Unverifiable payments', 'How it works',
    'Demo scenario', 'Trust &amp; limitations', 'Non-custodial'])
    assert.ok(index.includes(s), `index missing: ${s}`);
  assert.ok(index.indexOf('Try Interactive Demo') < index.indexOf('How It Works'),
    'primary CTA before secondary');
});

test('judge-first: JUDGE-GUIDE covers 60 seconds and honest categories', () => {
  for (const s of ['What is Stellar Praesidium? (15 seconds)',
    'What problem does it solve? (15 seconds)',
    'How does it work? (15 seconds)',
    'What makes it different? (15 seconds)',
    'How can I verify the demo?',
    'What is proven, simulated, and not yet validated?',
    'Pilot operator 0', 'not proof of production HA'])
    assert.ok(guide.includes(s), `JUDGE-GUIDE missing: ${s}`);
});

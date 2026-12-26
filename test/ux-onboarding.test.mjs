import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const start = readFileSync(new URL('../start.html', import.meta.url), 'utf8');
const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('ux onboarding: plain-language start page with three paths and checklist', () => {
  for (const phrase of [
    'No technical background needed',
    'I just want to see how it works',
    'I pay sellers or workers',
    'A payment went wrong or is stuck',
    'Do not send it again',
    'test money',
    'Never share your secret key',
    'Pilot 0, independent reviewer 0',
  ]) assert.ok(start.includes(phrase), `start.html missing: ${phrase}`);
  assert.equal((start.match(/type="checkbox"/g) || []).length, 6, 'six-step checklist');
  for (const key of ['trustline', 'duplicate', 'unknown', 'donotsign', 'unverified', 'balance', 'address'])
    assert.ok(start.includes(`value="${key}"`), `error translator missing ${key}`);
  assert.ok(!/enter your secret|paste your secret|seed phrase/i.test(start),
    'onboarding must never ask for a secret');
});

test('ux onboarding: start page is the first door from landing page and README', () => {
  const heroStart = index.indexOf('<header class="hero">');
  const hero = index.slice(heroStart, index.indexOf('</header>', heroStart));
  // Final remediation: hero carries exactly two primary CTAs; the
  // plain-language guide moved to "More ways in" below the hero, still
  // linked before the live demo there.
  assert.ok(!hero.includes('start.html') && hero.includes('Try Interactive Demo'),
    'hero must keep only the two primary CTAs');
  assert.ok(index.indexOf('start.html') !== -1 && index.indexOf('start.html') < index.indexOf('live.html'),
    'plain-language guide must be linked before the live demo');
  assert.ok(readme.slice(0, 1200).includes('start.html'),
    'README first screen must link the plain-language guide');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEMO_PAYMENTS, STATUS_META, summarize, validatePaymentInput,
  classifyDemoPayment, filterPayments,
} from '../assets/payment-demo.mjs';

const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const dashboard = read('dashboard.html');
const css = read('assets/praesidium.css');
const index = read('index.html');
const start = read('start.html');

test('ux-ui: demo logic — validation, duplicate blocked, large needs attention', () => {
  const good = { recipient: 'GAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQDZ7H', asset: 'USDC', amount: '10.5', reference: 'r-1', memo: '' };
  assert.equal(validatePaymentInput(good).ok, true);
  assert.ok(validatePaymentInput({ ...good, recipient: 'nope' }).errors.recipient);
  assert.ok(validatePaymentInput({ ...good, amount: '0' }).errors.amount);
  assert.ok(validatePaymentInput({ ...good, amount: '1.12345678' }).errors.amount);
  assert.ok(validatePaymentInput({ ...good, reference: '' }).errors.reference);
  assert.ok(validatePaymentInput({ ...good, memo: 'x'.repeat(29) }).errors.memo);
  assert.equal(classifyDemoPayment(good, []).status, 'ready');
  assert.equal(classifyDemoPayment(good, ['r-1']).status, 'blocked', 'duplicate reference blocked before signing');
  assert.equal(classifyDemoPayment({ ...good, amount: '5000' }, []).status, 'attention');
  assert.equal(classifyDemoPayment({ ...good, recipient: 'bad' }, []).status, 'blocked');
});

test('ux-ui: summary and filtering computed from labelled demo data', () => {
  const s = summarize(DEMO_PAYMENTS);
  assert.equal(s.total, DEMO_PAYMENTS.length);
  assert.equal(s.ready + s.attention + s.blocked + s.unknown + s.verified + s.unverified, s.total);
  assert.ok(filterPayments(DEMO_PAYMENTS, { status: 'blocked' }).every((p) => p.status === 'blocked'));
  assert.equal(filterPayments(DEMO_PAYMENTS, { query: 'seller-1042' }).length, 1);
  const byAmount = filterPayments(DEMO_PAYMENTS, { sort: 'amount-desc' });
  assert.ok(Number(byAmount[0].amount) >= Number(byAmount.at(-1).amount));
  for (const meta of Object.values(STATUS_META)) {
    assert.ok(meta.label && meta.tone && meta.explain, 'every status: label + tone + explanation');
  }
});

test('ux-ui: dashboard IA, status system, honest environment labels', () => {
  // Final refinement 26 Dec 2026: primary nav Overview/Protect/Recover/Verify;
  // Integrations/Security/Documentation/Settings moved to Advanced details.
  for (const nav of ['Overview', 'Protect', 'Recover', 'Verify',
    'Integrations', 'Security', 'Documentation', 'Settings'])
    assert.ok(dashboard.includes(`>${nav}<`), `nav missing ${nav}`);
  // Three pillars (26 Dec 2026 simplification): validation lives inside Protect.
  for (const stage of ['Protect Payments', 'Recover Payments', 'Verify Settlement'])
    assert.ok(dashboard.includes(stage), `pillar missing ${stage}`);
  for (const label of ['SIMULATION — DEMO DATA', 'REAL TESTNET', 'never holds keys',
    'Never blindly resend', 'Pilot 0', 'Unavailable in static demo'])
    assert.ok(dashboard.includes(label), `dashboard missing honest label: ${label}`);
  assert.ok(!/enter your secret|paste your secret|seed phrase/i.test(dashboard),
    'dashboard must never ask for a secret');
  assert.ok(dashboard.includes('aria-live="polite"') && dashboard.includes('role="alert"'));
  assert.ok(dashboard.includes('<dialog') && dashboard.includes('Skip to main content'));
});

test('ux-ui: design system tokens, themes, responsive, reduced motion', () => {
  for (const token of ['--bg:', '--surface:', '--fg:', '--acc:', '--warn:', '--bad:', '--radius:'])
    assert.ok(css.includes(token), `token missing ${token}`);
  assert.ok(css.includes('[data-theme="light"]'), 'light theme tokens');
  assert.ok(css.includes('@media(max-width:520px)') && css.includes('@media(max-width:860px)'));
  assert.ok(css.includes('prefers-reduced-motion'));
  assert.ok(css.includes(':focus-visible'), 'visible keyboard focus');
  for (const page of [index, start, dashboard])
    assert.ok(page.includes('assets/praesidium.css') && page.includes('class="topnav"'),
      'every main page uses the shared design system and nav');
});

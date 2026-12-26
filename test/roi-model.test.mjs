import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roiModel, SCENARIOS, parseRoiArgs } from '../scripts/roi-model.mjs';

test('roi model: base scenario arithmetic is exact and labelled illustrative', () => {
  const r = roiModel(SCENARIOS.base);
  assert.equal(r.uncertainPerMonth, 100);
  assert.equal(r.duplicatesAvoidedPerMonth, 18);
  assert.equal(r.duplicateLossAvoidedUsd, 1350);
  assert.equal(r.manualHoursAvoided, 45);
  assert.equal(r.totalAvoidedUsdPerMonth, 1350 + 45 * 35);
  assert.match(r.label, /ILLUSTRATIVE/);
  assert.match(r.label, /no measured customer savings/);
});

test('roi model: zero uncertainty means zero claimed benefit', () => {
  const r = roiModel({ ...SCENARIOS.base, unknownRate: 0 });
  assert.equal(r.totalAvoidedUsdPerMonth, 0);
});

test('roi model: invalid assumptions are rejected, never silently modelled', () => {
  assert.throws(() => roiModel({ ...SCENARIOS.base, unknownRate: 1.5 }), RangeError);
  assert.throws(() => roiModel({ ...SCENARIOS.base, avgPayoutUsd: -1 }), TypeError);
  assert.throws(() => roiModel({ ...SCENARIOS.base, payoutsPerMonth: NaN }), TypeError);
});

test('roi cli: every assumption is editable, unknown flags rejected', () => {
  const custom = parseRoiArgs(['--payouts', '500', '--unknown-rate', '0.01', '--avg-usd', '60']);
  assert.equal(custom.payoutsPerMonth, 500);
  assert.equal(roiModel(custom).uncertainPerMonth, 5);
  assert.throws(() => parseRoiArgs(['--bogus', '1']), TypeError);
  assert.throws(() => parseRoiArgs(['--payouts', 'many']), TypeError);
  assert.throws(() => parseRoiArgs(['--payouts']), TypeError);
});

test('roi model: zero-benefit scenario claims exactly zero', () => {
  assert.equal(roiModel(SCENARIOS.zero).totalAvoidedUsdPerMonth, 0);
});

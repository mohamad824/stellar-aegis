import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as S from '@stellar/stellar-sdk';
import { buildMarketFitDemo, formatMarketFitDemo, MARKET_FIT_POSITIONING } from '../src/market-fit.mjs';

const key = (label) => S.Keypair.fromRawEd25519Seed(
  createHash('sha256').update(label).digest()).publicKey();
const demo = () => buildMarketFitDemo({
  destinations: Array.from({ length: 500 }, (_, i) => key(`praesidium-market-fit-recipient-${i + 1}`)),
  issuer: key('praesidium-market-fit-usdc-issuer'),
});

test('market-fit positioning is judge-readable in 10 seconds', () => {
  assert.equal(MARKET_FIT_POSITIONING.headline, 'Never Lose Track of a Stellar Payout.');
  assert.equal(MARKET_FIT_POSITIONING.benefits.length, 3);
  assert.deepEqual(MARKET_FIT_POSITIONING.workflow, ['VALIDATE', 'EXECUTE', 'RECOVER', 'VERIFY']);
});

test('500-recipient dashboard reconciles exactly', () => {
  const d = demo().dashboard;
  assert.equal(d.totalRecipients, 500);
  assert.equal(d.confirmedSettlements + d.blockedPayments + d.failedPayments + d.unknownPayments, 500);
  assert.equal(d.attemptedPayments + d.preventedBeforeSigning, 500);
  assert.equal(d.duplicateAttemptsRejected, 1);
});

test('missing-trustline recipients are blocked by the real classifier', () => {
  assert.equal(demo().dashboard.trustlineBlocked, 3);
  assert.equal(demo().dashboard.riskSummary.BLOCKED, 3);
});

test('every demo case is labelled simulated with a plain action', () => {
  for (const c of demo().cases) {
    assert.equal(c.evidenceLabel, 'SIMULATED');
    assert.ok(c.plain && c.action && c.technical);
  }
});

test('UNKNOWN is never presented as confirmed or reissued', () => {
  const text = formatMarketFitDemo(demo());
  assert.match(text, /Never blind-retry an UNKNOWN payment/);
  assert.match(text, /Evidence: SIMULATED/);
});

test('demo rejects a non-500 batch instead of silently rescaling', () => {
  assert.throws(() => buildMarketFitDemo({ destinations: [], issuer: key('x') }), /exactly 500/);
});

test('primary market is marketplace payout operators, secondary markets named', () => {
  assert.match(MARKET_FIT_POSITIONING.primaryTarget, /Marketplace payout operators/);
  assert.deepEqual(MARKET_FIT_POSITIONING.secondaryTargets,
    ['Payroll operators', 'Remittance platforms', 'Batch disbursement infrastructure']);
  assert.match(MARKET_FIT_POSITIONING.subtitle, /duplicate marketplace payouts/);
});

test('financial exposure and recovery decisions trace to the demo engine', () => {
  const d = demo().dashboard;
  assert.equal(d.financialExposure.totalBatchAmount, '5000');
  assert.equal(d.financialExposure.confirmedAmount, '4920');
  assert.equal(d.financialExposure.duplicateExposureRejectedAmount, '10');
  assert.equal(d.reconciliationOutput.balanced, true);
  assert.deepEqual(d.recoveryDecisions.map(r => r.decision),
    ['RECOVERED_BY_HASH', 'HOLD_UNKNOWN', 'ESCALATE_FAILED']);
});

test('demo receipt re-hashes offline and claims integrity only', () => {
  const d = demo().dashboard;
  const digest = createHash('sha256').update(d.receipt.canonical).digest('hex');
  assert.equal(d.receipt.sha256, digest);
  assert.match(d.receipt.verify, /not settlement/);
});

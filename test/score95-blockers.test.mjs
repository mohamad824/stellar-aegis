import test from 'node:test';
import assert from 'node:assert/strict';
import { mapSdpPayment, classifySdpOutcome, createSdpAdapter }
  from '../src/ecosystem.mjs';
import { analyzeWtp } from '../scripts/wtp-analyze.mjs';
import { readinessGate } from '../scripts/readiness-gate.mjs';

// Shape copied from upstream SDP source schema
// (stellar-disbursement-platform-backend@1766011,
// internal/data/payments.go Payment JSON tags) — field names only,
// values are local fixtures, not a real SDP deployment.
const realSdpPayment = {
  id: 'pay_123', amount: '25.0000000', status: 'SUCCESS',
  stellar_transaction_id: 'abc123', type: 'DISBURSEMENT',
  asset: { id: 'asset_1', code: 'USDC', issuer: 'GISSUER' },
  receiver_wallet: { id: 'rw_1', stellar_address: 'GSELLER',
    stellar_memo: 'order-9', status: 'REGISTERED' },
  sender_address: 'GSENDER', external_payment_id: 'ext-9',
};

test('SDP adapter maps the real upstream SDP payment shape', () => {
  const m = mapSdpPayment(realSdpPayment, { tenant: 't1' });
  assert.equal(m.destination, 'GSELLER');
  assert.equal(m.sender, 'GSENDER');
  assert.equal(m.asset, 'USDC:GISSUER');
  assert.equal(m.memo, 'order-9');
  assert.equal(m.externalId, 'pay_123');
  assert.equal(m.sdpStatus, 'SUCCESS');
  const adapter = createSdpAdapter({ policy: {
    version: 'v1', assetAllowlist: ['USDC:GISSUER'],
    networkAllowlist: ['testnet'] } });
  assert.equal(adapter.directIntegrationClaim, false);
  assert.match(adapter.schemaVerifiedAgainst, /1766011/);
  const out = adapter.receiveInstruction(realSdpPayment, { tenant: 't1' });
  assert.equal(out.policyDecision.decision, 'ALLOW');
  assert.equal(out.reservation.reserved, true);
  assert.equal(out.sdpOutcome.outcome, 'SETTLED_CLAIMED_BY_SDP');
});

test('SDP outcome classification never allows blind retry', () => {
  for (const status of ['DRAFT', 'READY', 'PENDING', 'PAUSED',
    'SUCCESS', 'FAILED', 'CANCELED', 'BOGUS'])
    assert.equal(classifySdpOutcome({ status }).safeToRetry, false);
  assert.equal(classifySdpOutcome({ status: 'SUCCESS' }).outcome,
    'UNVERIFIED');
  assert.equal(classifySdpOutcome({ status: 'PENDING' }).outcome,
    'IN_FLIGHT_OR_UNKNOWN');
});

test('WTP analyzer refuses to invent willingness to pay', () => {
  assert.equal(analyzeWtp([]).status, 'NOT_MEASURED');
  const r = analyzeWtp([{ operator: 'fixture-only',
    vanWestendorp: { tooCheap: 10, cheap: 25, expensive: 80,
      tooExpensive: 150 },
    gaborGranger: [{ price: 49, wouldBuy: true },
      { price: 99, wouldBuy: false }],
    paidPilotCommitment: false }]);
  assert.equal(r.status, 'MEASURED_FROM_RESPONSES');
  assert.equal(r.paidPilotCommitments, 0);
  assert.match(r.caveat, /not payment/);
});

test('readiness gate stays pilot-ready, not production-ready', () => {
  const g = readinessGate();
  assert.match(g.verdict, /PILOT-READY \(TESTNET\)/);
  assert.deepEqual(g.unmetProduction.sort(), [
    'independent-review', 'mainnet-operation', 'real-operator-pilot',
    'sdp-deployment-tested', 'willingness-to-pay']);
  const full = readinessGate({ realOperatorPilot: true,
    independentReview: true, sdpDeploymentTested: true,
    paidCustomer: true, mainnetOperation: true });
  assert.equal(full.verdict, 'PRODUCTION-READY');
});

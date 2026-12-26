#!/usr/bin/env node
// Honest readiness gate: separates what is proven from what is not.
// Production-ready requires ALL production criteria; today several are
// unmet by design (no real operator, no external reviewer, no external SDP tenant,
// no paid customer), so the verdict stays
// PILOT-READY (TESTNET), NOT production-ready. Criteria flip only
// when evidence files/flags supplied by a human say so — the gate
// never upgrades itself.
export function readinessGate(evidence = {}) {
  const criteria = [
    { id: 'testnet-workflow', tier: 'pilot', met: true,
      evidence: 'operator-100 + pilot-validation 15/15 testnet (operator-run)' },
    { id: 'duplicate-protection', tier: 'pilot', met: true,
      evidence: 'PostgreSQL race 8/32/100/200 one winner; cross-system guard' },
    { id: 'unknown-recovery', tier: 'pilot', met: true,
      evidence: 'UNKNOWN resolved by hash, no blind reissue, testnet ledger' },
    { id: 'offline-verification', tier: 'pilot', met: true,
      evidence: './verify.sh Python-only, adversarial suites + blind seed cases PASS (counts: independent-validation/reports/test-results.json)' },
    { id: 'real-operator-pilot', tier: 'production',
      met: evidence.realOperatorPilot === true,
      evidence: evidence.realOperatorPilot ? 'operator pilot report supplied' : 'pilot operator count: 0' },
    { id: 'independent-review', tier: 'production',
      met: evidence.independentReview === true,
      evidence: evidence.independentReview ? 'external reviewer report supplied' : 'external reviewer count: 0' },
    { id: 'sdp-external-tenant', tier: 'production',
      met: evidence.sdpExternalTenant === true,
      evidence: evidence.sdpExternalTenant ? 'sdp-live-smoke green on external tenant' : 'SDP 7.2.0 operator-run testnet deployment tested (ledger 6434451); external tenant count: 0' },
    { id: 'willingness-to-pay', tier: 'production',
      met: evidence.paidCustomer === true,
      evidence: evidence.paidCustomer ? 'paid pilot/customer supplied' : 'paid customers: 0; WTP NOT MEASURED' },
    { id: 'mainnet-operation', tier: 'production',
      met: evidence.mainnetOperation === true,
      evidence: evidence.mainnetOperation ? 'mainnet operation supplied' : 'testnet only; mainnet read-only pain evidence' },
  ];
  const pilot = criteria.filter(c => c.tier === 'pilot');
  const prod = criteria.filter(c => c.tier === 'production');
  return {
    verdict: prod.every(c => c.met) ? 'PRODUCTION-READY'
      : pilot.every(c => c.met) ? 'PILOT-READY (TESTNET) — NOT production-ready'
      : 'PROTOTYPE ONLY',
    criteria,
    unmetProduction: prod.filter(c => !c.met).map(c => c.id),
  };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(readinessGate(), null, 2));
}

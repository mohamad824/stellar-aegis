// Market-fit operator demo — Stellar Praesidium (25 Dec 2026).
// Plain-business dashboard model for the canonical 500-recipient USDC
// payout scenario. SIMULATED evidence only: this module never signs,
// submits, or claims a settlement. Real testnet evidence lives in
// docs/OPERATOR-100-TESTNET-20261225.md and live.html.
import { classifyOperatorBatch } from './operator.mjs';
import { sha256Hex } from './sha256.mjs';

export const MARKET_FIT_POSITIONING = {
  headline: 'Never Lose Track of a Stellar Payout.',
  subtitle: 'Prevent duplicate marketplace payouts, resolve uncertain payment outcomes, and verify every settlement with ledger-backed evidence.',
  category: 'Payment Assurance Infrastructure for Stellar',
  primaryTarget: 'Marketplace payout operators using Stellar',
  secondaryTargets: ['Payroll operators', 'Remittance platforms', 'Batch disbursement infrastructure'],
  benefits: [
    'Prevent duplicate payout attempts.',
    'Recover uncertain transaction outcomes.',
    'Verify settlement with ledger-backed evidence.',
  ],
  workflow: ['VALIDATE', 'EXECUTE', 'RECOVER', 'VERIFY'],
};

// Deterministic simulated outcomes for the 500-recipient story.
// Counts reconcile exactly: 500 = 492 confirmed + 5 prevented
// (blocked before signing) + 2 failed settlements + 1 UNKNOWN still
// awaiting ledger proof. One extra duplicate attempt is rejected and
// is not a 501st recipient.
export function buildMarketFitDemo({ destinations, issuer, amountEach = '10', nowMs = Date.UTC(2026, 11, 25, 9, 0, 0) } = {}) {
  if (!Array.isArray(destinations) || destinations.length !== 500)
    throw new Error('buildMarketFitDemo: exactly 500 destinations required');
  if (!issuer) throw new Error('buildMarketFitDemo: issuer required');
  const rows = destinations.map((destination, i) => ({
    id: `pay-${i + 1}`, destination, amount: amountEach, asset: 'USDC', issuer,
    memo: 'marketplace payout', idempotencyKey: `market-fit-${i + 1}`,
  }));
  const evidenceByDestination = {};
  for (const r of rows) evidenceByDestination[r.destination] =
    { exists: true, trustline: true, ledger: 6432314, fetchedAtMs: nowMs };
  // 3 recipients cannot receive USDC yet (no trustline).
  for (const i of [10, 11, 12]) evidenceByDestination[rows[i].destination] =
    { exists: true, trustline: false, ledger: 6432314, fetchedAtMs: nowMs };
  const classified = classifyOperatorBatch(rows, { evidenceByDestination, nowMs });
  const byId = new Map(classified.rows.map(r => [r.id, r]));

  const outcome = (id, status, plain, technical, action, evidence) =>
    ({ id, status, plain, technical, action, evidence, evidenceLabel: 'SIMULATED' });
  const cases = [
    outcome('pay-1', 'CONFIRMED', 'Marketplace seller paid normally.',
      'validate GO -> reserve -> unsigned handoff -> ledger proof',
      'No operator action needed.', 'simulated receipt + ledger reference'),
    outcome('pay-11', 'BLOCKED', 'Recipient cannot receive USDC yet.',
      'TRUSTLINE_MISSING (op_no_trust if submitted)',
      'Ask recipient to add the USDC trustline, then re-validate. Do not sign yet.',
      'preflight evidence; transaction prevented, never attempted'),
    outcome('pay-21', 'BLOCKED', 'Payout account does not have enough available USDC.',
      'INSUFFICIENT_AVAILABLE_BALANCE (op_underfunded if submitted)',
      'Top up or reduce the batch, then re-validate. Do not sign yet.',
      'balance/reserve evidence; transaction prevented, never attempted'),
    outcome('pay-1-duplicate', 'DUPLICATE_REJECTED', 'Same payout submitted twice; second attempt stopped.',
      'same sender + idempotency key already reserved',
      'No action: the original payout stands, nobody is paid twice.',
      'duplicate-guard reservation record'),
    outcome('pay-31', 'UNKNOWN_RECOVERED', 'Network response was lost after submission.',
      'UNKNOWN investigated by transaction hash; ledger proof found',
      'Do not resubmit. Praesidium reconciles from ledger evidence.',
      'hash lookup result; zero reissues'),
    outcome('pay-32', 'UNKNOWN', 'Outcome still cannot be proven.',
      'UNKNOWN: no authoritative ledger evidence yet',
      'Wait and re-check by hash. Never blind-retry an UNKNOWN payment.',
      'explicit UNKNOWN state; no settlement claimed'),
    outcome('pay-41', 'FAILED', 'Payment reached the ledger and failed.',
      'failed settlement with operation result code',
      'Fix the root cause, then create a new reviewed payout if still owed.',
      'failed ledger result; not counted as paid'),
    outcome('pay-1-receipt', 'VERIFIED', 'Anyone can check the settlement receipt offline.',
      'canonical receipt + SHA-256 hash chain + pinned issuer signature',
      'Share the evidence bundle; verification needs no Praesidium backend.',
      'offline verifier result; integrity, not a payment guarantee'),
  ];

  const dashboard = {
    evidenceLabel: 'SIMULATED',
    asset: 'USDC', amountEach,
    totalRecipients: 500,
    totalPayoutAmount: String(500 * Number(amountEach)),
    readyPayments: 495,
    blockedPayments: 5,
    duplicateAttemptsRejected: 1,
    unknownPayments: 1,
    unknownRecovered: 1,
    confirmedSettlements: 492,
    failedPayments: 2,
    preventedBeforeSigning: 5,
    attemptedPayments: 495,
    reconciliation: '492 confirmed + 2 failed + 1 UNKNOWN = 495 attempted; 5 prevented before signing; 500 total',
    riskSummary: classified.summary,
    trustlineBlocked: ['pay-11', 'pay-12', 'pay-13'].filter(id => byId.get(id)?.riskClass === 'BLOCKED').length,
    operatorPerspective: 'Marketplace payout operator paying 500 sellers; every seller is accounted for exactly once, and no uncertain payout is retried blind.',
    // Financial exposure is arithmetic on the simulated batch only:
    // amounts prevented/rejected/unproven, never claimed savings.
    financialExposure: {
      totalBatchAmount: String(500 * Number(amountEach)),
      confirmedAmount: String(492 * Number(amountEach)),
      preventedBeforeSigningAmount: String(5 * Number(amountEach)),
      duplicateExposureRejectedAmount: String(1 * Number(amountEach)),
      unknownUnprovenAmount: String(1 * Number(amountEach)),
      failedAmount: String(2 * Number(amountEach)),
      note: 'Simulated exposure accounting only; not customer savings or a financial outcome claim.',
    },
    recoveryDecisions: [
      { id: 'pay-31', decision: 'RECOVERED_BY_HASH', action: 'Investigate by transaction hash; ledger proof found; zero reissues.' },
      { id: 'pay-32', decision: 'HOLD_UNKNOWN', action: 'No authoritative ledger evidence yet; wait and re-check by hash; never blind-retry.' },
      { id: 'pay-41', decision: 'ESCALATE_FAILED', action: 'Fix root cause, then create a new reviewed payout if still owed.' },
    ],
    reconciliationOutput: {
      accountedFor: 500, confirmed: 492, failed: 2, unknown: 1,
      preventedBeforeSigning: 5, duplicateAttemptsRejected: 1,
      balanced: 492 + 2 + 1 + 5 === 500,
    },
    limits: [
      'Simulated scenario: no transaction was signed, submitted, or settled by this demo.',
      'SAFE/GO is not a guarantee; it means no deterministic rule fired on supplied evidence.',
      'UNKNOWN is never confirmed and never automatically reissued.',
      'Pilot 0, independent reviewer 0: market demand is not yet proven by a customer.',
    ],
  };
  // Independently verifiable receipt for this simulated batch: a
  // canonical summary anyone can re-hash offline. It proves the
  // summary was not altered; it does not prove any payment settled.
  const canonicalReceipt = [
    'stellar-praesidium/market-fit-demo/v1', 'evidence=SIMULATED',
    `recipients=${dashboard.totalRecipients}`, `asset=${dashboard.asset}`,
    `total=${dashboard.totalPayoutAmount}`, `confirmed=${dashboard.confirmedSettlements}`,
    `failed=${dashboard.failedPayments}`, `unknown=${dashboard.unknownPayments}`,
    `prevented=${dashboard.preventedBeforeSigning}`,
    `duplicateRejected=${dashboard.duplicateAttemptsRejected}`,
  ].join('|');
  dashboard.receipt = {
    canonical: canonicalReceipt,
    sha256: sha256Hex(canonicalReceipt),
    verify: 'Recompute SHA-256 over `canonical` offline; a match proves summary integrity only, not settlement.',
  };
  return { positioning: MARKET_FIT_POSITIONING, dashboard, cases };
}

export function formatMarketFitDemo(demo) {
  const d = demo.dashboard;
  const lines = [
    demo.positioning.headline,
    demo.positioning.subtitle,
    `Evidence: ${d.evidenceLabel} (real testnet: npm run operator:100)`,
    `Batch: ${d.totalRecipients} recipients, ${d.totalPayoutAmount} ${d.asset} total`,
    `Ready ${d.readyPayments} | Blocked ${d.blockedPayments} | Duplicate rejected ${d.duplicateAttemptsRejected}`,
    `Confirmed ${d.confirmedSettlements} | Failed ${d.failedPayments} | UNKNOWN ${d.unknownPayments} (recovered ${d.unknownRecovered})`,
    `Reconciliation: ${d.reconciliation}`,
    `Exposure (${d.asset}, simulated): confirmed ${d.financialExposure.confirmedAmount} | prevented ${d.financialExposure.preventedBeforeSigningAmount} | duplicate rejected ${d.financialExposure.duplicateExposureRejectedAmount} | UNKNOWN unproven ${d.financialExposure.unknownUnprovenAmount} | failed ${d.financialExposure.failedAmount}`,
    ...d.recoveryDecisions.map(r => `Recovery ${r.id}: ${r.decision} — ${r.action}`),
    `Receipt SHA-256: ${d.receipt.sha256} (integrity only, not settlement proof)`,
    '',
    ...demo.cases.map(c => `[${c.status}] ${c.plain} Action: ${c.action} (${c.evidenceLabel})`),
  ];
  return lines.join('\n');
}

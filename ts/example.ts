// TypeScript consumer example for the Stellar Aegis declarations
// (types/aegis.d.ts). Type-check only: `npm run typecheck`.
// The Rust kernel remains the decision authority; these types cover
// the JS transport surface and never override Rust verdicts.
import {
  aggregateRisk, inspectTransaction, preSigningDecision,
  validateDestination, DuplicateGuard, MemoryGuardStore,
  type Payout, type RiskVerdict, type Decision,
} from 'stellar-aegis';
import {
  detectTransactionThreats, analyzeOperationThreats,
  ACCOUNT_FLAG_NAMES, type ThreatReport, type ThreatFinding,
} from 'stellar-aegis/top5';

const verdict: RiskVerdict = aggregateRisk(['info', 'risky']);
const dest = validateDestination(
  'GDJEHHB2ZSHBCEDPSMW6ESQXO4W7ECT2A7VRHKHIPEYW6NXMTVSA37XJ');
if (!dest.ok) throw new Error(dest.errors.join('; '));

const payout: Payout = {
  sender: 'GDJEHHB2ZSHBCEDPSMW6ESQXO4W7ECT2A7VRHKHIPEYW6NXMTVSA37XJ',
  destination: 'GAVTVU3IPSDNLUYVG6BKZR7QAV5F4WQUXXRFFPL2LK3OFMNSFFK6BQGP',
  asset: 'XLM', amount: '5.0000000', memo: 'pay-1',
  idempotencyKey: 'order-1',
};
const guard = new DuplicateGuard(new MemoryGuardStore());
const reserved: boolean = guard.reserve(payout, 'operator').reserved;

// Envelope inspection with a declared payment intent: an undeclared
// invokeHostFunction / signer change / clawback in the envelope is a
// fact-level mismatch and blocks the pre-signing decision.
declare const envelopeXdr: string;
const inspection = inspectTransaction(envelopeXdr, {
  networkPassphrase: 'Test SDF Network ; September 2015',
  intent: { destination: payout.destination, asset: 'XLM', amount: '5' },
  currentLedger: 6_000_000,
});
const decision: Decision = preSigningDecision({
  inspection, alreadyExecuted: false, evidenceValid: true,
}).decision;

// Threat report: facts (observed / intent mismatch) are labelled
// separately from heuristics (dangerous surface, undeclared).
const threats = detectTransactionThreats(envelopeXdr, {
  networkPassphrase: 'Test SDF Network ; September 2015',
  intent: { allowInvokeHostFunction: true,
    allowedContracts: ['CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4'],
    expectedAuthAddresses: [payout.sender as string] },
});
if (threats.riskScore !== null) {
  const report: ThreatReport = threats;
  const factFindings: ThreatFinding[] = report.findings
    .filter((f) => f.basis === 'fact');
  console.log(report.severity, factFindings.map((f) => f.code));
}
const pure: ThreatReport = analyzeOperationThreats(
  inspection.info?.operations ?? [],
  { source: inspection.info?.source ?? null });
console.log(verdict, reserved, decision, pure.riskScore,
  ACCOUNT_FLAG_NAMES[8]);

// Negative checks: the declarations must reject these.
// @ts-expect-error amount must be a string, not a number
const badPayout: Payout = { destination: 'G', asset: 'XLM', amount: 5 };
// @ts-expect-error verdict is a closed union
const badVerdict: RiskVerdict = 'MAYBE';
// @ts-expect-error basis is 'fact' | 'heuristic'
const badBasis: ThreatFinding['basis'] = 'guess';
console.log(badPayout, badVerdict, badBasis);

// V2 surfaces: staged proof verification never upgrades trust, and the
// outcomes/sweep reports carry their dangerous-error counts explicitly.
import {
  verifyPublicVerificationPackageStaged, runSentinelOutcomes,
  runDistributed2Sweep, validateApiKey, type SentinelDecision,
} from 'stellar-aegis';
declare const packageJson: string;
const staged = verifyPublicVerificationPackageStaged(packageJson);
const anchored: boolean = staged.anchored;
const outcomes = runSentinelOutcomes({ variantsPerClass: 1 });
const falseAllow: number = outcomes.falseAllow;
const sweep = runDistributed2Sweep({ seeds: ['ts'], nodeCounts: [3],
  payoutCounts: [20] });
const sweepOk: boolean = sweep.ok;
const key: string | null = validateApiKey('example-key');
const sentinelDecision: SentinelDecision = 'UNKNOWN';
console.log(anchored, falseAllow, sweepOk, key !== null, sentinelDecision);

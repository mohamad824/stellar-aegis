// Elite demo — the three signature capabilities in ONE flow:
//
//   1. Payment Firewall        (src/top5.mjs evaluateFirewall)
//   2. Recovery Autopilot      (src/top5.mjs RecoveryAutopilot)
//   3. Proof-of-Payment Cert.  (src/top5.mjs issue/verifyCertificate)
//
// Flow: payment prepared -> destination-substituted envelope BLOCKED by
// the firewall -> autopilot holds (never blind-retries) and emits a
// repair plan -> explicit operator approval -> revalidation ALLOW ->
// certificate issued -> independent verifier (src/verifier.mjs)
// validates the evidence bundle -> tampered copies rejected.
//
// HONEST LABELS: this is an offline SIMULATION. Envelopes are built
// with the Stellar TESTNET passphrase so the XDR is real, but nothing
// is signed, submitted, or settled, and no network is contacted. The
// certificate therefore binds a *decision* (ready for human signing),
// NOT a proven payment. Real testnet evidence lives separately in
// docs/TESTNET-EVIDENCE-10.json and is not produced by this demo.
// Exit code 0 only if every assertion in the flow holds.
import * as S from '@stellar/stellar-sdk';
import { inspectTransaction, preSigningDecision, evaluateFirewall,
  detectThreats, RecoveryAutopilot, issueCertificate,
  verifyCertificate } from '../src/top5.mjs';
import { buildUnsigned } from '../src/engines/planner.mjs';
import { DuplicateGuard, MemoryGuardStore } from '../src/engines/guard.mjs';
import { sealReceipt } from '../src/evidence-receipt.mjs';
import { buildEvidenceBundle, verifyEvidence } from '../src/verifier.mjs';
import { generateOperatorKeyPair, issueApproval, signPolicy,
  policyDigestOf } from '../src/operator-auth.mjs';

const enc = b => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, b));
export const ELITE_FIXTURE = Object.freeze({
  source: enc(11), destination: enc(12), attacker: enc(13),
  amount: '25', asset: 'XLM', memo: 'elite-demo',
  idempotencyKey: 'elite-demo-1', sequence: '100',
  networkPassphrase: S.Networks.TESTNET,
});

export async function runEliteDemo({ log = () => {} } = {}) {
  const f = ELITE_FIXTURE;
  const steps = [];
  const step = (name, detail, data = {}) => {
    steps.push({ name, detail, ...data });
    log(`[${steps.length}] ${name}: ${detail}`);
  };
  const check = (cond, msg) => { if (!cond) throw new Error(`elite demo assertion failed: ${msg}`); };
  log('Stellar Praesidium elite demo — SIMULATION (offline, testnet passphrase,');
  log('nothing signed/submitted/settled, no network). Three signatures, one flow.');

  const intent = { source: f.source, destination: f.destination,
    asset: f.asset, amount: f.amount, memo: f.memo,
    sequence: String(BigInt(f.sequence) + 1n),
    networkPassphrase: f.networkPassphrase,
    allowedOperationTypes: ['payment'] };
  const policy = { destinationAllowlist: [f.destination],
    assetAllowlist: ['XLM'], maxAmount: 100, requiredApprovals: 1 };
  // Ephemeral demo operator key (generated in-process, never stored;
  // production keys live outside the repo). It signs the policy, the
  // approval, and the certificate; only its public key is exposed.
  const operator = generateOperatorKeyPair();
  const trustedApprovers = { 'demo-operator': operator.publicKeyHex };
  const signedPolicy = signPolicy(policy,
    { signerId: 'demo-operator', privateKey: operator.privateKeyPem,
      expiresAtMs: Date.now() + 3600_000 });
  const buildPayment = destination => buildUnsigned({
    source: f.source, sequence: f.sequence, memo: f.memo,
    networkPassphrase: f.networkPassphrase,
    operations: [S.Operation.payment({ destination,
      asset: S.Asset.native(), amount: f.amount })] });

  // 1. Payment prepared: unsigned envelope to the intended destination.
  const preparedXdr = buildPayment(f.destination);
  const prepared = inspectTransaction(preparedXdr,
    { networkPassphrase: f.networkPassphrase, intent });
  check(prepared.ok, `prepared envelope must match intent (${prepared.findings})`);
  step('prepare',
    `unsigned payment ${f.amount} XLM to intended destination; fingerprint ${prepared.fingerprint.slice(0, 16)}…`,
    { fingerprint: prepared.fingerprint, envelopeHash: prepared.info.hash });

  // 2. Signature 1 — Payment Firewall BLOCKS destination substitution.
  //    Even WITH an operator approval present, the allowlist wins.
  const substitutedXdr = buildPayment(f.attacker);
  const substituted = inspectTransaction(substitutedXdr,
    { networkPassphrase: f.networkPassphrase, intent });
  check(substituted.findings.includes('DESTINATION_SUBSTITUTION'),
    'substituted envelope must be flagged DESTINATION_SUBSTITUTION');
  const firewallBlock = evaluateFirewall(policy, substituted,
    { signedPolicy, trustedPolicySigners: trustedApprovers,
      trustedApprovers, approvals: [] });
  check(firewallBlock.decision === 'DENY',
    `firewall must DENY substituted destination, got ${firewallBlock.decision}`);
  const gateBlock = preSigningDecision({ inspection: substituted,
    alreadyExecuted: false, evidenceValid: true });
  check(gateBlock.decision === 'DENY', 'pre-signing gate must DENY substitution');
  const threats = detectThreats([{ sender: f.source, destination: f.attacker,
    expectedDestination: f.destination, asset: f.asset, amount: f.amount,
    idempotencyKey: f.idempotencyKey }]);
  check(threats.severity === 'critical', 'threat detector must rate substitution critical');
  step('firewall_block',
    `BLOCK (DENY ${firewallBlock.reasons.join(',')}) — substituted destination never reaches a signer; threat riskScore=${threats.riskScore} (${threats.severity})`,
    { decision: 'DENY', block: true, reasons: firewallBlock.reasons,
      findings: substituted.findings, riskScore: threats.riskScore });

  // 3. Signature 2 — Recovery Autopilot: the blocked payment has no
  //    ledger record (it was never submitted), so the autopilot holds
  //    UNKNOWN / WAIT_NO_RETRY instead of blind-retrying, and the
  //    repair plan is explicit, unsigned, approval-gated.
  const autopilot = new RecoveryAutopilot({
    lookup: async () => null, // simulated lookup: no ledger record exists
  });
  autopilot.track(f.idempotencyKey, { hash: substituted.info.hash });
  const reconciled = await autopilot.reconcile(f.idempotencyKey);
  check(reconciled.state === 'UNKNOWN' && reconciled.action === 'WAIT_NO_RETRY',
    'autopilot must hold UNKNOWN and never blind-retry');
  const repairPlan = [
    { step: 1, action: 'discard_substituted_envelope',
      why: 'Envelope pays a non-allowlisted destination; it must never be signed.',
      requiresHumanApproval: true, signed: false },
    { step: 2, action: 'rebuild_payment_to_allowlisted_destination',
      destination: f.destination, amount: f.amount, asset: f.asset,
      requiresHumanApproval: true, signed: false },
    { step: 3, action: 'revalidate_intent_firewall_and_gate',
      why: 'Re-inspection + firewall + pre-signing gate must all pass before any signer sees it.',
      requiresHumanApproval: true, signed: false },
  ];
  step('autopilot_repair_plan',
    `autopilot ${reconciled.state}/${reconciled.action} (no blind retry); repair plan ${repairPlan.length} unsigned steps, each requiresHumanApproval`,
    { state: reconciled.state, action: reconciled.action,
      repairActions: repairPlan.map(s => s.action) });

  // 4. Explicit approval gate: without approval the repaired payment is
  //    REAPPROVAL_REQUIRED; only the named operator approval advances it.
  const repairedXdr = buildPayment(f.destination);
  const repaired = inspectTransaction(repairedXdr,
    { networkPassphrase: f.networkPassphrase, intent });
  check(repaired.ok, 'repaired envelope must match intent');
  const withoutApproval = evaluateFirewall(policy, repaired,
    { signedPolicy, trustedPolicySigners: trustedApprovers,
      trustedApprovers, approvals: [] });
  check(withoutApproval.decision === 'REAPPROVAL_REQUIRED',
    `no approval must mean REAPPROVAL_REQUIRED, got ${withoutApproval.decision}`);
  const approval = issueApproval(
    { approverId: 'demo-operator',
      subjectFingerprint: repaired.fingerprint,
      policyDigest: policyDigestOf(policy),
      expiresAtMs: Date.now() + 600_000 },
    { privateKey: operator.privateKeyPem });
  const firewallAllow = evaluateFirewall(policy, repaired,
    { signedPolicy, trustedPolicySigners: trustedApprovers,
      trustedApprovers, approvals: [approval] });
  check(firewallAllow.decision === 'ALLOW',
    `approved repaired payment must ALLOW, got ${firewallAllow.decision}`);
  const gateAllow = preSigningDecision({ inspection: repaired,
    policy: { destinationAllowlist: policy.destinationAllowlist,
      assetAllowlist: policy.assetAllowlist, maxAmount: policy.maxAmount },
    alreadyExecuted: false, evidenceValid: true });
  check(gateAllow.decision === 'ALLOW', 'pre-signing gate must ALLOW repaired payment');
  step('approval_and_revalidation',
    `without approval: REAPPROVAL_REQUIRED; Ed25519-signed approval by ${approval.approverId} (ephemeral demo key) -> firewall ALLOW + gate ALLOW; still unsigned, human signer is outside Aegis`,
    { withoutApproval: withoutApproval.decision,
      firewall: firewallAllow.decision, gate: gateAllow.decision });

  // 5. Anti-duplicate reservation binds the approved payout exactly once.
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const payout = { sender: f.source, destination: f.destination,
    asset: f.asset, amount: f.amount, memo: f.memo,
    idempotencyKey: f.idempotencyKey };
  const reservation = guard.reserve(payout, 'demo-operator');
  check(reservation.reserved, 'payout must reserve exactly once');
  const duplicate = guard.reserve(payout, 'demo-operator');
  check(duplicate.reserved === false && duplicate.blocked,
    'duplicate reservation must be blocked');
  step('reserve',
    `reserved once (${reservation.reservationId}); duplicate attempt blocked`,
    { reservationId: reservation.reservationId, duplicateBlocked: true });

  // 6. Evidence receipt + bundle. Status stays UNKNOWN / not_proven:
  //    nothing was submitted, so no settlement is claimed.
  const nowMs = Date.now();
  const receipt = sealReceipt({
    paymentId: f.idempotencyKey, sender: f.source,
    destination: f.destination, asset: f.asset, amount: f.amount,
    memo: f.memo, idempotencyKey: f.idempotencyKey,
    preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
    status: 'UNKNOWN', transactionHash: null, operationIndex: null,
    ledger: null, ledgerVerificationResult: 'not_proven',
    recoveryActions: repairPlan.map(s => s.action),
    reconciliationResult: 'unknown_not_submitted',
    issuedAtMs: nowMs, evidenceFetchedAtMs: nowMs,
    evidenceFreshnessMs: 600000,
  });
  const bundle = buildEvidenceBundle([receipt],
    { network: 'testnet', exportedAtMs: nowMs });

  // 7. Signature 3 — Proof-of-Payment Certificate. Here it binds the
  //    approved decision + evidence head; destination is hashed, and
  //    status says NOT_SETTLED because this demo settles nothing.
  const certificate = issueCertificate({
    txHash: repaired.info.hash, // unsigned-envelope hash, not a ledger tx
    network: 'testnet-passphrase-simulated-not-submitted',
    ledger: null, reservationId: reservation.reservationId,
    asset: f.asset, amount: f.amount, destination: f.destination,
    status: 'READY_FOR_HUMAN_SIGNING_NOT_SETTLED',
    evidenceHash: bundle.headDigest,
  }, { signer: { issuerId: 'demo-operator',
    privateKey: operator.privateKeyPem } });
  const certificateTrustedIssuers =
    { 'demo-operator': operator.publicKeyHex };
  check(!JSON.stringify(certificate).includes(f.destination),
    'certificate must hash the destination, not embed it');
  step('certificate',
    `certificate ${certificate.certificateId} issued, destination hashed, status=${certificate.status} (decision bound, payment NOT proven)`,
    { certificateId: certificate.certificateId, digest: certificate.digest });

  // 8. Independent verifier: re-derives everything from the exported
  //    bundle + certificate alone (no trust in this demo process).
  const bundleVerdict = verifyEvidence(bundle,
    { nowMs, expectedHead: bundle.headDigest, expectedCount: 1,
      expectedNetwork: 'testnet' });
  check(bundleVerdict.status === 'VERIFIED',
    `independent verifier must VERIFY bundle, got ${bundleVerdict.status}: ${bundleVerdict.errors}`);
  const certVerdict = verifyCertificate(certificate,
    { trustedIssuers: certificateTrustedIssuers });
  check(certVerdict.result === 'VERIFIED', 'certificate must verify');
  step('independent_verifier',
    `bundle VERIFIED against anchored head; certificate VERIFIED; disclaimer: ${bundleVerdict.disclaimer}`,
    { bundleStatus: bundleVerdict.status, certStatus: certVerdict.result });

  // 9. Tamper is rejected on both surfaces.
  const tamperedCert = verifyCertificate({ ...certificate, amount: '2500' },
    { trustedIssuers: certificateTrustedIssuers });
  check(tamperedCert.result === 'INVALID', 'tampered certificate must be INVALID');
  const tamperedBundle = structuredClone(bundle);
  tamperedBundle.receipts[0].receipt.amount = '2500.0000000';
  const tamperedVerdict = verifyEvidence(tamperedBundle,
    { nowMs, expectedHead: bundle.headDigest, expectedCount: 1 });
  check(tamperedVerdict.status === 'INVALID',
    `tampered bundle must be INVALID, got ${tamperedVerdict.status}`);
  step('tamper_rejected',
    `certificate amount tamper -> INVALID (${tamperedCert.reasons.join(',')}); bundle amount tamper -> INVALID (${tamperedVerdict.errors[0]})`,
    { certTamper: tamperedCert.result, bundleTamper: tamperedVerdict.status });

  const result = {
    demo: 'stellar-aegis elite (firewall + autopilot + certificate)',
    simulated: true, live: false, networkContacted: false,
    signed: false, submitted: false, settled: false,
    networkLabel: 'testnet passphrase, offline simulation — not a testnet transaction',
    steps, certificate, certificateTrustedIssuers,
    bundleHead: bundle.headDigest,
    reservationId: reservation.reservationId,
    honestLimit: 'Simulation proves the three signature controls compose and fail closed; '
      + 'it does not prove a payment. Real testnet evidence: docs/TESTNET-EVIDENCE-10.json. '
      + 'Pilot 0, independent reviewer 0.',
  };
  log('Done. BLOCK -> repair+approval -> ALLOW -> certificate -> VERIFIED -> tamper INVALID. Settled=false.');
  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const json = process.argv.includes('--json');
  runEliteDemo({ log: json ? () => {} : console.log })
    .then(r => { if (json) console.log(JSON.stringify(r, null, 2)); })
    .catch(e => { console.error(e.message); process.exit(1); });
}

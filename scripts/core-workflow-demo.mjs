// Primary product demo: VALIDATE -> PROTECT -> RECOVER -> VERIFY.
// SIMULATED ledger evidence, labeled; real testnet proof is
// `npm run operator:100` and `npm run pilot:validation`.
import { normalizePaymentInstruction, evaluatePolicy,
  CrossSystemIdempotencyGuard, reconcileIndependent,
  issueVerifiableReceipt, verifyVerifiableReceipt,
  ExecutionAuthorizationGate } from '../src/ecosystem.mjs';

export function runCoreWorkflowDemo() {
  const policy = { version: 'marketplace-v1', maxPerTransaction: '100',
    assetAllowlist: ['USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'],
    networkAllowlist: ['testnet'], requiredApprovals: 1, roleSeparation: true };
  const ins = normalizePaymentInstruction({ externalSystem: 'marketplace',
    externalId: 'seller-001', sender: 'GSELLEROPS', destination: 'GSELLER001',
    asset: policy.assetAllowlist[0], amount: '25.00', network: 'testnet',
    idempotencyKey: 'payout-2026-12-seller-001', initiatedBy: 'ops-lead' });
  const decision = evaluatePolicy(policy, ins, { approvals: [
    { approver: 'finance-approver', instructionFingerprint: ins.fingerprint }] });
  const guard = new CrossSystemIdempotencyGuard();
  const first = guard.reserveInstruction(ins);
  const duplicate = guard.reserveInstruction(ins);
  const gate = new ExecutionAuthorizationGate();
  const issued = gate.issue({ instruction: ins, policyDecision: decision });
  const consumed = gate.consume(issued.authorization, ins);
  const replay = gate.consume(issued.authorization, ins);
  const unknown = reconcileIndependent([ins],
    [{ paymentIdentity: ins.paymentIdentity, status: 'UNKNOWN', txHash: 'sim-tx-1' }]);
  const evidence = { paymentIdentity: ins.paymentIdentity, successful: true,
    destination: ins.destination, asset: ins.asset, amount: ins.amount,
    txHash: 'sim-tx-1', ledger: 1, operationIndex: 0 };
  const settled = reconcileIndependent([ins], [evidence]);
  const receipt = issueVerifiableReceipt({ instruction: ins,
    reconciliation: settled.rows[0], ledgerEvidence: evidence });
  const verified = verifyVerifiableReceipt(receipt, evidence);
  const tampered = verifyVerifiableReceipt(
    { ...receipt, instructed: { ...receipt.instructed, amount: '250.00' } }, evidence);
  return { label: 'SIMULATED', workflow: 'VALIDATE -> PROTECT -> RECOVER -> VERIFY',
    scenarios: [
      { name: 'valid payout', outcome: 'SAFE TO PROCEED', why: 'Policy allowed it and duplicate payment protection reserved it once.', policy: decision.decision, reserved: first.reserved,
        authorizationConsumed: consumed.consumed },
      { name: 'duplicate payout', outcome: 'BLOCKED', why: 'The same payment identity was already reserved; paying again is refused.', reserved: duplicate.reserved, detail: duplicate.outcome },
      { name: 'UNKNOWN outcome', outcome: 'OUTCOME UNCERTAIN — RECOVERY NOT SAFE', why: 'No ledger proof yet, so a blind retry could pay twice; investigate by hash first.', status: unknown.rows[0].status,
        blindRetry: false, authorizationReplay: replay.outcome },
      { name: 'successful settlement', outcome: 'VERIFIED', why: 'Ledger evidence matches destination, asset, and amount; receipt issued.', status: settled.rows[0].status,
        receipt: verified },
      { name: 'tampered evidence', outcome: 'BLOCKED', why: 'Modified receipt fails independent verification.', receipt: tampered },
    ] };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const r = runCoreWorkflowDemo();
  console.log(`${r.label} ${r.workflow}`);
  for (const s of r.scenarios) console.log(JSON.stringify(s));
}

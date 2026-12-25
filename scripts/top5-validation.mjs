#!/usr/bin/env node
// Top-5 validation program: 12 scenarios, machine-readable output.
// Labels are honest per scenario: real-testnet-evidence scenarios refetch
// recorded operator-run testnet hashes from Horizon; the rest execute the
// shipped engines locally and are labelled simulation/integration.
// Operator-run; not independent validation. Pilot 0, reviewer 0.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizePaymentInstruction, evaluatePolicy,
  CrossSystemIdempotencyGuard, reconcileIndependent,
  issueVerifiableReceipt, verifyVerifiableReceipt,
  ExecutionAuthorizationGate } from '../src/ecosystem.mjs';
import { DuplicateGuard, FileGuardStore } from '../src/engines/guard.mjs';

const ASSET = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const policy = { version: 'marketplace-v1', maxPerTransaction: '100',
  assetAllowlist: [ASSET], networkAllowlist: ['testnet'],
  requiredApprovals: 1, roleSeparation: true };
const mkIns = (id = 'seller-001', amount = '25.00') =>
  normalizePaymentInstruction({ externalSystem: 'marketplace', externalId: id,
    sender: 'GSELLEROPS', destination: 'GSELLER001', asset: ASSET, amount,
    network: 'testnet', idempotencyKey: `payout-${id}`, initiatedBy: 'ops-lead' });
const approve = ins => evaluatePolicy(policy, ins, { approvals: [
  { approver: 'finance-approver', instructionFingerprint: ins.fingerprint }] });
const evidenceFor = (ins, over = {}) => ({ paymentIdentity: ins.paymentIdentity,
  successful: true, destination: ins.destination, asset: ins.asset,
  amount: ins.amount, txHash: 'sim-tx-1', ledger: 1, operationIndex: 0, ...over });

async function refetchTestnet(hash) {
  const r = await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`);
  if (!r.ok) return { hash, found: false, httpStatus: r.status };
  const j = await r.json();
  return { hash, found: true, successful: j.successful, ledger: j.ledger };
}

export async function runTop5Validation({ fetchTestnet = true } = {}) {
  const scenarios = [];
  const add = (id, name, kind, expected, actual, pass, extra = {}) =>
    scenarios.push({ id, name, kind, expected, actual, status: pass ? 'PASS' : 'FAIL', ...extra });

  // 1. Real testnet transaction (SDP live deployment, operator-run, recorded).
  const sdpHash = 'b39c8a7417170bceb92d8ca52a28583f35fba8d62af8f8d8af2bc249fece05c5';
  if (fetchTestnet) {
    const t = await refetchTestnet(sdpHash);
    add(1, 'real Stellar testnet transaction', 'real-testnet-evidence',
      'recorded SDP payment hash successful on Horizon testnet',
      JSON.stringify(t), t.found && t.successful === true && t.ledger === 6434451,
      { txHash: sdpHash, ledger: t.ledger ?? null, network: 'testnet' });
  } else {
    add(1, 'real Stellar testnet transaction', 'real-testnet-evidence',
      'refetch skipped by caller', 'NOT RUN', false, { txHash: sdpHash });
  }

  const ins = mkIns();
  // 2. Failed payment: ledger evidence unsuccessful -> FAILED, never settled.
  const failed = reconcileIndependent([ins],
    [evidenceFor(ins, { successful: false })]).rows[0];
  add(2, 'failed payment', 'simulation', 'FAILED_ON_LEDGER', failed.status,
    failed.status === 'FAILED_ON_LEDGER');

  // 3. Duplicate attempt.
  const guard = new CrossSystemIdempotencyGuard();
  const first = guard.reserveInstruction(ins);
  const dup = guard.reserveInstruction(ins);
  add(3, 'duplicate payment attempt', 'integration',
    'first reserved, duplicate refused',
    `first=${first.reserved} duplicate=${dup.reserved}/${dup.outcome}`,
    first.reserved === true && dup.reserved === false);

  // 4. UNKNOWN outcome: no blind retry.
  const unknown = reconcileIndependent([ins],
    [{ paymentIdentity: ins.paymentIdentity, status: 'UNKNOWN', txHash: 'sim-tx-1' }]).rows[0];
  add(4, 'UNKNOWN outcome', 'simulation', 'UNRESOLVED_UNKNOWN, no blind retry',
    unknown.status, unknown.status === 'UNRESOLVED_UNKNOWN');

  // 5. Delayed ledger visibility: absent -> unresolved; present -> settled.
  const absent = reconcileIndependent([ins], []).rows[0];
  const present = reconcileIndependent([ins], [evidenceFor(ins)]).rows[0];
  add(5, 'delayed ledger visibility', 'simulation',
    'absent unresolved, present SETTLED_VERIFIED',
    `${absent.status} -> ${present.status}`,
    absent.status !== 'SETTLED_VERIFIED' && present.status === 'SETTLED_VERIFIED');

  // 6. Conflicting evidence: amount mismatch never settles.
  const conflict = reconcileIndependent([ins],
    [evidenceFor(ins, { amount: '250.00' })]).rows[0];
  add(6, 'conflicting evidence source', 'simulation',
    'mismatch detected, not settled', conflict.status,
    conflict.status !== 'SETTLED_VERIFIED');

  // 7. Tampered receipt rejected; valid receipt without ledger UNVERIFIED.
  const settled = reconcileIndependent([ins], [evidenceFor(ins)]).rows[0];
  const receipt = issueVerifiableReceipt({ instruction: ins,
    reconciliation: settled, ledgerEvidence: evidenceFor(ins) });
  const tampered = verifyVerifiableReceipt(
    { ...receipt, instructed: { ...receipt.instructed, amount: '250.00' } },
    evidenceFor(ins));
  const noLedger = verifyVerifiableReceipt(receipt, null);
  add(7, 'tampered receipt', 'integration', 'INVALID; no-ledger UNVERIFIED',
    `${tampered.integrity}/${noLedger.settlement}`,
    tampered.integrity === 'INVALID' && noLedger.settlement === 'UNVERIFIED');

  // 8. Restart recovery: file-backed guard survives a new process object.
  const dir = mkdtempSync(join(tmpdir(), 'praesidium-top5-'));
  try {
    const path = join(dir, 'guard.json');
    const g1 = new CrossSystemIdempotencyGuard(
      new DuplicateGuard(new FileGuardStore(path)));
    const r1 = g1.reserveInstruction(ins);
    const g2 = new CrossSystemIdempotencyGuard(
      new DuplicateGuard(new FileGuardStore(path)));
    const r2 = g2.reserveInstruction(ins);
    add(8, 'restart recovery', 'integration',
      'reservation survives restart, duplicate refused',
      `first=${r1.reserved} afterRestart=${r2.reserved}`,
      r1.reserved === true && r2.reserved === false);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // 9. Concurrent requests: exactly one winner.
  const cg = new CrossSystemIdempotencyGuard();
  const results = await Promise.all(Array.from({ length: 32 },
    async () => cg.reserveInstruction(ins)));
  const winners = results.filter(r => r.reserved).length;
  add(9, 'concurrent payment requests', 'integration', 'exactly 1 of 32 wins',
    `${winners} winner(s)`, winners === 1);

  // 10. Database interruption: store failure fails closed.
  const broken = new CrossSystemIdempotencyGuard(new DuplicateGuard({
    load() { throw new Error('db down'); }, save() { throw new Error('db down'); } }));
  let dbOutcome;
  try { dbOutcome = broken.reserveInstruction(ins).reserved ? 'RESERVED' : 'REFUSED'; }
  catch { dbOutcome = 'REFUSED (threw)'; }
  add(10, 'database interruption', 'integration', 'fail closed, never reserved',
    dbOutcome, dbOutcome.startsWith('REFUSED'));

  // 11. Unauthorized execution: no approval -> policy denies; gate refuses.
  const denied = evaluatePolicy(policy, ins, { approvals: [] });
  add(11, 'unauthorized execution attempt', 'integration', 'policy DENY',
    denied.decision, denied.decision === 'DENY');

  // 12. Expired authorization + replay refused.
  const gate = new ExecutionAuthorizationGate();
  const issued = gate.issue({ instruction: ins, policyDecision: approve(ins),
    ttlMs: 1, nowMs: 1000 });
  const expired = gate.consume(issued.authorization, ins, { nowMs: 5000 });
  const gate2 = new ExecutionAuthorizationGate();
  const issued2 = gate2.issue({ instruction: ins, policyDecision: approve(ins) });
  const consumed = gate2.consume(issued2.authorization, ins);
  const replay = gate2.consume(issued2.authorization, ins);
  add(12, 'expired authorization and replay', 'integration',
    'expired refused; replay refused',
    `expired=${expired.consumed} consumed=${consumed.consumed} replay=${replay.consumed}`,
    expired.consumed === false && consumed.consumed === true &&
    replay.consumed === false);

  const passed = scenarios.filter(s => s.status === 'PASS').length;
  return { program: 'stellar-praesidium top5 validation',
    validation: 'operator-run', pilot: 0, independentReviewer: 0,
    generatedAt: new Date().toISOString(),
    summary: { total: scenarios.length, passed,
      failed: scenarios.length - passed },
    scenarios,
    reproduction: 'npm run validate:top5' };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const report = await runTop5Validation();
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.summary.failed === 0 ? 0 : 1);
}

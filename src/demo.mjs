// DX end-to-end demo — offline, deterministic, honestly labelled.
//
//   validate → reserve → failure/uncertain → recovery → human auth
//   → evidence → independent verifier confirm
//
// Everything runs against an in-memory SIMULATED ledger fixture: no
// network, no keys, nothing signed, nothing submitted, and NO
// fabricated success. The demo ends exactly where a real operator
// would take over — unsigned XDR at READY FOR HUMAN SIGNING, a sealed
// evidence receipt whose status is UNKNOWN / planned_not_proven, and
// an independent verifier confirming the receipt's integrity while
// confirming settlement is NOT proven. A plan is not proof.
import * as S from '@stellar/stellar-sdk';
import { preflight, gatePlan, receipt as aegisReceipt } from './aegis.mjs';
import { validatePaymentInput, KNOWN_NETWORK_PASSPHRASES } from './validate.mjs';
import { classifyTxStatus } from './engines/detector.mjs';
import { diagnoseTx } from './engines/root-cause.mjs';
import { buildUnsigned, assetFromLabel, recoveryPlan } from './engines/planner.mjs';
import { DuplicateGuard, MemoryGuardStore } from './engines/guard.mjs';
import { RecoveryCase } from './engines/recovery-verification.mjs';
import { verifySettlement } from './engines/settlement.mjs';
import { sealReceipt, verifyReceipt, ReceiptReplayRegistry } from './evidence-receipt.mjs';
import { reconcile } from './engines/reconciler.mjs';

const enc = b => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, b));
export const DEMO_FIXTURE = Object.freeze({
  source: enc(1), destination: enc(2), issuer: enc(3),
  assetCode: 'AEGUSD', amount: '25', memo: 'salary',
  idempotencyKey: 'demo-pay-1', ledger: 50000,
});

// In-memory provider with the stellar-gatecheck LedgerProvider shape.
// Fixture data only — `base` is deliberately not a real Horizon URL.
function fixtureProvider({ destinationHasTrustline }) {
  const { source, destination, issuer, assetCode, ledger } = DEMO_FIXTURE;
  const flags = { auth_required: false, auth_revocable: true,
    auth_immutable: false, auth_clawback_enabled: false };
  const issued = balance => ({ asset_type: 'credit_alphanum12', asset_code: assetCode,
    asset_issuer: issuer, balance, limit: '1000.0000000', is_authorized: true });
  const acct = (id, balances) => ({ account_id: id, id, sequence: '100',
    subentry_count: 1, flags, data: {}, balances, home_domain: 'example.com' });
  return {
    kind: 'horizon', network: 'mainnet', base: 'https://fixture.invalid',
    getLatestLedger: async () => ({ sequence: ledger,
      closedAt: new Date().toISOString(), baseReserveInStroops: 5000000 }),
    getAccount: async id => id === destination
      ? acct(id, [{ asset_type: 'native', balance: '10.0000000' },
          ...(destinationHasTrustline ? [issued('0.0000000')] : [])])
      : id === source
        ? acct(id, [{ asset_type: 'native', balance: '100.0000000' }, issued('100.0000000')])
        : acct(id, [{ asset_type: 'native', balance: '10.0000000' }]),
    getBaseReserveStroops: async () => 5000000,
    getFeeEstimate: async () => ({ modeStroops: 100, p90Stroops: 100 }),
  };
}

// A failed-transaction Horizon record fixture: real envelope + result
// XDR (paymentNoTrust), so diagnoseTx decodes genuine XDR — the
// record itself is simulated and labelled as such.
function failedRecordFixture() {
  const { source, destination, issuer, assetCode, amount, memo, ledger } = DEMO_FIXTURE;
  const envelope_xdr = buildUnsigned({ source, sequence: '100', memo,
    operations: [S.Operation.payment({ destination,
      asset: assetFromLabel(`${assetCode}:${issuer}`), amount })] });
  const opResult = S.xdr.OperationResult.opInner(
    S.xdr.OperationResultTr.payment(S.xdr.PaymentResult.paymentNoTrust()));
  const result_xdr = new S.xdr.TransactionResult({ feeCharged: 100n,
    result: S.xdr.TransactionResultResult.txFailed([opResult]),
    ext: S.xdr.TransactionResultExt.v0() }).toXDR('base64');
  return { hash: 'simulated-fixture-hash-not-on-ledger', successful: false,
    ledger: ledger + 1, created_at: new Date().toISOString(),
    fee_charged: 100, envelope_xdr, result_xdr };
}

export async function runDemo({ log = () => {} } = {}) {
  const f = DEMO_FIXTURE;
  const asset = `${f.assetCode}:${f.issuer}`;
  const steps = [];
  const step = (name, detail, data = {}) => {
    steps.push({ name, detail, ...data });
    log(`[${steps.length}] ${name}: ${detail}`);
  };
  log('Stellar Praesidium demo — SIMULATED offline fixture. No network, no keys,');
  log('nothing signed, nothing submitted, no settlement claimed.');

  // 1. Validate (shape first, then GateCheck preflight on the fixture).
  const shape = validatePaymentInput(
    { source: f.source, destination: f.destination, amount: f.amount,
      assetCode: f.assetCode, assetIssuer: f.issuer,
      networkPassphrase: KNOWN_NETWORK_PASSPHRASES.public },
    { expectedNetwork: 'public' });
  if (!shape.ok) throw new Error(`demo fixture failed validation: ${shape.errors.join('; ')}`);
  const pf = await preflight(
    { source: f.source, destination: f.destination, amount: f.amount,
      assetCode: f.assetCode, assetIssuer: f.issuer },
    { provider: fixtureProvider({ destinationHasTrustline: true }) });
  step('validate', `preflight verdict ${pf.verdict} (GO is not a guarantee)`,
    { verdict: pf.verdict, findings: pf.findings.map(x => x.code) });

  // 2. Reserve + final gate on an unsigned payment plan.
  const payout = { sender: f.source, destination: f.destination, asset,
    amount: f.amount, memo: f.memo, idempotencyKey: f.idempotencyKey };
  const plan = { memo: f.memo, idempotencyKey: f.idempotencyKey, steps: [{
    step: 1, action: 'sender_reissues_payments', signer: f.source,
    signerRole: 'sender/operator', sequenceUsed: '100', payments: [payout],
    xdr: buildUnsigned({ source: f.source, sequence: '100', memo: f.memo,
      operations: [S.Operation.payment({ destination: f.destination,
        asset: assetFromLabel(asset), amount: f.amount })] }),
  }] };
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const states = {
    [f.source]: { exists: true, xlm: 100, balances: { [asset]: 100 },
      trustlines: { [asset]: { limit: 1000, balance: 100, authorized: true } }, subentryCount: 1 },
    [f.destination]: { exists: true, xlm: 10, balances: {},
      trustlines: { [asset]: { limit: 1000, balance: 0, authorized: true } }, subentryCount: 1 },
  };
  const gate = gatePlan(plan, { guard, currentSequences: { [f.source]: '100' }, states });
  step('reserve', `reserved ${gate.reserved} payout(s); final gate: ${gate.label}`,
    { reserved: gate.reserved, gateOk: gate.gate.ok, label: gate.label });

  // 3. Failure / uncertain: unknown outcome is HELD, never retried;
  //    a proven on-chain failure is diagnosed from real result XDR.
  const uncertain = classifyTxStatus({ record: null,
    submittedAt: new Date(), maxTime: Math.floor(Date.now() / 1000) + 3600 });
  step('uncertain', `${uncertain.status}, safeToRetry=${uncertain.safeToRetry} — held, not re-issued`,
    { status: uncertain.status, safeToRetry: uncertain.safeToRetry });
  const record = failedRecordFixture();
  const diagnosis = diagnoseTx(record);
  step('failure', `diagnosed ${diagnosis.operations[0].class} (${diagnosis.operations[0].resultCode}) from result XDR`,
    { failureClasses: diagnosis.failureClasses });

  // 4. Recovery: unsigned plan + staged repair verification.
  const recovery = recoveryPlan(diagnosis,
    { sequences: { [f.source]: '101', [f.destination]: '100' } });
  step('recovery', `unsigned recovery plan: ${recovery.steps.map(s => s.action).join(' → ')}`,
    { actions: recovery.steps.map(s => s.action),
      allUnsigned: recovery.steps.every(s => s.signed === false) });

  // 5. Human auth: unauthorized attempts are rejected; only explicit
  //    operator authorization advances the case. Signing itself stays
  //    outside Aegis — the demo never signs.
  const rc = new RecoveryCase(payout, 'op_no_trust');
  rc.classifyRepair();
  const unauthorized = rc.proposeRepair({ operatorAuthorized: false });
  const authorized = rc.proposeRepair({ operatorAuthorized: true });
  const executed = rc.recordRepairExecuted({ operatorId: 'demo-operator',
    repairTxHash: 'simulated-repair-hash-not-on-ledger',
    explicitAuthorization: true });
  const nowMs = Date.now();
  const evidence = {
    sender: { account: f.source, exists: true, sequence: 101, ledger: f.ledger + 2,
      fetchedAtMs: nowMs, balances: [{ asset, balance: '100', limit: '1000',
        authorized: true, authRequired: false }] },
    recipient: { account: f.destination, exists: true, sequence: 101, ledger: f.ledger + 2,
      fetchedAtMs: nowMs, balances: [{ asset, balance: '0', limit: '1000',
        authorized: true, authRequired: false }] },
    nowMs, maxAgeMs: 60000, operatorAuthorized: true,
    authorizationId: 'demo-auth-1',
  };
  const eligible = rc.verifyPreconditions(evidence);
  const proposed = rc.proposeReissue(evidence);
  step('human_auth',
    `unauthorized proposal rejected (${unauthorized.ok === false}); authorized → ${authorized.state} → ${executed.state} → ${eligible.state} → ${proposed.state}; signing remains with the human signer outside Aegis`,
    { unauthorizedRejected: unauthorized.ok === false, state: rc.state });

  // 6. Evidence: reconciliation against NO on-chain payments (honest
  //    "missing/unknown") + a sealed receipt that claims no settlement.
  const reconciliation = reconcile([payout], [], []);
  const summary = aegisReceipt({ preflight: pf, gate, recovery: { status: 'failed' },
    expected: [payout], onchain: [], evidence: [] });
  const sealed = sealReceipt({
    paymentId: f.idempotencyKey, sender: f.source, destination: f.destination,
    asset, amount: f.amount, memo: f.memo, idempotencyKey: f.idempotencyKey,
    preflightVerdict: pf.verdict, finalGateResult: gate.label,
    status: 'UNKNOWN', transactionHash: null, operationIndex: null, ledger: null,
    ledgerVerificationResult: 'not_proven',
    recoveryActions: recovery.steps.map(s => s.action),
    reconciliationResult: reconciliation.rows[0].status,
    issuedAtMs: nowMs, evidenceFetchedAtMs: nowMs, evidenceFreshnessMs: 60000,
  });
  step('evidence',
    `reconciliation=${reconciliation.rows[0].status} (unknown, not settled); receipt sealed status=${sealed.status}, recoveryOutcome=${summary.recoveryOutcome}`,
    { reconciliationStatus: reconciliation.rows[0].status,
      receiptStatus: sealed.status, recoveryOutcome: summary.recoveryOutcome,
      digest: sealed.integrityDigest });

  // 7. Independent verifier: re-checks the sealed receipt from the
  //    digest alone, rejects a tampered copy, registers against
  //    replay, and confirms settlement is NOT proven.
  const registry = new ReceiptReplayRegistry();
  const verified = verifyReceipt(sealed, sealed.integrityDigest);
  const tampered = verifyReceipt({ ...sealed, amount: '26' }, sealed.integrityDigest);
  const registered = registry.register(sealed);
  const replay = registry.register(sealed);
  const settlement = verifySettlement(payout, record, []);
  step('independent_verifier',
    `receipt integrity ok=${verified.ok}; tampered copy rejected=${tampered.ok === false}; replay rejected=${replay.ok === false}; settlement proven=${settlement.proven} (correctly not claimed)`,
    { receiptOk: verified.ok, tamperRejected: tampered.ok === false,
      registered: registered.ok, replayRejected: replay.ok === false,
      settlementProven: settlement.proven });

  const result = {
    demo: 'stellar-praesidium end-to-end (simulated fixture)',
    simulated: true, live: false, signed: false, submitted: false,
    settled: false, custody: 'none', keys: 'never enter Aegis',
    steps, receipt: sealed,
    finalState: rc.state,
    honestLimit: 'Offline simulated fixture: proves the workflow and its fail-closed gates, not a live payment. No pilot, no independent validation.',
  };
  log(`Done. Final recovery state ${rc.state}; settled=false (nothing was signed or submitted).`);
  return result;
}

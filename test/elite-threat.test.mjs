// Elite threat detection: Soroban invokeHostFunction / auth entries,
// signer+threshold account-control ops, freeze/clawback flags.
// Facts (observed, or mismatch vs declared intent) are labelled
// separately from heuristics (dangerous surface present, undeclared).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { inspectTransaction, preSigningDecision, detectThreats,
  analyzeOperationThreats, detectTransactionThreats, normalizeOperation,
  ACCOUNT_FLAG_NAMES } from '../src/top5.mjs';

const SRC = S.Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1)).publicKey();
const OTHER = S.Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey();
const THIRD = S.Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3)).publicKey();
const CID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';
const CID2 = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
const NET = S.Networks.TESTNET;

function build(ops) {
  const b = new S.TransactionBuilder(new S.Account(SRC, '100'),
    { fee: '1000', networkPassphrase: NET });
  for (const o of ops) b.addOperation(o);
  return b.setTimeout(300).build().toXDR();
}
const pay = () => S.Operation.payment(
  { destination: OTHER, asset: S.Asset.native(), amount: '1' });
function invokeOp({ contract = CID, fn = 'transfer', auth = [] } = {}) {
  return S.Operation.invokeHostFunction({
    func: S.xdr.HostFunction.hostFunctionTypeInvokeContract(
      new S.xdr.InvokeContractArgs({
        contractAddress: new S.Address(contract).toScAddress(),
        functionName: fn,
        args: [S.nativeToScVal(OTHER, { type: 'address' })] })),
    auth });
}
function authEntry({ address = SRC, contract = CID, fn = 'transfer',
  nonce = '42', expLedger = 999999, sub = [] } = {}) {
  return new S.xdr.SorobanAuthorizationEntry({
    credentials: S.xdr.SorobanCredentials.sorobanCredentialsAddress(
      new S.xdr.SorobanAddressCredentials({
        address: new S.Address(address).toScAddress(),
        nonce: S.xdr.Int64.fromString(nonce),
        signatureExpirationLedger: expLedger,
        signature: S.xdr.ScVal.scvVec([]) })),
    rootInvocation: new S.xdr.SorobanAuthorizedInvocation({
      function: S.xdr.SorobanAuthorizedFunction
        .sorobanAuthorizedFunctionTypeContractFn(new S.xdr.InvokeContractArgs({
          contractAddress: new S.Address(contract).toScAddress(),
          functionName: fn,
          args: [S.nativeToScVal(OTHER, { type: 'address' })] })),
      subInvocations: sub }) });
}
const codes = r => r.findings.map(f => f.code);
const byCode = (r, c) => r.findings.find(f => f.code === c);

test('unexpected invokeHostFunction: heuristic undeclared, fact vs payment intent, clean when declared+allowlisted', () => {
  const xdr = build([invokeOp()]);
  const undeclared = detectTransactionThreats(xdr, { networkPassphrase: NET });
  assert.equal(byCode(undeclared, 'INVOKE_HOST_FUNCTION_PRESENT').basis, 'heuristic');
  assert.equal(byCode(undeclared, 'INVOKE_HOST_FUNCTION_PRESENT').severity, 'high');
  assert.ok(undeclared.facts.some(f => f.kind === 'invoke_host_function'
    && f.contractAddress === CID && f.functionName === 'transfer'));

  const paymentIntent = detectTransactionThreats(xdr,
    { networkPassphrase: NET, intent: { destination: OTHER, asset: 'XLM', amount: '1' } });
  assert.equal(byCode(paymentIntent, 'UNEXPECTED_INVOKE_HOST_FUNCTION').basis, 'fact');
  assert.equal(byCode(paymentIntent, 'UNEXPECTED_INVOKE_HOST_FUNCTION').severity, 'critical');
  assert.equal(paymentIntent.recommendedAction, 'DENY_UNLESS_DECLARED_IN_INTENT');

  const declared = detectTransactionThreats(xdr, { networkPassphrase: NET,
    intent: { allowInvokeHostFunction: true, allowedContracts: [CID],
      allowedContractFunctions: ['transfer'] } });
  assert.deepEqual(declared.findings, []);
  assert.equal(declared.riskScore, 0);
  assert.ok(declared.facts.length >= 1); // facts extracted even when allowed

  const wrongContract = detectTransactionThreats(build([invokeOp({ contract: CID2 })]),
    { networkPassphrase: NET,
      intent: { allowInvokeHostFunction: true, allowedContracts: [CID] } });
  assert.equal(byCode(wrongContract, 'CONTRACT_NOT_ALLOWLISTED').basis, 'fact');

  const sensitive = detectTransactionThreats(build([invokeOp({ fn: 'upgrade' })]),
    { networkPassphrase: NET, intent: { allowInvokeHostFunction: true } });
  assert.equal(byCode(sensitive, 'SENSITIVE_CONTRACT_FUNCTION').basis, 'heuristic');
});

test('deployment host functions (upload wasm) flagged, payment tx stays clean', () => {
  const wasm = S.Operation.invokeHostFunction({
    func: S.xdr.HostFunction.hostFunctionTypeUploadContractWasm(
      Buffer.from([0, 97, 115, 109])), auth: [] });
  const r = detectTransactionThreats(build([wasm]), { networkPassphrase: NET });
  assert.ok(codes(r).includes('DEPLOYMENT_OPERATION_PRESENT'));
  const clean = detectTransactionThreats(build([pay()]), { networkPassphrase: NET });
  assert.deepEqual(clean.findings, []);
  assert.equal(clean.recommendedAction, 'PROCEED');
});

test('auth entry mismatch: address, invocation, expiry, duplicate, divergence', () => {
  const thirdParty = build([invokeOp({ auth: [authEntry({ address: THIRD })] })]);
  const heur = detectTransactionThreats(thirdParty, { networkPassphrase: NET,
    intent: { allowInvokeHostFunction: true } });
  assert.equal(byCode(heur, 'THIRD_PARTY_AUTH_ENTRY').basis, 'heuristic');
  const fact = detectTransactionThreats(thirdParty, { networkPassphrase: NET,
    intent: { allowInvokeHostFunction: true, expectedAuthAddresses: [SRC] } });
  assert.equal(byCode(fact, 'AUTH_ENTRY_ADDRESS_MISMATCH').basis, 'fact');
  assert.equal(byCode(fact, 'AUTH_ENTRY_ADDRESS_MISMATCH').severity, 'critical');

  const wrongInvocation = build([invokeOp({
    auth: [authEntry({ contract: CID2, fn: 'burn' })] })]);
  const invFact = detectTransactionThreats(wrongInvocation,
    { networkPassphrase: NET, intent: { allowInvokeHostFunction: true,
      expectedAuthAddresses: [SRC],
      expectedAuthInvocations: [{ contractAddress: CID, functionName: 'transfer' }] } });
  assert.equal(byCode(invFact, 'AUTH_ENTRY_INVOCATION_MISMATCH').basis, 'fact');
  const diverge = detectTransactionThreats(wrongInvocation,
    { networkPassphrase: NET, intent: { allowInvokeHostFunction: true,
      expectedAuthAddresses: [SRC] } });
  assert.equal(byCode(diverge, 'AUTH_INVOCATION_DIVERGES_FROM_HOST_FUNCTION').basis,
    'heuristic');

  const expired = detectTransactionThreats(
    build([invokeOp({ auth: [authEntry({ expLedger: 100 })] })]),
    { networkPassphrase: NET, currentLedger: 200,
      intent: { allowInvokeHostFunction: true, expectedAuthAddresses: [SRC] } });
  assert.equal(byCode(expired, 'AUTH_ENTRY_EXPIRED').basis, 'fact');
  // Without a current ledger, expiry is a fact extracted, not a finding.
  const noLedger = detectTransactionThreats(
    build([invokeOp({ auth: [authEntry({ expLedger: 100 })] })]),
    { networkPassphrase: NET,
      intent: { allowInvokeHostFunction: true, expectedAuthAddresses: [SRC] } });
  assert.ok(!codes(noLedger).includes('AUTH_ENTRY_EXPIRED'));
  assert.equal(noLedger.facts.find(f => f.kind === 'auth_entry')
    .signatureExpirationLedger, 100);

  const dup = detectTransactionThreats(build([invokeOp({
    auth: [authEntry({}), authEntry({})] })]),
    { networkPassphrase: NET, intent: { allowInvokeHostFunction: true,
      expectedAuthAddresses: [SRC] } });
  assert.equal(byCode(dup, 'DUPLICATE_AUTH_ENTRY').basis, 'fact');
});

test('signer / master weight / threshold changes', () => {
  const addSigner = build([pay(), S.Operation.setOptions(
    { signer: { ed25519PublicKey: THIRD, weight: 2 } })]);
  const heur = detectTransactionThreats(addSigner, { networkPassphrase: NET });
  assert.equal(byCode(heur, 'SIGNER_ADDED').basis, 'heuristic');
  assert.equal(byCode(heur, 'SIGNER_ADDED').operationIndex, 1);
  const fact = detectTransactionThreats(addSigner, { networkPassphrase: NET,
    intent: { destination: OTHER, asset: 'XLM', amount: '1' } });
  assert.equal(byCode(fact, 'SIGNER_ADDED').basis, 'fact');
  const declared = detectTransactionThreats(addSigner, { networkPassphrase: NET,
    intent: { allowAccountControlChanges: true } });
  assert.deepEqual(declared.findings, []);
  assert.ok(declared.facts.some(f => f.kind === 'signer_change' && f.key === THIRD));

  const remove = detectTransactionThreats(build([S.Operation.setOptions(
    { signer: { ed25519PublicKey: THIRD, weight: 0 } })]),
    { networkPassphrase: NET });
  assert.ok(codes(remove).includes('SIGNER_REMOVED'));

  const hashSigner = detectTransactionThreats(build([S.Operation.setOptions(
    { signer: { sha256Hash: Buffer.alloc(32, 7), weight: 1 } })]),
    { networkPassphrase: NET });
  assert.ok(codes(hashSigner).includes('NON_ED25519_SIGNER'));
  assert.equal(hashSigner.facts.find(f => f.kind === 'signer_change').key,
    '07'.repeat(32));

  const master = detectTransactionThreats(build([S.Operation.setOptions(
    { masterWeight: 0 })]), { networkPassphrase: NET });
  assert.ok(codes(master).includes('MASTER_KEY_DISABLED'));

  const th = build([S.Operation.setOptions({ medThreshold: 1, highThreshold: 1 })]);
  const thHeur = detectTransactionThreats(th, { networkPassphrase: NET });
  assert.equal(byCode(thHeur, 'THRESHOLD_CHANGE').basis, 'heuristic');
  const lowered = detectTransactionThreats(th, { networkPassphrase: NET,
    intent: { currentThresholds: { low: 1, med: 2, high: 3 } } });
  assert.equal(byCode(lowered, 'THRESHOLD_LOWERED').basis, 'fact');
  assert.equal(byCode(lowered, 'THRESHOLD_LOWERED').severity, 'critical');
  const raised = detectTransactionThreats(
    build([S.Operation.setOptions({ medThreshold: 3 })]),
    { networkPassphrase: NET,
      intent: { currentThresholds: { low: 1, med: 2, high: 3 } } });
  assert.equal(byCode(raised, 'THRESHOLD_CHANGED').basis, 'fact');
});

test('freeze / clawback flags and operations', () => {
  assert.equal(ACCOUNT_FLAG_NAMES[8], 'AUTH_CLAWBACK_ENABLED');
  const flags = build([S.Operation.setOptions({
    setFlags: S.AuthClawbackEnabledFlag | S.AuthRevocableFlag,
    clearFlags: S.AuthRequiredFlag })]);
  const r = detectTransactionThreats(flags, { networkPassphrase: NET });
  assert.ok(codes(r).includes('CLAWBACK_FLAG_ENABLED'));
  assert.ok(codes(r).includes('FREEZE_CAPABILITY_ENABLED'));
  assert.ok(codes(r).includes('AUTH_REQUIRED_CLEARED'));
  assert.deepEqual(r.facts.find(f => f.kind === 'flag_change').setFlags.sort(),
    ['AUTH_CLAWBACK_ENABLED', 'AUTH_REVOCABLE']);
  const declaredFlags = detectTransactionThreats(flags, { networkPassphrase: NET,
    intent: { allowFlagChanges: true } });
  assert.deepEqual(declaredFlags.findings, []);

  const asset = new S.Asset('USD', SRC);
  const claw = build([S.Operation.clawback({ asset, amount: '5', from: OTHER })]);
  const clawHeur = detectTransactionThreats(claw, { networkPassphrase: NET });
  assert.equal(byCode(clawHeur, 'CLAWBACK_OPERATION').basis, 'heuristic');
  const clawFact = detectTransactionThreats(claw, { networkPassphrase: NET,
    intent: { allowClawback: false } });
  assert.equal(byCode(clawFact, 'UNEXPECTED_CLAWBACK').basis, 'fact');
  const clawDeclared = detectTransactionThreats(claw, { networkPassphrase: NET,
    intent: { allowClawback: true } });
  assert.deepEqual(clawDeclared.findings, []);

  const clawCb = detectTransactionThreats(build([
    S.Operation.clawbackClaimableBalance(
      { balanceId: '00000000' + 'ab'.repeat(32) })]),
    { networkPassphrase: NET });
  assert.ok(codes(clawCb).includes('CLAWBACK_OPERATION'));

  const freeze = build([S.Operation.setTrustLineFlags(
    { trustor: OTHER, asset, flags: { authorized: false } })]);
  const fr = detectTransactionThreats(freeze, { networkPassphrase: NET });
  assert.equal(byCode(fr, 'TRUSTLINE_FROZEN').severity, 'critical');
  const partial = detectTransactionThreats(build([S.Operation.setTrustLineFlags(
    { trustor: OTHER, asset,
      flags: { authorizedToMaintainLiabilities: true, clawbackEnabled: true } })]),
    { networkPassphrase: NET });
  assert.ok(codes(partial).includes('TRUSTLINE_PARTIALLY_FROZEN'));
  assert.ok(codes(partial).includes('TRUSTLINE_CLAWBACK_ENABLED'));
  const legacyFreeze = detectTransactionThreats(build([S.Operation.allowTrust(
    { trustor: OTHER, assetCode: 'USD', authorize: false })]),
    { networkPassphrase: NET });
  assert.ok(codes(legacyFreeze).includes('TRUSTLINE_FROZEN'));

  const merge = detectTransactionThreats(build([
    S.Operation.accountMerge({ destination: THIRD })]),
    { networkPassphrase: NET });
  assert.ok(codes(merge).includes('ACCOUNT_MERGE'));
});

test('inspect integration: critical/high threats block pre-signing; declared intent re-opens', () => {
  const smuggled = build([pay(), S.Operation.setOptions(
    { signer: { ed25519PublicKey: THIRD, weight: 1 } })]);
  const ins = inspectTransaction(smuggled, { networkPassphrase: NET,
    intent: { destination: OTHER, asset: 'XLM', amount: '1' } });
  assert.equal(ins.ok, false);
  assert.ok(ins.findings.includes('SIGNER_ADDED'));
  assert.equal(preSigningDecision({ inspection: ins,
    alreadyExecuted: false, evidenceValid: true }).decision, 'DENY');

  const declared = inspectTransaction(smuggled, { networkPassphrase: NET,
    intent: { destination: OTHER, asset: 'XLM', amount: '1',
      allowAccountControlChanges: true } });
  assert.equal(declared.ok, true);
  assert.equal(preSigningDecision({ inspection: declared,
    alreadyExecuted: false, evidenceValid: true }).decision, 'ALLOW');
  // Fingerprint binds the signer change.
  const plain = inspectTransaction(build([pay()]), { networkPassphrase: NET });
  assert.notEqual(ins.fingerprint, plain.fingerprint);
});

test('deterministic: same envelope, same findings order and score; malformed fails closed', () => {
  const xdr = build([invokeOp({ auth: [authEntry({ address: THIRD })] }),
    S.Operation.setOptions({ signer: { ed25519PublicKey: THIRD, weight: 1 },
      setFlags: S.AuthClawbackEnabledFlag })]);
  const a = detectTransactionThreats(xdr, { networkPassphrase: NET });
  const b = detectTransactionThreats(xdr, { networkPassphrase: NET });
  assert.deepEqual(a.findings, b.findings);
  assert.equal(a.riskScore, b.riskScore);
  assert.ok(a.factFindings + a.heuristicFindings === a.findings.length);
  const bad = detectTransactionThreats('!!!', { networkPassphrase: NET });
  assert.equal(bad.ok, false); assert.equal(bad.decision, 'DENY');
  const missing = detectTransactionThreats(null, {});
  assert.equal(missing.decision, 'UNKNOWN');
});

test('analyzeOperationThreats / normalizeOperation pure surface + detectThreats events', () => {
  const ops = [normalizeOperation(
    { type: 'setOptions', signer: { ed25519PublicKey: THIRD, weight: 1 },
      setFlags: 8 }, SRC)];
  const r = analyzeOperationThreats(ops, { source: SRC });
  assert.ok(codes(r).includes('SIGNER_ADDED'));
  assert.ok(codes(r).includes('CLAWBACK_FLAG_ENABLED'));

  const ev = detectThreats([
    { sender: SRC, destination: OTHER, asset: 'XLM', amount: '1',
      operationType: 'invokeHostFunction', contractAddress: CID,
      expectedOperationTypes: ['payment'] },
    { sender: SRC, destination: OTHER, asset: 'USD', amount: '2',
      operationType: 'clawback', allowClawback: false },
    { sender: SRC, destination: OTHER, asset: 'USD', amount: '3',
      signerChange: { key: THIRD, weight: 1 },
      setFlags: ['AUTH_REVOCABLE'] },
  ]);
  const ec = ev.findings.map(f => f.code);
  assert.ok(ec.includes('UNEXPECTED_INVOKE_HOST_FUNCTION'));
  assert.ok(ec.includes('CLAWBACK_OPERATION'));
  assert.ok(ec.includes('SIGNER_ADDED'));
  assert.ok(ec.includes('FREEZE_CAPABILITY_ENABLED'));
  assert.equal(ev.findings.find(f => f.code === 'UNEXPECTED_INVOKE_HOST_FUNCTION').basis,
    'fact');
  assert.equal(ev.findings.find(f => f.code === 'SIGNER_ADDED').basis, 'heuristic');
});

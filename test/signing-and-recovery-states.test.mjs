// Task C adversarial suite: signing security + recovery states.
//
// Signing: XDR tampered after validation is rejected, duplicate
// signing is rejected, the gate cannot be bypassed with a forged or
// serialized verdict, and network / account / sequence / reservation
// are all bound to the exact envelope the signer receives.
// Recovery: NOT_SUBMITTED / SUBMITTED / PENDING / CONFIRMED / FAILED /
// UNKNOWN are explicit, and uncertain evidence never becomes CONFIRMED.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { buildUnsigned, verifyBeforeSigning, recoveryPlan } from '../src/engines/planner.mjs';
import { DuplicateGuard, MemoryGuardStore, reservePlan } from '../src/engines/guard.mjs';
import { bindPlanXdr, inspectUnsignedXdr } from '../src/signing-gate.mjs';
import { walletAdapter } from '../src/integrations.mjs';
import { gatePlan } from '../src/aegis.mjs';
import {
  SUBMISSION_STATES, classifySubmission, SubmissionTracker,
} from '../src/engines/submission-state.mjs';
import { classifyTxStatus } from '../src/engines/detector.mjs';

const acct = n => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, n));
const SRC = acct(21), DST = acct(22), EVIL = acct(23), ISSUER = acct(24);
let counter = 0;

// A valid, reserved, gate-passing one-payment plan. Each call uses a
// fresh sequence + idempotency key so envelopes never collide with
// the process-wide duplicate-signing burn registry.
function validPlan({ amount = '5', memo = 'salary', asset = 'XLM',
  networkPassphrase = S.Networks.PUBLIC } = {}) {
  const n = ++counter;
  const sequence = String(1000 + n * 10);
  const sdkAsset = asset === 'XLM' ? S.Asset.native()
    : new S.Asset(asset.split(':')[0], asset.split(':')[1]);
  const plan = { memo, networkPassphrase, steps: [{ step: 1,
    action: 'sender_reissues_payments', signer: SRC, sequenceUsed: sequence,
    xdr: buildUnsigned({ source: SRC, sequence, memo, networkPassphrase,
      operations: [S.Operation.payment({ destination: DST, asset: sdkAsset, amount })] }),
    payments: [{ destination: DST, asset, amount, memo, sender: SRC,
      idempotencyKey: `task-c-${n}` }] }] };
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const res = reservePlan(plan, guard, 'adversarial-test');
  assert.equal(res.reserved, true);
  const states = {
    [SRC]: { exists: true, xlm: 1000, balances: { [asset]: 1000 },
      trustlines: { [asset]: { limit: 100000, balance: 1000, authorized: true } },
      subentryCount: 1 },
    [DST]: { exists: true, xlm: 100, balances: {},
      trustlines: { [asset]: { limit: 100000, balance: 0, authorized: true } },
      subentryCount: 1 },
  };
  const gateArgs = { guard, reservationIds: res.reservationIds,
    currentSequences: { [SRC]: sequence }, states };
  return { plan, guard, res, states, sequence, gateArgs };
}
const rebuild = (plan, ops, extra = {}) => ({
  ...plan, steps: [{ ...plan.steps[0], ...extra,
    xdr: buildUnsigned({ source: extra.source ?? SRC,
      sequence: extra.sequence ?? plan.steps[0].sequenceUsed,
      memo: extra.memo ?? plan.memo,
      networkPassphrase: extra.networkPassphrase ?? plan.networkPassphrase,
      operations: ops }) }],
});
const pay = (destination, amount, asset = S.Asset.native()) =>
  S.Operation.payment({ destination, asset, amount });

test('control: untampered reserved plan passes and authorizes exactly one signing', async () => {
  const { plan, gateArgs } = validPlan();
  const gate = verifyBeforeSigning(plan, gateArgs);
  assert.equal(gate.ok, true, gate.warning);
  assert.equal(gate.xdrBinding.bound, true);
  assert.ok(gate.authorization);
  let calls = 0;
  const w = walletAdapter({ signTransaction: async x => { calls++; return 'signed:' + x; } });
  assert.equal((await w.signUnsigned({ xdr: plan.steps[0].xdr, gate })).signed, true);
  assert.equal(calls, 1);
});

test('tamper after validation: swapped destination / amount / asset / memo rejected', () => {
  const { plan, gateArgs } = validPlan();
  const usdc = `USDC:${ISSUER}`;
  for (const [name, tampered] of [
    ['destination', rebuild(plan, [pay(EVIL, '5')])],
    ['amount up', rebuild(plan, [pay(DST, '500')])],
    ['amount down', rebuild(plan, [pay(DST, '4.9999999')])],
    ['asset', rebuild(plan, [pay(DST, '5', new S.Asset('USDC', ISSUER))])],
    ['memo', rebuild(plan, [pay(DST, '5')], { memo: 'bonus' })],
    ['memo dropped', rebuild(plan, [pay(DST, '5')], { memo: '' })],
  ]) {
    const gate = verifyBeforeSigning(tampered, gateArgs);
    assert.equal(gate.ok, false, name);
    assert.equal(gate.authorization, null, name);
    assert.equal(gate.xdrBinding.bound, false, name);
    assert.match(gate.warning, /DO NOT SIGN/, name);
  }
  void usdc;
});

test('tamper: extra smuggled operation (payment, accountMerge, setOptions) rejected', () => {
  const { plan, gateArgs } = validPlan();
  for (const [name, ops] of [
    ['second payment', [pay(DST, '5'), pay(EVIL, '5')]],
    ['accountMerge', [pay(DST, '5'), S.Operation.accountMerge({ destination: EVIL })]],
    ['setOptions signer', [pay(DST, '5'),
      S.Operation.setOptions({ signer: { ed25519PublicKey: EVIL, weight: 1 } })]],
    ['manageData', [pay(DST, '5'), S.Operation.manageData({ name: 'x', value: 'y' })]],
  ]) {
    const gate = verifyBeforeSigning(rebuild(plan, ops), gateArgs);
    assert.equal(gate.ok, false, name);
    assert.equal(gate.xdrBinding.bound, false, name);
  }
});

test('account binding: envelope source != signer, payout sender != signer rejected', () => {
  const { plan, gateArgs, sequence } = validPlan();
  const wrongSource = rebuild(plan, [pay(DST, '5')], { source: EVIL });
  assert.equal(verifyBeforeSigning(wrongSource,
    { ...gateArgs, currentSequences: { [SRC]: sequence, [EVIL]: sequence } }).ok, false);
  const wrongSender = structuredClone(plan);
  wrongSender.steps[0].payments[0].sender = EVIL;
  assert.equal(verifyBeforeSigning(wrongSender, gateArgs).ok, false);
  const noSigner = structuredClone(plan);
  delete noSigner.steps[0].signer;
  assert.equal(verifyBeforeSigning(noSigner, gateArgs).ok, false);
});

test('sequence binding: envelope sequence != sequenceUsed+1, stale, missing metadata rejected', () => {
  const { plan, gateArgs, sequence } = validPlan();
  const bumped = rebuild(plan, [pay(DST, '5')],
    { sequence: String(BigInt(sequence) + 5n) });
  assert.equal(verifyBeforeSigning(bumped, gateArgs).ok, false);
  // Fresh envelope, stale account sequence (signer sent another tx).
  assert.equal(verifyBeforeSigning(plan,
    { ...gateArgs, currentSequences: { [SRC]: String(BigInt(sequence) + 1n) } }).ok, false);
  const noMeta = structuredClone(plan);
  noMeta.steps[0].sequenceUsed = null;
  assert.equal(verifyBeforeSigning(noMeta, gateArgs).ok, false);
});

test('network binding: testnet plan never passes mainnet gate and vice versa', () => {
  const { plan, gateArgs } = validPlan({ networkPassphrase: S.Networks.TESTNET });
  // Default gate pin is PUBLIC.
  assert.equal(verifyBeforeSigning(plan, gateArgs).ok, false);
  // Explicit testnet pin passes; explicit mainnet pin on it fails.
  assert.equal(verifyBeforeSigning(plan,
    { ...gateArgs, expectedNetworkPassphrase: S.Networks.TESTNET }).ok, true);
  assert.equal(verifyBeforeSigning(plan,
    { ...gateArgs, expectedNetworkPassphrase: S.Networks.PUBLIC }).ok, false);
  // Relabeling the plan passphrase does not help: binding recomputes
  // under the pinned network and the label mismatch itself fails.
  const relabeled = { ...plan, networkPassphrase: S.Networks.PUBLIC };
  assert.equal(bindPlanXdr(relabeled,
    { expectedNetworkPassphrase: S.Networks.TESTNET }).bound, false);
});

test('fee binding: inflated fee rejected, explicit cap is an operator decision', () => {
  const { plan, gateArgs, sequence } = validPlan();
  const rich = { ...plan, steps: [{ ...plan.steps[0],
    xdr: new S.TransactionBuilder(new S.Account(SRC, sequence),
      { fee: '1000000', networkPassphrase: S.Networks.PUBLIC })
      .addOperation(pay(DST, '5')).addMemo(S.Memo.text('salary'))
      .setTimeout(3600).build().toEnvelope().toXDR('base64') }] };
  assert.equal(verifyBeforeSigning(rich, gateArgs).ok, false);
  // Even with an explicit fee cap, the original reservation is bound
  // to the original envelope/plan digest (Fase 3): a rebuilt envelope
  // must be re-reserved, never authorized by the old reservation.
  assert.equal(verifyBeforeSigning(rich,
    { ...gateArgs, maxFeePerOpStroops: 1000000 }).ok, false);
  const guard2 = new DuplicateGuard(new MemoryGuardStore());
  const res2 = reservePlan(rich, guard2, 'adversarial-test');
  assert.equal(res2.reserved, true);
  assert.equal(verifyBeforeSigning(rich,
    { ...gateArgs, guard: guard2, reservationIds: res2.reservationIds,
      maxFeePerOpStroops: 1000000 }).ok, true);
});

test('already-signed and fee-bump envelopes are never fresh handoffs', () => {
  const kp = S.Keypair.random();
  const xdr = buildUnsigned({ source: kp.publicKey(), sequence: '100',
    operations: [pay(DST, '1')] });
  const tx = new S.Transaction(xdr, S.Networks.PUBLIC);
  tx.sign(kp);
  const signed = tx.toEnvelope().toXDR('base64');
  assert.equal(inspectUnsignedXdr(signed).ok, false);
  assert.match(inspectUnsignedXdr(signed).error, /already carries signatures/);
  const bump = S.TransactionBuilder.buildFeeBumpTransaction(
    SRC, '200', new S.Transaction(xdr, S.Networks.PUBLIC), S.Networks.PUBLIC);
  assert.equal(inspectUnsignedXdr(bump.toEnvelope().toXDR('base64')).ok, false);
  assert.equal(inspectUnsignedXdr('not-xdr!!!').ok, false);
  assert.equal(inspectUnsignedXdr('').ok, false);
});

test('reservation binding: no reservation, wrong, duplicate, settled, expired, sender/key mismatch', () => {
  const { plan, guard, res, gateArgs } = validPlan();
  assert.equal(verifyBeforeSigning(plan,
    { ...gateArgs, reservationIds: [] }).ok, false);
  assert.equal(verifyBeforeSigning(plan,
    { ...gateArgs, reservationIds: ['forged-id'] }).ok, false);
  assert.equal(verifyBeforeSigning(plan,
    { ...gateArgs, reservationIds: [...res.reservationIds, ...res.reservationIds] }).ok, false);
  assert.equal(verifyBeforeSigning(plan,
    { ...gateArgs, guard: null }).ok, false);
  // Another plan's reservation does not authorize this plan.
  const other = validPlan();
  assert.equal(verifyBeforeSigning(plan,
    { ...gateArgs, reservationIds: other.res.reservationIds }).ok, false);
  // Settled reservation cannot authorize signing again.
  guard.markSettledUnverifiedTestOnly(res.reservationIds[0], 'hash-x');
  assert.equal(verifyBeforeSigning(plan, gateArgs).ok, false);
});

test('no bypass: forged verdict, serialized verdict, tampered envelope at wallet refused', async () => {
  const { plan, gateArgs } = validPlan();
  const gate = verifyBeforeSigning(plan, gateArgs);
  assert.equal(gate.ok, true, gate.warning);
  let calls = 0;
  const w = walletAdapter({ signTransaction: async x => { calls++; return 'signed:' + x; } });
  assert.equal((await w.signUnsigned({ xdr: plan.steps[0].xdr, gate: { ok: true } })).signed, false);
  const serialized = JSON.parse(JSON.stringify(gate));
  assert.equal((await w.signUnsigned({ xdr: plan.steps[0].xdr, gate: serialized })).signed, false);
  const tampered = rebuild(plan, [pay(EVIL, '5')]);
  assert.equal((await w.signUnsigned({ xdr: tampered.steps[0].xdr, gate })).signed, false);
  assert.equal((await w.signUnsigned({ xdr: plan.steps[0].xdr })).signed, false);
  assert.equal(calls, 0, 'wallet must never be called on a bypass attempt');
  // The genuine envelope still signs exactly once after the attacks.
  assert.equal((await w.signUnsigned({ xdr: plan.steps[0].xdr, gate })).signed, true);
  assert.equal(calls, 1);
});

test('duplicate signing: same envelope refused even with a re-issued authorization', async () => {
  const { plan, gateArgs } = validPlan();
  const w = walletAdapter({ signTransaction: async x => 'signed:' + x });
  const gate1 = verifyBeforeSigning(plan, gateArgs);
  assert.equal((await w.signUnsigned({ xdr: plan.steps[0].xdr, gate: gate1 })).signed, true);
  // Re-running the gate issues a fresh authorization object, but the
  // envelope itself is burned: duplicate signing stays refused.
  const gate2 = verifyBeforeSigning(plan, gateArgs);
  assert.equal(gate2.ok, true);
  const again = await w.signUnsigned({ xdr: plan.steps[0].xdr, gate: gate2 });
  assert.equal(again.signed, false);
  assert.match(again.reason, /duplicate signing/);
  // Concurrent duplicate attempts: exactly one wins.
  const fresh = validPlan();
  const gate3 = verifyBeforeSigning(fresh.plan, fresh.gateArgs);
  const results = await Promise.all([
    w.signUnsigned({ xdr: fresh.plan.steps[0].xdr, gate: gate3 }),
    w.signUnsigned({ xdr: fresh.plan.steps[0].xdr, gate: gate3 }),
  ]);
  assert.equal(results.filter(r => r.signed).length, 1);
});

test('wallet failure burns the envelope fail-closed', async () => {
  const { plan, gateArgs } = validPlan();
  const gate = verifyBeforeSigning(plan, gateArgs);
  const w = walletAdapter({ signTransaction: async () => { throw new Error('user rejected'); } });
  const failed = await w.signUnsigned({ xdr: plan.steps[0].xdr, gate });
  assert.equal(failed.signed, false);
  assert.equal(failed.authorizationBurned, true);
  const gate2 = verifyBeforeSigning(plan, gateArgs);
  const retry = await walletAdapter({ signTransaction: async x => 'signed:' + x })
    .signUnsigned({ xdr: plan.steps[0].xdr, gate: gate2 });
  assert.equal(retry.signed, false);
});

test('wallet network pin: testnet wallet refuses mainnet authorization', async () => {
  const { plan, gateArgs } = validPlan();
  const gate = verifyBeforeSigning(plan, gateArgs);
  const w = walletAdapter({ signTransaction: async x => 'signed:' + x,
    networkPassphrase: S.Networks.TESTNET });
  const r = await w.signUnsigned({ xdr: plan.steps[0].xdr, gate });
  assert.equal(r.signed, false);
  assert.match(r.reason, /network mismatch/);
});

test('empty / XDR-less plans never pass vacuously', () => {
  const guard = new DuplicateGuard(new MemoryGuardStore());
  for (const plan of [{ steps: [] }, {}, { steps: [{ step: 1, action: 'x', signer: SRC }] }]) {
    const gate = verifyBeforeSigning(plan,
      { guard, reservationIds: [], currentSequences: {}, states: {} });
    assert.equal(gate.ok, false);
    assert.equal(gate.authorization, null);
  }
  const r = gatePlan({ steps: [] }, { guard });
  assert.equal(r.label, 'DRAFT — DO NOT SIGN');
});

test('duplicate envelope / duplicate sequence inside one plan rejected', () => {
  const { plan, gateArgs } = validPlan();
  const dup = { ...plan, steps: [plan.steps[0],
    { ...plan.steps[0], step: 2, payments: [{ ...plan.steps[0].payments[0],
      idempotencyKey: 'other-key' }] }] };
  assert.equal(bindPlanXdr(dup).bound, false);
});

test('recovery plan trustline + reissue steps bind to their envelopes', () => {
  const asset = `USDC:${ISSUER}`;
  const diag = { hash: 'h', memo: 'salary', source: SRC, operations: [
    { index: 0, type: 'payment', class: 'op_no_trust', destination: DST, asset, amount: '5' },
  ] };
  const plan = recoveryPlan(diag, { sequences: { [SRC]: '2000', [DST]: '3000' } });
  assert.equal(bindPlanXdr(plan).bound, true, JSON.stringify(bindPlanXdr(plan).errors));
  // Tamper the trustline envelope to a different asset: binding fails.
  const tampered = structuredClone(plan);
  tampered.steps[0].xdr = buildUnsigned({ source: DST, sequence: '3000',
    operations: [S.Operation.changeTrust({ asset: new S.Asset('EVIL', ISSUER) })] });
  assert.equal(bindPlanXdr(tampered).bound, false);
});

// ---------------- Recovery / submission states ----------------------

const PAYOUT = { sender: SRC, destination: DST, asset: 'XLM', amount: '5', memo: 'salary' };
const goodTx = { hash: 'abc', successful: true, ledger: 10, source_account: SRC, memo: 'salary' };
const goodOps = [{ type: 'payment', to: DST, asset_type: 'native',
  amount: '5.0000000', source_account: SRC }];

test('states: the six states are explicit and exhaustive', () => {
  assert.deepEqual([...SUBMISSION_STATES],
    ['NOT_SUBMITTED', 'SUBMITTED', 'PENDING', 'CONFIRMED', 'FAILED', 'UNKNOWN']);
  assert.equal(classifySubmission({ submitted: false }).state, 'NOT_SUBMITTED');
  assert.equal(classifySubmission({ submitted: true, lookup: 'not_checked' }).state, 'SUBMITTED');
  assert.equal(classifySubmission({ submitted: true, lookup: 'not_found',
    maxTime: Math.floor(Date.now() / 1000) + 3600 }).state, 'PENDING');
  assert.equal(classifySubmission({ submitted: true, lookup: 'found',
    record: goodTx, payout: PAYOUT, operations: goodOps }).state, 'CONFIRMED');
  assert.equal(classifySubmission({ submitted: true, lookup: 'found',
    record: { ...goodTx, successful: false } }).state, 'FAILED');
  assert.equal(classifySubmission({ submitted: true, lookup: 'not_found',
    maxTime: Math.floor(Date.now() / 1000) - 10 }).state, 'FAILED');
  assert.equal(classifySubmission({ submitted: true, lookup: 'error' }).state, 'UNKNOWN');
});

test('uncertain never confirmed: every ambiguous evidence shape stays UNKNOWN/PENDING', () => {
  const cases = [
    ['lookup error', { submitted: true, lookup: 'error' }],
    ['not found, no maxTime', { submitted: true, lookup: 'not_found' }],
    ['unknown if submitted', { lookup: 'not_found', maxTime: 1 }],
    ['hash mismatch', { submitted: true, record: goodTx, expectedHash: 'different',
      payout: PAYOUT, operations: goodOps }],
    ['successful tx, wrong amount op', { submitted: true, record: goodTx, payout: PAYOUT,
      operations: [{ ...goodOps[0], amount: '6.0000000' }] }],
    ['successful tx, no ops fetched', { submitted: true, record: goodTx, payout: PAYOUT,
      operations: [] }],
    ['successful tx, ambiguous identical ops', { submitted: true, record: goodTx,
      payout: PAYOUT, operations: [goodOps[0], goodOps[0]] }],
    ['successful tx, wrong memo', { submitted: true,
      record: { ...goodTx, memo: 'other' }, payout: PAYOUT, operations: goodOps }],
    ['record without successful flag', { submitted: true,
      record: { hash: 'abc', ledger: 10 } }],
  ];
  for (const [name, input] of cases) {
    const c = classifySubmission(input);
    assert.notEqual(c.state, 'CONFIRMED', name);
    assert.equal(c.state, 'UNKNOWN', name);
    assert.equal(c.safeToRetry, false, name);
    assert.equal(c.safeToPlanRecovery, false, name);
  }
  // Ambiguous ops DO confirm with a bound operation index.
  assert.equal(classifySubmission({ submitted: true, record: goodTx, payout: PAYOUT,
    operations: [goodOps[0], goodOps[0]], operationIndex: 1 }).state, 'CONFIRMED');
  // PENDING is not a failure and not retryable.
  const pending = classifySubmission({ submitted: true, lookup: 'not_found',
    maxTime: Math.floor(Date.now() / 1000) + 60 });
  assert.equal(pending.state, 'PENDING');
  assert.equal(pending.safeToRetry, false);
  assert.equal(pending.terminal, false);
});

test('tracker: legal path NOT_SUBMITTED→SUBMITTED→PENDING→CONFIRMED, terminals sticky', () => {
  const t = new SubmissionTracker({ payout: PAYOUT });
  assert.equal(t.state, 'NOT_SUBMITTED');
  assert.equal(t.confirm({ record: goodTx, operations: goodOps }).ok, false);
  assert.equal(t.markSubmitted({ hash: 'abc', maxTime: 9999999999 }).ok, true);
  assert.equal(t.markSubmitted({ hash: 'abc' }).ok, false, 'duplicate submission refused');
  assert.equal(t.markPending().ok, true);
  assert.equal(t.confirm({ record: goodTx, operations: [] }).ok, false,
    'unproven payout cannot confirm');
  assert.equal(t.state, 'PENDING');
  assert.equal(t.confirm({ record: goodTx, operations: goodOps }).ok, true);
  assert.equal(t.state, 'CONFIRMED');
  assert.equal(t.markUnknown().ok, false);
  assert.equal(t.fail({ record: { ...goodTx, successful: false } }).ok, false);
  assert.equal(t.observe({ state: 'FAILED' }).ok, false);
  assert.equal(t.state, 'CONFIRMED');
});

test('tracker: UNKNOWN holds until proof; expiry fails; no path back to NOT_SUBMITTED', () => {
  const t = new SubmissionTracker({ payout: PAYOUT });
  t.markSubmitted({ hash: 'abc', maxTime: 1000 });
  assert.equal(t.markUnknown('horizon timeout').ok, true);
  assert.equal(t.state, 'UNKNOWN');
  assert.equal(t.safeToPlanRecovery, false);
  assert.equal(t.observe({ state: 'NOT_SUBMITTED' }).ok, false);
  assert.equal(t.observe({ state: 'CONFIRMED' }).ok, false,
    'bare observation cannot confirm');
  assert.equal(t.fail({ lookup: 'not_found', now: new Date(500 * 1000) }).ok, false,
    'not expired yet: uncertain is never FAILED');
  assert.equal(t.fail({ lookup: 'not_found', now: new Date(2000 * 1000) }).ok, true);
  assert.equal(t.state, 'FAILED');
  assert.equal(t.safeToPlanRecovery, true);
});

test('detector maps legacy statuses onto explicit states', () => {
  assert.equal(classifyTxStatus({ record: { successful: true, ledger: 1 } }).state, 'CONFIRMED');
  assert.equal(classifyTxStatus({ record: { successful: false, ledger: 1, fee_charged: 100 } }).state, 'FAILED');
  const now = new Date();
  assert.equal(classifyTxStatus({ record: null, submittedAt: now,
    maxTime: Math.floor(now.getTime() / 1000) + 3600, now }).state, 'PENDING');
  assert.equal(classifyTxStatus({ record: null, now }).state, 'UNKNOWN');
  assert.equal(classifyTxStatus({ record: null, maxTime: 1, now }).state, 'FAILED');
});

import test from 'node:test'; import assert from 'node:assert';
import { DuplicateGuard, MemoryGuardStore } from '../src/engines/guard.mjs';
import { recoveryPlan, validatePlanSequences } from '../src/engines/planner.mjs';
import { reconcile } from '../src/engines/reconciler.mjs';
import { recover, receipt } from '../src/aegis.mjs';
import { walletAdapter, sorobanInvocation, x402RequirementToPreflight, x402SettleToRecovery, pspBatchToPayouts, pspWebhookToEvent, handleMcpRequest } from '../src/integrations.mjs';
const SRC='GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const DST='GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ';
// deterministic RNG (mulberry32) — property tests reproducible, no flake
const rng = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

test('P2 property: same sender+key never reserves twice (500 cases)', () => {
  const r = rng(42);
  for (let i = 0; i < 500; i++) {
    const g = new DuplicateGuard(new MemoryGuardStore());
    const p = { sender: SRC, destination: DST, asset: 'XLM', amount: String(1 + Math.floor(r() * 1000)), memo: 'm' + Math.floor(r() * 5), idempotencyKey: 'k' + Math.floor(r() * 3) };
    const wins = [g.reserve(p, 'a'), g.reserve(p, 'b'), g.reserve(p, 'c')].filter(x => x.reserved);
    assert.equal(wins.length, 1);
  }
});
test('P2 property: missing sequence metadata always fails closed (200 cases)', () => {
  const r = rng(7);
  for (let i = 0; i < 200; i++) {
    const steps = Array.from({ length: 1 + Math.floor(r() * 4) }, (_, j) =>
      ({ step: j + 1, signer: SRC, xdr: 'AAAA', sequenceUsed: r() < 0.5 ? null : '100' }));
    const v = validatePlanSequences({ steps }, { [SRC]: '100' });
    if (steps.some(s => s.sequenceUsed === null)) assert.equal(v.fresh, false);
  }
});
test('P2 property: unknown classes never reissued (300 cases)', () => {
  const r = rng(99); const classes = ['unknown', 'op_bad_auth', 'op_low_reserve', 'something_new', 'success', 'op_no_trust'];
  for (let i = 0; i < 300; i++) {
    const ops = Array.from({ length: 3 }, (_, j) => ({ index: j, type: 'payment', class: classes[Math.floor(r() * classes.length)], destination: DST, asset: 'XLM', amount: '1' }));
    const plan = recoveryPlan({ hash: 'h', memo: '', source: SRC, operations: ops }, { sequences: { [SRC]: '100' } });
    const re = plan.steps.find(s => s.action === 'sender_reissues_payments');
    const allowed = ops.filter(o => ['success', 'op_no_trust'].includes(o.class)).length;
    assert.ok((re?.payments.length || 0) <= allowed);
  }
});
test('P2 property: reconciliation one-to-one, identical rows beyond evidence not settled', () => {
  const exp = Array.from({ length: 3 }, () => ({ sender: SRC, destination: DST, asset: 'XLM', amount: '5', memo: 's' }));
  const on = [{ sender: SRC, destination: DST, asset: 'XLM', amount: '5', memo: 's', successful: true }];
  const out = reconcile(exp, on, []);
  const rows = out.rows || out.results || [];
  assert.equal(rows.filter(x => x.status === 'settled').length, 1);
});
test('P2 fault injection: Horizon not-found/timeout path escalates, never blind retry', async () => {
  const missing = await recover('deadbeef', { fetchRecord: async () => null });
  assert.equal(missing.status, 'unknown'); assert.match(missing.detail, /before any retry/);
  await assert.rejects(() => recover('x', { fetchRecord: async () => { throw new Error('horizon timeout'); } }), /timeout/);
});
test('P2 replay/idempotency: receipt deterministic; settled replay blocked', () => {
  assert.deepEqual(receipt({}), receipt({}));
  const g = new DuplicateGuard(new MemoryGuardStore());
  const p = { sender: SRC, destination: DST, asset: 'XLM', amount: '5', memo: 's', idempotencyKey: 'pay-1' };
  const r1 = g.reserve(p); assert.equal(r1.reserved, true);
  g.markSettledUnverifiedTestOnly(r1.reservationId, 'hash1');
  assert.equal(g.reserve(p).reserved, false);
  assert.equal(g.release(r1.reservationId).released, false);
});
test('P2 recovery simulation: 100-payment atomic failure, 3 missing accounts', () => {
  const ops = Array.from({ length: 100 }, (_, j) => ({ index: j, type: 'payment', class: j < 3 ? 'op_no_destination' : 'success', destination: DST, asset: 'XLM', amount: '1' }));
  const plan = recoveryPlan({ hash: 'h', memo: '', source: SRC, operations: ops }, { sequences: { [SRC]: '100' } });
  assert.ok(plan.steps.length >= 2);
  const re = plan.steps.find(s => s.action === 'sender_reissues_payments');
  assert.equal(re.payments.length, 97);
});
test('P3 wallet adapter: live gate authorization required, wallet signs once, Aegis never submits', async () => {
  const { buildUnsigned, verifyBeforeSigning } = await import('../src/engines/planner.mjs');
  const S = await import('@stellar/stellar-sdk');
  const w = walletAdapter({ signTransaction: async x => 'signed:' + x });
  // A forged plain-object verdict is not a gate pass (Task C: no bypass).
  assert.equal((await w.signUnsigned({ xdr: 'AAAA', gate: { ok: false } })).signed, false);
  assert.equal((await w.signUnsigned({ xdr: 'AAAA', gate: { ok: true } })).signed, false);
  const src = S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 11));
  const dst = S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 12));
  const plan = { memo: 'm', networkPassphrase: S.Networks.PUBLIC, steps: [{ step: 1,
    action: 'sender_reissues_payments', signer: src, sequenceUsed: '100',
    xdr: buildUnsigned({ source: src, sequence: '100', memo: 'm',
      operations: [S.Operation.payment({ destination: dst, asset: S.Asset.native(), amount: '5' })] }),
    payments: [{ destination: dst, asset: 'XLM', amount: '5', memo: 'm', sender: src, idempotencyKey: 'wallet-1' }] }] };
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const { reservePlan } = await import('../src/engines/guard.mjs');
  const res = reservePlan(plan, guard, 'test');
  const states = { [src]: { exists: true, xlm: 100, balances: {}, trustlines: {}, subentryCount: 0 },
    [dst]: { exists: true, xlm: 10, balances: {}, trustlines: {}, subentryCount: 0 } };
  const gate = verifyBeforeSigning(plan, { guard, reservationIds: res.reservationIds,
    currentSequences: { [src]: '100' }, states });
  assert.equal(gate.ok, true, gate.warning);
  const ok = await w.signUnsigned({ xdr: plan.steps[0].xdr, gate });
  assert.equal(ok.signed, true); assert.equal(ok.submitted, false);
  // Duplicate signing of the same envelope is refused.
  assert.equal((await w.signUnsigned({ xdr: plan.steps[0].xdr, gate })).signed, false);
});
test('P3 soroban/x402/PSP adapters map shapes, refuse secrets/missing keys', () => {
  const inv = sorobanInvocation({ contractId: 'C' + 'A'.repeat(55), method: 'pay', args: ['1'], source: SRC });
  assert.equal(inv.unsigned, true);
  assert.throws(() => sorobanInvocation({ contractId: 'nope', method: 'pay' }));
  assert.equal(x402RequirementToPreflight({ payTo: DST, maxAmountRequired: '5', nonce: 'n1' }).idempotencyKey, 'n1');
  assert.match(x402SettleToRecovery({ success: false }).action, /never blind-retry/);
  assert.equal(pspBatchToPayouts([{ destination: DST, amount: 5, reference: 'r1' }], { sender: SRC })[0].idempotencyKey, 'r1');
  assert.throws(() => pspBatchToPayouts([{ destination: DST, amount: 5 }]));
  assert.match(pspWebhookToEvent({ type: 'payment.failed' }).action, /do not blind-retry/);
});
test('P3 MCP: initialize, tools/list, tools/call fail-closed gate', () => {
  assert.equal(handleMcpRequest({ id: 1, method: 'initialize' }).result.serverInfo.name, 'stellar-praesidium');
  assert.equal(handleMcpRequest({ id: 2, method: 'tools/list' }).result.tools.length, 7);
  const call = handleMcpRequest({ id: 3, method: 'tools/call', params: { name: 'aegis_validate_sequences',
    arguments: { plan: { steps: [{ step: 1, signer: SRC, xdr: 'AAAA', sequenceUsed: null }] }, currentSequences: { [SRC]: '100' } } } });
  assert.equal(call.result.structuredContent.fresh, false);
});

// Fase 6 differential parity: 10,000 deterministic shared vectors
// (1,250 per category x 8 categories)
// (test-vectors/parity-vectors.json, independent spec oracle) run
// against production JS. The identical file runs against the Rust
// kernel in rust/tests/parity_vectors.rs — any disagreement fails CI.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aggregateRisk, lifecycleTransition } from '../src/assurance.mjs';
import { DuplicateGuard, MemoryGuardStore, payoutWellFormed } from '../src/engines/guard.mjs';
import { validatePlanSequences } from '../src/engines/planner.mjs';
import { verifySettlement } from '../src/engines/settlement.mjs';
import { sealReceipt, verifyReceipt, receiptDigest } from '../src/evidence-receipt.mjs';
import { appendEntry, verifyChain } from '../src/chain.mjs';

const doc = JSON.parse(readFileSync(
  new URL('../test-vectors/parity-vectors.json', import.meta.url), 'utf8'));
const byCat = c => doc.cases.filter(x => x.category === c);
let executed = 0; const run = c => { const v = byCat(c); executed += v.length; return v; };

test('parity vectors: exactly 10000 deterministic cases, 8 categories x 1250', () => {
  assert.equal(doc.count, 10000, `count ${doc.count}`);
  assert.equal(doc.cases.length, 10000);
  for (const c of ['verdict','reservation','idempotency','gate',
    'settlement','recovery','receipt','hashchain'])
    assert.equal(byCat(c).length, 1250, c);
});

test('parity verdict (1250)', () => {
  for (const c of run('verdict')) {
    const v = aggregateRisk(c.input.severities);
    assert.equal(v, c.expected.verdict, c.id);
    assert.equal(v === 'GO', c.expected.maySign, c.id);
  }
});

function guardOutcomes(attempts) {
  const g = new DuplicateGuard(new MemoryGuardStore());
  return attempts.map(p => {
    const r = g.reserve(p, 'parity', { confirmSimilar: !!p.confirmSimilar });
    return r.reserved ? 'reserved'
      : r.requiresConfirmation ? 'needs_confirmation' : 'blocked';
  });
}
test('parity reservation (1250)', () => {
  for (const c of run('reservation'))
    assert.deepEqual(guardOutcomes(c.input.attempts), c.expected.outcomes, c.id);
});
test('parity idempotency (1250)', () => {
  for (const c of run('idempotency'))
    assert.deepEqual(guardOutcomes(c.input.attempts), c.expected.outcomes, c.id);
});

test('parity gate sequence+binding (1250)', () => {
  for (const c of run('gate')) {
    const { steps, currentSequence, bindingMode, simulationSafe } = c.input;
    const plan = { steps: steps.map(s => ({ step: s.step, action: s.action,
      signer: s.signer, xdr: s.hasXdr ? 'AAAA' : null, blocked: s.blocked,
      sequenceUsed: s.sequenceUsed == null ? null : String(s.sequenceUsed),
      payments: [s.payout] })) };
    const seq = validatePlanSequences(plan,
      currentSequence == null ? {} : { [steps[0].signer]: String(currentSequence) });
    const staleSteps = seq.stale.map(s => s.step);
    const unverifiedSteps = seq.stale.filter(s => s.unverified).map(s => s.step);
    const blockedSteps = steps.filter(s => s.blocked
      || (!s.hasXdr && s.action !== 'operator_tops_up_sender_before_retry'))
      .map(s => s.step);
    // Reservation binding through the production guard: reserve every
    // payout, then supply ids per bindingMode and match exactly.
    const g = new DuplicateGuard(new MemoryGuardStore());
    const ids = steps.map(s => g.reserve(s.payout, 'parity').reservationId);
    const supplied = bindingMode === 'all' ? ids
      : bindingMode === 'none' ? []
      : bindingMode === 'partial' ? ids.slice(1)
      : [...ids, ids[0]];
    const used = new Set(); let missing = 0;
    for (const s of steps) {
      const idx = supplied.findIndex((id, j) => !used.has(j) && id
        && g.getReservation(id)?.status === 'reserved'
        && g.getReservation(id).payout.idempotencyKey === s.payout.idempotencyKey
        && g.getReservation(id).payout.sender === s.payout.sender);
      if (idx >= 0) used.add(idx); else missing++;
    }
    const bound = missing === 0 && supplied.length === used.size;
    const structural = steps.some(s => !s.hasXdr
      && s.action === 'operator_tops_up_sender_before_retry');
    const ok = staleSteps.length === 0 && blockedSteps.length === 0
      && bound && simulationSafe && !structural;
    assert.deepEqual({ ok,
      label: ok ? 'READY FOR HUMAN SIGNING' : 'DRAFT — DO NOT SIGN',
      staleSteps, unverifiedSteps, blockedSteps, bound }, c.expected, c.id);
  }
});

test('parity settlement (1250)', () => {
  for (const c of run('settlement')) {
    const { payout, tx, operationIndex } = c.input;
    const ops = tx.operations.map(op => ({ type: op.type,
      source_account: op.source, to: op.to, amount: op.amount,
      ...(op.asset === 'XLM' || op.asset === 'native'
        ? { asset_type: 'native' }
        : { asset_type: 'credit_alphanum4',
            asset_code: op.asset.split(':')[0],
            asset_issuer: op.asset.split(':')[1] }) }));
    const r = verifySettlement(payout,
      { hash: tx.hash, successful: tx.successful, ledger: tx.ledger,
        source_account: tx.source, memo: tx.memo,
        memo_type: tx.memo ? 'text' : 'none' }, ops, operationIndex);
    const outcome = r.proven ? 'proven'
      : r.outcome === 'failed_on_chain' ? 'failed_on_chain'
      : r.outcome === 'ambiguous' ? 'ambiguous' : 'no_match';
    assert.equal(outcome, c.expected.outcome, c.id);
    assert.equal(r.operationIndex ?? null, c.expected.operationIndex, c.id);
  }
});

test('parity recovery lifecycle (1250)', () => {
  for (const c of run('recovery'))
    assert.equal(lifecycleTransition(c.input.from, c.input.to).ok,
      c.expected.ok, c.id);
});

test('parity receipt digest+validity (1250)', () => {
  for (const c of run('receipt')) {
    const sealed = sealReceipt(c.input.receipt);
    assert.equal(receiptDigest(c.input.receipt), c.expected.digest, c.id);
    const candidate = c.input.tamper
      ? { ...sealed, amount: '999' } : sealed;
    assert.equal(verifyReceipt(candidate).ok, c.expected.ok, c.id);
  }
});

test('parity hashchain (1250)', () => {
  for (const c of run('hashchain')) {
    let chain = [];
    for (const e of c.input.entries)
      chain = appendEntry(chain, { type: e.type, payload: e.payload,
        atMs: e.atMs, expiresAtMs: e.expiresAtMs });
    assert.deepEqual(chain.map(e => e.hash), c.expected.hashes, c.id);
    const candidate = c.input.tamperIndex == null ? chain
      : chain.map((e, i) => i === c.input.tamperIndex
          ? { ...e, payload: { ...e.payload, n: 424242 } } : e);
    const v = verifyChain(candidate, { nowMs: 1766534400000 + 10000 });
    assert.equal(v.ok, c.expected.ok, c.id);
    if (c.expected.ok) assert.equal(v.head, c.expected.head, c.id);
  }
});

// Regression (CI run 51674362880): malformed / missing / boundary /
// overflow / duplicate / UNKNOWN inputs fail closed identically to Rust.
test('parity edge regression: malformed, missing, boundary, overflow, duplicate, UNKNOWN', () => {
  const base = { sender: 'GAAA', destination: 'GBBB', asset: 'XLM',
    amount: '1', memo: '', idempotencyKey: 'edge-1' };
  for (const amount of ['0', '-5', '1.00000001', '1e3', 'NaN', '', '.5', '5.',
    '922337203685.4775808', '999999999999999999999999999999999999999999'])
    assert.equal(payoutWellFormed({ ...base, amount }), false, amount);
  assert.equal(payoutWellFormed({ ...base, amount: '922337203685.4775807' }), true);
  assert.equal(payoutWellFormed({ ...base, amount: '0.0000001' }), true);
  for (const bad of [{ sender: '' }, { destination: undefined },
    { asset: null }, { idempotencyKey: '' }])
    assert.equal(payoutWellFormed({ ...base, ...bad }), false, JSON.stringify(bad));
  assert.equal(payoutWellFormed({}), false);
  assert.equal(payoutWellFormed(null), false);
  const g = new DuplicateGuard(new MemoryGuardStore());
  assert.equal(g.reserve(base, 'edge').reserved, true);
  assert.equal(g.reserve(base, 'edge').reserved, false, 'duplicate blocked');
  assert.equal(aggregateRisk(['unverified']), 'UNVERIFIED');
  assert.equal(lifecycleTransition('UNKNOWN', 'RESERVED').ok, false);
  assert.equal(lifecycleTransition('UNKNOWN', 'DRAFT').ok, false);
  assert.equal(lifecycleTransition('NOPE', 'SETTLED').ok, false);
});

test('parity vectors: all cases executed (marker)', () => {
  assert.equal(executed, doc.count, `executed ${executed} of ${doc.count}`);
  assert.ok(executed >= 10000, 'zero/short execution must fail');
  console.log(`PARITY VECTORS EXECUTED: ${executed} cases`);
});

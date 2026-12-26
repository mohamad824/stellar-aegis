// Property-based invariants (seeded, deterministic — same seed, same
// cases, every run). Complements the 10,000 shared parity vectors:
// these assert safety properties over generated inputs rather than
// fixed expected outputs.
import test from 'node:test'; import assert from 'node:assert/strict';
import { DuplicateGuard, MemoryGuardStore } from '../src/engines/guard.mjs';
import { verifySettlement } from '../src/engines/settlement.mjs';
import { lifecycleTransition, LIFECYCLE_STATES } from '../src/assurance.mjs';

// mulberry32 — tiny deterministic PRNG; seed fixed for reproducibility.
function rng(seed) { let a = seed >>> 0; return () => {
  a |= 0; a = a + 0x6D2B79F5 | 0;
  let t = Math.imul(a ^ a >>> 15, 1 | a);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const S = 'GB5MCMT7TWZ6JLRXVXLPSB6XSGNXOGLSCSYAXQJ3FSEW23KYGIMDMC67';
const D = 'GCUSAKBR7X74PK7PN4IKEWJIX6IBRP6HHCR6HS4CUF5STYNKFDKXDJFP';
const D2 = 'GDJEHHB2ZSHBCEDPSMW6ESQXO4W7ECT2A7VRHKHIPEYW6NXMTVSA37XJ';

test('property: exactly one reservation wins per idempotency key', () => {
  const rand = rng(20261226);
  for (let trial = 0; trial < 200; trial++) {
    const g = new DuplicateGuard(new MemoryGuardStore());
    const attempts = 2 + Math.floor(rand() * 20);
    let wins = 0;
    for (let i = 0; i < attempts; i++) {
      const r = g.reserve({ sender: S, destination: D, asset: 'XLM',
        amount: String(1 + Math.floor(rand() * 100)), memo: '',
        idempotencyKey: 'prop-key' }, `op-${i}`);
      if (r.reserved) wins++;
    }
    assert.equal(wins, 1, `trial ${trial}: ${wins} winners`);
  }
});

test('property: distinct idempotency keys never block each other', () => {
  const g = new DuplicateGuard(new MemoryGuardStore());
  for (let i = 0; i < 100; i++) {
    const r = g.reserve({ sender: S, destination: D, asset: 'XLM',
      amount: String(i + 1), memo: '', idempotencyKey: `k-${i}` }, 'op');
    assert.equal(r.reserved, true, `key k-${i} blocked`);
  }
});

test('property: settlement is never proven when any field is mutated', () => {
  const rand = rng(987654321);
  const payout = { sender: S, destination: D, asset: 'XLM',
    amount: '5', memo: 'pay-1' };
  const baseTx = { hash: 'a'.repeat(64), successful: true, ledger: 100,
    source_account: S, memo: 'pay-1', memo_type: 'text' };
  const baseOp = { type: 'payment', source_account: S, to: D,
    amount: '5.0000000', asset_type: 'native' };
  assert.equal(verifySettlement(payout, baseTx, [baseOp]).proven, true);
  const mutations = [
    (tx, op) => { op.to = D2; },
    (tx, op) => { op.amount = '5.0000001'; },
    (tx, op) => { op.amount = '4.9999999'; },
    (tx, op) => { op.source_account = D2; },
    (tx, op) => { op.asset_type = 'credit_alphanum4';
      op.asset_code = 'USDC'; op.asset_issuer = S; },
    (tx) => { tx.successful = false; },
    (tx) => { tx.memo = 'pay-2'; },
    (tx) => { tx.ledger = 0; },
    (tx, op) => { op.type = 'create_account'; },
  ];
  for (let i = 0; i < 500; i++) {
    const tx = { ...baseTx }; const op = { ...baseOp };
    mutations[Math.floor(rand() * mutations.length)](tx, op);
    assert.equal(verifySettlement(payout, tx, [op]).proven, false,
      `mutation case ${i} proven`);
  }
});

test('property: lifecycle transitions are deterministic and terminal-safe', () => {
  for (const from of LIFECYCLE_STATES)
    for (const to of LIFECYCLE_STATES) {
      const a = lifecycleTransition(from, to);
      const b = lifecycleTransition(from, to);
      assert.deepEqual(a, b, `${from}->${to} nondeterministic`);
    }
  // No state may transition back into an early state once settled/failed
  // if such states exist — checked generically: self-transitions of
  // terminal-looking states must not resurrect.
  for (const s of LIFECYCLE_STATES)
    if (/SETTLED|FAILED|VERIFIED/.test(s))
      for (const to of LIFECYCLE_STATES)
        if (/DRAFT|PENDING|RESERVED/.test(to))
          assert.equal(lifecycleTransition(s, to).ok, false,
            `${s}->${to} resurrects`);
});

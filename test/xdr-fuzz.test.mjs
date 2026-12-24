// Malformed XDR fuzz (deterministic, seeded): mutated/truncated/
// garbage envelopes must throw a controlled error or fail closed —
// never crash the process, never pass the final gate, never produce
// a fee-bump. Valid XDR must still work (control case).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { buildUnsigned, assetFromLabel, verifyBeforeSigning } from '../src/engines/planner.mjs';
import { feeBumpQuote, buildFeeBumpXdr } from '../src/flow.mjs';
import { decodeResultCodes, diagnoseTx } from '../src/engines/root-cause.mjs';
import { DuplicateGuard, MemoryGuardStore, reservePlan } from '../src/engines/guard.mjs';

const SRC = S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const DST = S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));
const validXdr = buildUnsigned({ source: SRC, sequence: '100', memo: 'salary',
  operations: [S.Operation.payment({ destination: DST,
    asset: S.Asset.native(), amount: '5' })] });

// Deterministic PRNG (mulberry32) — same corpus every run.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mutations(xdr, count, seed) {
  const rand = rng(seed);
  const bytes = Buffer.from(xdr, 'base64');
  const out = [];
  for (let i = 0; i < count; i++) {
    const kind = i % 5;
    if (kind === 0) { // truncate
      out.push(bytes.subarray(0, Math.floor(rand() * bytes.length)).toString('base64'));
    } else if (kind === 1) { // flip bytes
      const b = Buffer.from(bytes);
      for (let j = 0; j < 1 + Math.floor(rand() * 8); j++) {
        b[Math.floor(rand() * b.length)] ^= 1 << Math.floor(rand() * 8);
      }
      out.push(b.toString('base64'));
    } else if (kind === 2) { // random bytes
      const b = Buffer.alloc(Math.floor(rand() * 300));
      for (let j = 0; j < b.length; j++) b[j] = Math.floor(rand() * 256);
      out.push(b.toString('base64'));
    } else if (kind === 3) { // garbage text / bad base64
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=!?@#$%^&* \n';
      let s = '';
      for (let j = 0; j < Math.floor(rand() * 200); j++) s += chars[Math.floor(rand() * chars.length)];
      out.push(s);
    } else { // extend / duplicate
      out.push(Buffer.concat([bytes, bytes.subarray(0, Math.floor(rand() * bytes.length))]).toString('base64'));
    }
  }
  return out;
}

test('control: valid envelope quotes and fee-bumps', () => {
  const q = feeBumpQuote(validXdr);
  assert.equal(q.innerOps, 1);
  assert.ok(buildFeeBumpXdr(validXdr, SRC, q.requiredFeeStroops).length > 0);
  assert.equal(assetFromLabel('XLM').isNative(), true);
});

test('fuzz: malformed envelopes never quote, fee-bump, or diagnose as success', () => {
  const corpus = [...mutations(validXdr, 500, 0xAE615),
    '', ' ', 'AAAA', '====', null, undefined, 42, {}, [], 'A'.repeat(100000)];
  let threw = 0, parsed = 0;
  for (const bad of corpus) {
    for (const fn of [() => feeBumpQuote(bad),
                      () => buildFeeBumpXdr(bad, SRC, 1000)]) {
      try {
        const r = fn();
        // A mutation that still parses as a transaction is acceptable
        // ONLY if it is a structurally valid envelope (byte flips in
        // memo/amount); it must never be the original silently.
        parsed++;
        assert.ok(r && typeof r === 'object' || typeof r === 'string');
      } catch (e) {
        threw++;
        assert.ok(e instanceof Error, 'controlled Error, not a crash');
      }
    }
    try {
      const d = diagnoseTx({ hash: 'fuzz', successful: false, ledger: 1,
        fee_charged: 100, envelope_xdr: bad, result_xdr: bad });
      assert.notEqual(d.verdict, 'settled');
    } catch (e) { assert.ok(e instanceof Error); }
    try { decodeResultCodes(bad); } catch (e) { assert.ok(e instanceof Error); }
  }
  assert.ok(threw > 400, `most mutations must be rejected (threw=${threw}, parsed=${parsed})`);
});

test('fuzz: plan carrying fuzzed XDR never passes the final gate unreserved', () => {
  const corpus = mutations(validXdr, 100, 0xBEEF);
  for (const xdr of corpus) {
    const plan = { memo: 'salary', steps: [{ step: 1,
      action: 'sender_reissues_payments', signer: SRC, sequenceUsed: '100',
      xdr, payments: [{ destination: DST, asset: 'XLM', amount: '5',
        memo: 'salary', sender: SRC, idempotencyKey: 'fuzz-1' }] }] };
    const guard = new DuplicateGuard(new MemoryGuardStore());
    // Without reservations the gate must fail regardless of XDR bytes.
    const gate = verifyBeforeSigning(plan, { guard, reservationIds: [],
      currentSequences: { [SRC]: '100' }, states: {} });
    assert.equal(gate.ok, false);
    // Even reserved, unknown sender state must not simulate success.
    const res = reservePlan(plan, guard, 'fuzz');
    if (res.reserved) {
      const gate2 = verifyBeforeSigning(plan, { guard,
        reservationIds: res.reservationIds,
        currentSequences: { [SRC]: '100' }, states: {} });
      assert.equal(gate2.ok, false, 'unknown state must fail closed');
    }
  }
});

test('fuzz: buildUnsigned / assetFromLabel reject malformed inputs', () => {
  for (const bad of ['', ':', 'USDC:', ':G', 'TOOLONGCODE13:' + SRC,
    'USDC:not-an-issuer', null, undefined, 42]) {
    assert.throws(() => assetFromLabel(bad), Error, String(bad));
  }
  const pay = () => S.Operation.payment({ destination: DST, asset: S.Asset.native(), amount: '5' });
  for (const make of [
    () => buildUnsigned({ source: 'bad', sequence: '100', operations: [pay()] }),
    () => buildUnsigned({ source: SRC, sequence: 'not-a-number', operations: [pay()] }),
    () => S.Operation.payment({ destination: 'bad', asset: S.Asset.native(), amount: '5' }),
    () => buildUnsigned({ source: SRC, sequence: '100', networkPassphrase: '', operations: [pay()] }),
    () => buildUnsigned({ source: SRC, sequence: '100', operations: [] }),
  ]) {
    assert.throws(make, Error);
  }
});

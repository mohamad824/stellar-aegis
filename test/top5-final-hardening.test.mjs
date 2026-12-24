// Fase 2/3 top5 final hardening: production markSettledVerified,
// full reservation binding, Horizon fetch fail-closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DuplicateGuard, MemoryGuardStore, reservePlan, planDigest } from '../src/engines/guard.mjs';
import { SqliteGuardStore } from '../src/stores/sqlite-store.mjs';
import { fetchLedgerEvidence, settleWithLedgerProof } from '../src/engines/settlement.mjs';

const SRC = 'G' + 'A'.repeat(55), DST = 'G' + 'B'.repeat(55), EVIL = 'G' + 'C'.repeat(55);
const NOW = 1_800_000_000_000;
let n = 0;
const payout = (over = {}) => ({ sender: SRC, destination: DST, asset: 'XLM',
  amount: '10.0000000', memo: 'm1', idempotencyKey: `k-${++n}`, ...over });
const evidence = (over = {}) => ({ network: 'testnet', hash: 'a'.repeat(64),
  expectedHash: 'a'.repeat(64), ledger: 12345, successful: true,
  sourceAccount: SRC, memo: 'm1', memoType: 'text',
  createdAt: new Date(NOW - 60_000).toISOString(), fetchedAtMs: NOW - 1000,
  operationsComplete: true,
  operations: [{ type: 'payment', source: SRC, to: DST, asset_type: 'native',
    amount: '10.0000000' }], ...over });
const reserved = (guard, p = payout(), opts = {}) => {
  const r = guard.reserve(p, 'op', { ttlMs: null, binding: { network: 'testnet' }, ...opts });
  assert.equal(r.reserved, true, r.detail);
  return { p, id: r.reservationId };
};

test('markSettledVerified: happy path stores digest+timestamp; replay idempotent', () => {
  const g = new DuplicateGuard(new MemoryGuardStore());
  const { id } = reserved(g);
  const r = g.markSettledVerified(id, evidence(), { nowMs: NOW });
  assert.equal(r.settled, true); assert.equal(r.ledger, 12345);
  assert.equal(r.operationIndex, 0); assert.match(r.evidenceDigest, /^[0-9a-f]{64}$/);
  const rec = g.getReservation(id);
  assert.equal(rec.status, 'settled'); assert.equal(rec.settlement.digest, r.evidenceDigest);
  assert.equal(rec.settledAt, new Date(NOW).toISOString());
  const replay = g.markSettledVerified(id, evidence(), { nowMs: NOW });
  assert.equal(replay.outcome, 'already'); assert.equal(replay.settled, false);
  // Different evidence after settlement: conflict, never overwrite.
  const other = g.markSettledVerified(id,
    evidence({ hash: 'b'.repeat(64), expectedHash: 'b'.repeat(64) }), { nowMs: NOW });
  assert.equal(other.settled, false); assert.equal(other.outcome, 'conflict');
  assert.equal(g.getReservation(id).hash, 'a'.repeat(64));
});

test('markSettledVerified: forged/mismatch matrix all refused, record untouched', () => {
  const cases = [
    ['amount +1 stroop', { operations: [{ type: 'payment', source: SRC, to: DST, asset_type: 'native', amount: '10.0000001' }] }, 'no_matching_operation'],
    ['amount -1 stroop', { operations: [{ type: 'payment', source: SRC, to: DST, asset_type: 'native', amount: '9.9999999' }] }, 'no_matching_operation'],
    ['wrong destination', { operations: [{ type: 'payment', source: SRC, to: EVIL, asset_type: 'native', amount: '10.0000000' }] }, 'no_matching_operation'],
    ['wrong sender', { operations: [{ type: 'payment', source: EVIL, to: DST, asset_type: 'native', amount: '10.0000000' }] }, 'no_matching_operation'],
    ['wrong asset', { operations: [{ type: 'payment', source: SRC, to: DST, asset_type: 'credit_alphanum4', asset_code: 'USD', asset_issuer: EVIL, amount: '10.0000000' }] }, 'no_matching_operation'],
    ['wrong memo', { memo: 'other' }, 'memo_mismatch'],
    ['hash memo type', { memoType: 'hash' }, 'memo_mismatch'],
    ['failed tx', { successful: false }, 'failed_on_chain'],
    ['missing successful', { successful: undefined }, 'malformed_evidence'],
    ['ledger zero', { ledger: 0 }, 'malformed_evidence'],
    ['wrong network', { network: 'public' }, 'network_mismatch'],
    ['unknown network', { network: 'futurenet' }, 'unknown_network'],
    ['hash mismatch', { expectedHash: 'b'.repeat(64) }, 'hash_mismatch'],
    ['malformed hash', { hash: 'xyz', expectedHash: 'xyz' }, 'malformed_hash'],
    ['partial ops', { operationsComplete: false }, 'partial_evidence'],
    ['stale evidence', { fetchedAtMs: NOW - 11 * 60_000 }, 'expired_evidence'],
    ['future evidence', { fetchedAtMs: NOW + 10 * 60_000 }, 'expired_evidence'],
    ['no ops', { operations: [] }, 'no_matching_operation'],
    ['non-payment op', { operations: [{ type: 'create_account', source: SRC, to: DST, asset_type: 'native', amount: '10.0000000' }] }, 'no_matching_operation'],
  ];
  for (const [name, over, outcome] of cases) {
    const g = new DuplicateGuard(new MemoryGuardStore());
    const { id } = reserved(g);
    const r = g.markSettledVerified(id, evidence(over), { nowMs: NOW });
    assert.equal(r.settled, false, name);
    assert.equal(r.outcome, outcome, `${name}: ${r.outcome}`);
    assert.equal(g.getReservation(id).status, 'reserved', name);
  }
  // Bare hash / null evidence / unknown reservation.
  const g = new DuplicateGuard(new MemoryGuardStore());
  const { id } = reserved(g);
  assert.equal(g.markSettledVerified(id, 'a'.repeat(64), { nowMs: NOW }).settled, false);
  assert.equal(g.markSettledVerified(id, null, { nowMs: NOW }).settled, false);
  assert.equal(g.markSettledVerified('nope', evidence(), { nowMs: NOW }).outcome, 'unknown_reservation');
});

test('evidence for another reservation / reused identity / ambiguous refused', () => {
  const g = new DuplicateGuard(new MemoryGuardStore());
  const a = reserved(g, payout({ amount: '10.0000000' }));
  const b = reserved(g, payout({ amount: '20.0000000' }));
  // Evidence paying 10 cannot settle the 20 reservation.
  assert.equal(g.markSettledVerified(b.id, evidence(), { nowMs: NOW }).settled, false);
  assert.equal(g.markSettledVerified(a.id, evidence(), { nowMs: NOW }).settled, true);
  // Identical payout, different key: same ledger operation cannot
  // settle a second reservation.
  const c = reserved(g, payout({ amount: '10.0000000' }));
  const reused = g.markSettledVerified(c.id, evidence(), { nowMs: NOW });
  assert.equal(reused.settled, false); assert.equal(reused.outcome, 'evidence_reused');
  assert.equal(g.getReservation(c.id).status, 'reserved');
  // Ambiguous: two identical ops, no bound index.
  const d = reserved(g, payout({ amount: '10.0000000' }));
  const op = evidence().operations[0];
  const amb = g.markSettledVerified(d.id,
    evidence({ hash: 'd'.repeat(64), expectedHash: 'd'.repeat(64), operations: [op, op] }),
    { nowMs: NOW });
  assert.equal(amb.outcome, 'ambiguous');
  // Bound index resolves ambiguity; wrong bound index refuses.
  const e = reserved(g, payout({ amount: '10.0000000' }),
    { binding: { network: 'testnet', operationIndex: 1 } });
  assert.equal(g.markSettledVerified(e.id,
    evidence({ hash: 'e'.repeat(64), expectedHash: 'e'.repeat(64), operations: [op, op] }),
    { nowMs: NOW }).settled, true);
});

test('expired reservation cannot settle; settled identity cannot re-reserve', () => {
  const g = new DuplicateGuard(new MemoryGuardStore());
  const p = payout();
  const r = g.reserve(p, 'op', { ttlMs: 1, binding: { network: 'testnet' } });
  const until = Date.now() + 10; while (Date.now() < until); // lease really expires
  const later = Date.now() + 5000;
  const ev = evidence({ fetchedAtMs: later - 100, createdAt: new Date(later - 60_000).toISOString() });
  const out = g.markSettledVerified(r.reservationId, ev, { nowMs: later });
  assert.equal(out.settled, false); assert.equal(out.outcome, 'expired_reservation');
  // After expiry the key frees for a NEW reservation (new ID)...
  const r2 = g.reserve(p, 'op', { binding: { network: 'testnet' } });
  assert.equal(r2.reserved, true); assert.notEqual(r2.reservationId, r.reservationId);
  // ...but once settled, the same sender+key is blocked forever, even
  // with different payout attributes (duplicate identity).
  assert.equal(g.markSettledVerified(r2.reservationId,
    evidence({ fetchedAtMs: Date.now(), createdAt: new Date(Date.now() - 60_000).toISOString() }), {}).settled, true);
  assert.equal(g.reserve(p, 'op').reserved, false);
  assert.equal(g.reserve({ ...p, amount: '99.0000000', destination: EVIL }, 'op').reserved, false);
});

test('concurrent settle attempts: exactly one wins (memory + sqlite)', async () => {
  for (const store of [new MemoryGuardStore(),
    new SqliteGuardStore(join(mkdtempSync(join(tmpdir(), 'aegis-')), 'g.db'))]) {
    const g = new DuplicateGuard(store);
    const { id } = reserved(g);
    const results = await Promise.all(Array.from({ length: 32 }, async () =>
      g.markSettledVerified(id, evidence(), { nowMs: NOW })));
    assert.equal(results.filter(r => r.settled).length, 1);
    assert.equal(results.filter(r => r.outcome === 'already').length, 31);
    store.close?.();
  }
  // SQLite unique evidence identity across two reservations.
  const store = new SqliteGuardStore(join(mkdtempSync(join(tmpdir(), 'aegis-')), 'g.db'));
  const g = new DuplicateGuard(store);
  const a = reserved(g), b = reserved(g);
  assert.equal(g.markSettledVerified(a.id, evidence(), { nowMs: NOW }).settled, true);
  assert.equal(g.markSettledVerified(b.id, evidence(), { nowMs: NOW }).outcome, 'evidence_reused');
  store.close();
});

test('reservation binding: malformed binding refused; reservePlan binds plan/network/envelope', () => {
  const g = new DuplicateGuard(new MemoryGuardStore());
  assert.equal(g.reserve(payout(), 'op', { binding: { network: 'mars' } }).reserved, false);
  assert.equal(g.reserve(payout(), 'op', { binding: { planDigest: 'zz' } }).reserved, false);
  assert.equal(g.reserve(payout(), 'op', { binding: { operationIndex: -1 } }).reserved, false);
  const plan = { memo: 'm1', networkPassphrase: 'Test SDF Network ; September 2015',
    steps: [{ step: 1, action: 'sender_reissues_payments', signer: SRC, xdr: 'AAAA',
      payments: [{ destination: DST, asset: 'XLM', amount: '10.0000000', memo: 'm1',
        sender: SRC, idempotencyKey: `plan-${++n}` }] }] };
  const res = reservePlan(plan, g, 'op');
  assert.equal(res.reserved, true, res.detail);
  const rec = g.getReservation(res.reservationIds[0]);
  assert.equal(rec.binding.network, 'testnet');
  assert.equal(rec.binding.planDigest, planDigest(plan, 'testnet'));
  assert.match(rec.binding.envelopeDigest, /^[0-9a-f]{64}$/);
  assert.equal(rec.binding.operationIndex, 0);
  // Evidence from the wrong network cannot settle a testnet-bound plan.
  assert.equal(g.markSettledVerified(res.reservationIds[0],
    evidence({ network: 'public' }), { nowMs: NOW }).outcome, 'network_mismatch');
});

const horizonTx = (over = {}) => ({ hash: 'a'.repeat(64), successful: true, ledger: 777,
  source_account: SRC, memo: 'm1', memo_type: 'text', operation_count: 1,
  created_at: new Date(NOW - 60_000).toISOString(), ...over });
const horizonOp = { type: 'payment', source_account: SRC, to: DST,
  asset_type: 'native', amount: '10.0000000' };
const fakeFetch = (tx, ops) => async url => ({ ok: true, status: 200,
  json: async () => url.includes('/operations')
    ? { _embedded: { records: ops }, _links: {} } : tx });

test('Horizon fetch: timeout/404/500/partial/cross-origin pagination fail closed', async () => {
  const hash = 'a'.repeat(64);
  const timeout = await fetchLedgerEvidence(hash, { network: 'testnet', nowMs: NOW,
    fetchFn: async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; } });
  assert.equal(timeout.outcome, 'horizon_timeout');
  const notFound = await fetchLedgerEvidence(hash, { network: 'testnet', nowMs: NOW,
    fetchFn: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
  assert.equal(notFound.outcome, 'not_found');
  const five = await fetchLedgerEvidence(hash, { network: 'testnet', nowMs: NOW,
    fetchFn: async () => ({ ok: false, status: 503, json: async () => ({}) }) });
  assert.equal(five.outcome, 'horizon_error');
  // operation_count says 2, page yields 1: partial.
  const partial = await fetchLedgerEvidence(hash, { network: 'testnet', nowMs: NOW,
    fetchFn: fakeFetch(horizonTx({ operation_count: 2 }), [horizonOp]) });
  assert.equal(partial.outcome, 'partial_evidence');
  // Operations endpoint 500 after tx OK: partial, never zero-ops proof.
  const opsDown = await fetchLedgerEvidence(hash, { network: 'testnet', nowMs: NOW,
    fetchFn: async url => url.includes('/operations')
      ? { ok: false, status: 500, json: async () => ({}) }
      : { ok: true, status: 200, json: async () => horizonTx() } });
  assert.equal(opsDown.ok, false);
  // Cross-origin pagination link refused.
  const page = Array.from({ length: 200 }, () => horizonOp);
  const evil = await fetchLedgerEvidence(hash, { network: 'testnet', nowMs: NOW,
    fetchFn: async url => ({ ok: true, status: 200, json: async () =>
      url.includes('/operations')
        ? { _embedded: { records: page },
            _links: { next: { href: `https://evil.example/transactions/${hash}/operations?cursor=1` } } }
        : horizonTx({ operation_count: 400 }) }) });
  assert.equal(evil.outcome, 'partial_evidence');
});

test('settleWithLedgerProof: production path settles only on proven evidence', async () => {
  const g = new DuplicateGuard(new MemoryGuardStore());
  const { id } = reserved(g);
  const bad = await settleWithLedgerProof(g, id, 'a'.repeat(64),
    { network: 'testnet', nowMs: NOW, fetchFn: fakeFetch(horizonTx(), [{ ...horizonOp, amount: '10.0000001' }]) });
  assert.equal(bad.settled, false);
  assert.equal(g.getReservation(id).status, 'reserved');
  const ok = await settleWithLedgerProof(g, id, 'a'.repeat(64),
    { network: 'testnet', nowMs: NOW, fetchFn: fakeFetch(horizonTx(), [horizonOp]) });
  assert.equal(ok.settled, true); assert.equal(ok.ledger, 777);
  assert.equal(g.getReservation(id).status, 'settled');
  const down = await settleWithLedgerProof(g, id, 'b'.repeat(64),
    { network: 'testnet', nowMs: NOW, fetchFn: async () => { throw new Error('down'); } });
  assert.equal(down.settled, false); assert.equal(down.outcome, 'horizon_unreachable');
});

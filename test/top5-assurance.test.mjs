import test from 'node:test'; import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { validateAssurance, assetIntelligence, Lifecycle, Monitor } from '../src/assurance.mjs';
import { appendEntry, verifyChain, exportChain, importAndVerifyChain } from '../src/chain.mjs';
import { RecoveryMachine } from '../src/recovery-machine.mjs';
import { fetchHorizonSettlement } from '../src/ledger-settlement.mjs';
import { SqliteChainStore, PostgresChainStore } from '../src/hashchain-store.mjs';
import { runSimulator } from '../src/simulator12.mjs';

const kp = () => S.Keypair.random().publicKey();
const snd = kp(), dst = kp(), iss = kp(), now = 1766534400000;
const base = { sender: snd, destination: dst, asset: 'XLM', amount: '10', memo: 'm1',
  networkPassphrase: S.Networks.TESTNET, expectedNetwork: 'testnet', feeStroops: 100,
  timebounds: { minTime: 0, maxTime: now / 1000 + 300 }, sequence: '101', idempotencyKey: 'k1' };
const acct = (o = {}) => ({ exists: true, sequence: '100', balanceXlm: '1000', subentryCount: 1, balances: {}, ...o });
const ev = (o = {}) => ({ fetchedAtMs: now, senderAccount: acct(), destAccount: acct(), ...o });

test('assurance GO deterministic; missing evidence UNVERIFIED never GO', () => {
  assert.equal(validateAssurance(base, ev(), { nowMs: now }).verdict, 'GO');
  assert.deepEqual(validateAssurance(base, ev(), { nowMs: now }).reasonCodes,
    validateAssurance(base, ev(), { nowMs: now }).reasonCodes);
  assert.equal(validateAssurance(base, {}, { nowMs: now }).verdict, 'UNVERIFIED');
  assert.equal(validateAssurance(base, ev({ fetchedAtMs: now - 999999 }), { nowMs: now }).verdict, 'UNVERIFIED');
});
test('assurance WILL_FAIL: trustline, sequence, duplicate, tamper, network', () => {
  const issued = `USDC:${iss}`;
  const v = validateAssurance({ ...base, asset: issued }, ev(), { nowMs: now });
  assert.equal(v.verdict, 'WILL_FAIL'); assert.ok(v.reasonCodes.includes('DESTINATION_NO_TRUSTLINE'));
  assert.ok(validateAssurance({ ...base, sequence: '5' }, ev(), { nowMs: now }).reasonCodes.includes('SEQUENCE_MISMATCH'));
  assert.ok(validateAssurance(base, ev({ duplicate: { seen: true } }), { nowMs: now }).reasonCodes.includes('DUPLICATE_SEEN'));
  assert.ok(validateAssurance({ ...base, xdrHash: 'a', expectedXdrHash: 'b' }, ev(), { nowMs: now }).reasonCodes.includes('XDR_TAMPER'));
  assert.ok(validateAssurance({ ...base, networkPassphrase: S.Networks.PUBLIC }, ev(), { nowMs: now }).reasonCodes.includes('NETWORK_MISMATCH'));
});
test('asset intelligence facts vs heuristics, look-alike', () => {
  const a = assetIntelligence(`USDC:${iss}`, { knownIssuers: { USDC: snd } });
  assert.equal(a.authenticity, 'look_alike_suspect'); assert.ok(a.heuristics.length);
  assert.equal(assetIntelligence('XLM').authenticity, 'native');
});
test('lifecycle illegal transitions rejected, UNKNOWN cannot reissue', () => {
  const l = new Lifecycle('x', now);
  assert.equal(l.transition('SETTLED', now).ok, false);
  for (const s of ['VALIDATED','RESERVED','READY_TO_SIGN','SIGNED_BY_OPERATOR','SUBMITTED','UNKNOWN'])
    assert.equal(l.transition(s, now).ok, true, s);
  assert.equal(l.transition('DRAFT', now).ok, false);
  assert.equal(l.transition('SETTLED', now).ok, true);
});
test('monitor polling alerts + bounded backoff exhaustion', async () => {
  let n = 0;
  const m = new Monitor({ pollFn: async () => ({ state: ++n < 3 ? 'PENDING' : 'UNKNOWN', sequence: String(n) }),
    baseDelayMs: 1, maxDelayMs: 2, maxPolls: 3, sleep: async () => {} });
  const r = await m.pollUntil([{ id: 'p1', state: 'RESERVED', expiresAtMs: now - 1 }], () => false, () => now);
  assert.equal(r.exhausted, true);
  assert.ok(m.alerts.some(a => a.type === 'RESERVATION_EXPIRED'));
  assert.ok(m.alerts.some(a => a.type === 'SEQUENCE_CHANGED'));
  assert.ok(m.alerts.every(a => a.delivery.includes('not real-time')));
});
test('chain tamper/reorder/truncate/replay/expiry detected', () => {
  let c = []; c = appendEntry(c, { type: 'a', payload: { n: 1 }, atMs: now });
  c = appendEntry(c, { type: 'b', payload: { n: 2 }, atMs: now + 1 });
  assert.equal(verifyChain(c, { nowMs: now }).ok, true);
  const tampered = structuredClone(c); tampered[0].payload.n = 99;
  assert.equal(verifyChain(tampered, { nowMs: now }).ok, false);
  assert.equal(verifyChain([c[1], c[0]], { nowMs: now }).ok, false);
  assert.equal(importAndVerifyChain(exportChain(c), { nowMs: now }).ok, true);
  assert.equal(verifyChain(c.slice(0, 1), { nowMs: now, expectedLength: 2 }).ok, false);
  assert.equal(verifyChain([c[0], c[0]], { nowMs: now }).ok, false);
});
test('P0-B recovery restart-resumable, in-flight -> UNKNOWN, no duplicate reissue', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aegis-')); const file = join(dir, 'rec.json');
  const m = new RecoveryMachine({ id: 'r1', payout: base, file, nowMs: now });
  m.transition('SUBMITTED', {}, now);
  const resumed = RecoveryMachine.resume(file); // simulated restart
  assert.equal(resumed.state, 'UNKNOWN');
  assert.equal(resumed.transition('REISSUE_PROPOSED', {}, now).ok, false);
  assert.equal(resumed.transition('CONFIRMED', {}, now).ok, false); // no ledger proof
  assert.equal(resumed.transition('CONFIRMED', { ledgerProven: true }, now).ok, true);
  assert.equal(resumed.transition('SETTLEMENT_VERIFIED', { hash: 'a'.repeat(64), operationIndex: 0 }, now).ok, true);
});
test('P0-B failed->repair->verified->reissue once only', () => {
  const m = new RecoveryMachine({ id: 'r2', payout: base, nowMs: now });
  m.transition('SUBMITTED', {}, now); m.transition('FAILED', {}, now);
  m.transition('DIAGNOSED', {}, now); m.transition('REPAIR_REQUIRED', {}, now);
  m.transition('REPAIR_PROPOSED', {}, now); m.transition('REPAIR_EXECUTED_BY_OPERATOR', {}, now);
  assert.equal(m.transition('REISSUE_ELIGIBLE', { freshEvidence: true }, now).ok, false);
  m.transition('REPAIR_VERIFIED', {}, now);
  assert.equal(m.transition('REISSUE_ELIGIBLE', {}, now).ok, false);
  m.transition('REISSUE_ELIGIBLE', { freshEvidence: true }, now);
  assert.equal(m.transition('REISSUE_PROPOSED', {}, now).ok, true);
});
const fakeHorizon = (tx, ops) => async url => ({ ok: true, status: 200,
  json: async () => url.includes('/operations') ? { _embedded: { records: ops }, _links: {} } : tx });
test('P0-A ledger settlement binds reservation; forged/mismatch/ambiguous rejected', async () => {
  const hash = 'a'.repeat(64);
  const reservation = { reservationId: 'res1', payout: { sender: snd, destination: dst, asset: 'XLM', amount: '10.0000000', memo: 'm1' } };
  const tx = { hash, successful: true, ledger: 123, source_account: snd, memo: 'm1' };
  const op = { type: 'payment', to: dst, from: snd, source_account: snd, asset_type: 'native', amount: '10.0000000' };
  const ok = await fetchHorizonSettlement(reservation, hash, { fetchFn: fakeHorizon(tx, [op]) });
  assert.equal(ok.settled, true); assert.equal(ok.binding.operationIndex, 0);
  const forged = await fetchHorizonSettlement(reservation, hash, { fetchFn: fakeHorizon({ ...tx, hash: 'b'.repeat(64) }, [op]) });
  assert.equal(forged.settled, false); assert.equal(forged.outcome, 'hash_mismatch');
  const wrongAmt = await fetchHorizonSettlement(reservation, hash, { fetchFn: fakeHorizon(tx, [{ ...op, amount: '9.0000000' }]) });
  assert.equal(wrongAmt.settled, false);
  const amb = await fetchHorizonSettlement(reservation, hash, { fetchFn: fakeHorizon(tx, [op, op]) });
  assert.equal(amb.settled, false); assert.equal(amb.outcome, 'ambiguous');
  const failed = await fetchHorizonSettlement(reservation, hash, { fetchFn: fakeHorizon({ ...tx, successful: false }, [op]) });
  assert.equal(failed.settled, false);
});
test('P0-C sqlite chain concurrent writers cannot fork (multi-connection)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aegis-')); const file = join(dir, 'chain.db');
  const stores = Array.from({ length: 8 }, () => new SqliteChainStore(file));
  for (let i = 0; i < 40; i++) stores[i % 8].append('audit', { i }, now + i);
  const v = stores[0].verify({ nowMs: now + 100 });
  assert.equal(v.ok, true, v.errors.join(';')); assert.equal(v.length, 40);
  const prevs = stores[0].all().map(e => e.prevHash);
  assert.equal(new Set(prevs).size, 40);
  stores.forEach(s => s.close());
});
test('P0-C postgres chain SQL enforces advisory lock + unique prev (fake client)', async () => {
  const rows = []; const seenSql = [];
  const client = { query: async (sql, params) => { seenSql.push(sql);
    if (sql.startsWith('SELECT hash')) return { rows: rows.length ? [rows[rows.length - 1]] : [] };
    if (sql.startsWith('INSERT')) { if (rows.some(r => r.prev_hash === params[1])) throw new Error('unique prev_hash');
      rows.push({ idx: params[0], prev_hash: params[1], hash: params[2], type: params[3], payload: params[4], at_ms: params[5], expires_at_ms: params[6] }); }
    if (sql.startsWith('SELECT *')) return { rows };
    return { rows: [] }; } };
  const pg = new PostgresChainStore(client); await pg.init();
  await pg.append('a', { n: 1 }, now); await pg.append('b', { n: 2 }, now + 1);
  assert.ok(seenSql.some(s => s.includes('pg_advisory_xact_lock')));
  assert.equal((await pg.verify({ nowMs: now + 2 })).ok, true);
});
test('simulator 12 deterministic scenarios', () => {
  const r1 = runSimulator({ sender: snd, destination: dst, issuer: iss, nowMs: now });
  const r2 = runSimulator({ sender: snd, destination: dst, issuer: iss, nowMs: now });
  assert.equal(r1.scenarios.length, 12); assert.equal(r1.simulation, true);
  assert.deepEqual(r1.scenarios.map(s => s.verdict), r2.scenarios.map(s => s.verdict));
  assert.equal(r1.chainVerification.ok, true);
  assert.equal(r1.scenarios[0].verdict, 'GO');
  assert.ok(r1.scenarios.every(s => s.decision && s.remediation && s.evidenceHash));
});

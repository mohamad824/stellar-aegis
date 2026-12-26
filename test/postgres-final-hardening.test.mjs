// Fase 4/5: real-PostgreSQL integration. Runs only with
// AEGIS_PG_URL set (CI service / local server); with
// AEGIS_PG_REQUIRE=1 a missing URL is a hard failure, never a skip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { PostgresGuardStore, AsyncDuplicateGuard } from '../src/stores/postgres-store.mjs';
import { PostgresRecoveryRepository } from '../src/stores/postgres-recovery.mjs';
import { PostgresSecurityRegistries, PostgresFencingAuthority } from '../src/stores/postgres-registries.mjs';
import { sealReceipt } from '../src/evidence-receipt.mjs';
import { generateOperatorKeyPair } from '../src/operator-auth.mjs';
import { createOperatorKeyRegistry } from '../src/operator-key-registry.mjs';

const url = process.env.AEGIS_PG_URL;
if (!url && process.env.AEGIS_PG_REQUIRE)
  throw new Error('AEGIS_PG_URL unset while PostgreSQL tests are required; must not skip');
const maybe = url ? test : test.skip;
const tag = `fh-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
const SRC = 'G' + 'A'.repeat(55), DST = 'G' + 'B'.repeat(55);
let pool, guard, store, repo;
const payout = (key, over = {}) => ({ sender: SRC, destination: DST, asset: 'XLM',
  amount: '10.0000000', memo: 'm1', idempotencyKey: key, ...over });
const evidence = (hash, over = {}) => ({ network: 'testnet', hash, expectedHash: hash,
  ledger: 424242, successful: true, sourceAccount: SRC, memo: 'm1', memoType: 'text',
  createdAt: new Date(Date.now() - 60_000).toISOString(), fetchedAtMs: Date.now(),
  operationsComplete: true,
  operations: [{ type: 'payment', source: SRC, to: DST, asset_type: 'native',
    amount: '10.0000000' }], ...over });
const hashOf = s => { let h = ''; for (let i = 0; i < 64; i++)
  h += '0123456789abcdef'[(s.charCodeAt(i % s.length) + i) % 16]; return h; };

maybe('setup: schema init', async () => {
  pool = new pg.Pool({ connectionString: url, max: 220 });
  store = new PostgresGuardStore(pool);
  guard = new AsyncDuplicateGuard(store);
  repo = new PostgresRecoveryRepository(pool);
  await store.init(); await repo.init();
  console.log('JS PG SETUP EXECUTED');
});

for (const clients of [8, 32, 100, 200]) {
  maybe(`reserve race ${clients} clients: exactly one winner`, async () => {
    const key = `${tag}-race-${clients}`;
    const results = await Promise.all(Array.from({ length: clients }, (_, i) =>
      guard.reserve(payout(key), `w${i}`, { binding: { network: 'testnet' } })));
    assert.equal(results.filter(r => r.reserved).length, 1);
    assert.equal(results.filter(r => !r.reserved && r.blocked).length, clients - 1);
    const { rows } = await pool.query(
      'SELECT count(*)::int AS n FROM settleback_reservations WHERE sender=$1 AND idempotency_key=$2',
      [SRC, key]);
    assert.equal(rows[0].n, 1);
    console.log(`JS PG RACE EXECUTED: ${clients} clients`);
  });
}

maybe('no-key similar race: advisory lock serializes check+insert', async () => {
  const p = payout(null, { destination: 'G' + 'D'.repeat(55), memo: tag });
  delete p.idempotencyKey;
  const results = await Promise.all(Array.from({ length: 32 }, (_, i) =>
    guard.reserve(p, `w${i}`, {})));
  assert.equal(results.filter(r => r.reserved).length, 1);
  assert.equal(results.filter(r => r.requiresConfirmation).length, 31);
  console.log('JS PG SIMILAR RACE EXECUTED');
});

maybe('multi-process reserve race: exactly one winner', async () => {
  const key = `${tag}-mp`;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath,
      ['scripts/pg-reserve-child.mjs', SRC, key],
      { env: { ...process.env, AEGIS_PG_URL: url } });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('close', code => code === 0
      ? resolve(JSON.parse(out.trim().split('\n').at(-1)))
      : reject(new Error(`child exit ${code}: ${out} ${err}`)));
  });
  const results = await Promise.all(Array.from({ length: 8 }, run));
  assert.equal(results.filter(r => r.reserved).length, 1);
  console.log('JS PG MULTI-PROCESS RACE EXECUTED');
});

maybe('concurrent verified settlement: one winner, replay idempotent, reuse refused', async () => {
  const a = await guard.reserve(payout(`${tag}-settle-a`), 'op',
    { binding: { network: 'testnet' } });
  const b = await guard.reserve(payout(`${tag}-settle-b`), 'op',
    { binding: { network: 'testnet' } });
  const hash = hashOf(tag + 'settle');
  const results = await Promise.all(Array.from({ length: 32 }, () =>
    guard.markSettledVerified(a.reservationId, evidence(hash))));
  assert.equal(results.filter(r => r.settled).length, 1);
  assert.equal(results.filter(r => r.outcome === 'already').length, 31);
  // Same evidence cannot settle the second (identical) reservation.
  const reused = await guard.markSettledVerified(b.reservationId, evidence(hash));
  assert.equal(reused.settled, false); assert.equal(reused.outcome, 'evidence_reused');
  // Concurrent same-evidence race across two reservations: one wins.
  const c = await guard.reserve(payout(`${tag}-settle-c`), 'op', { binding: { network: 'testnet' } });
  const d = await guard.reserve(payout(`${tag}-settle-d`), 'op', { binding: { network: 'testnet' } });
  const hash2 = hashOf(tag + 'race2');
  const [rc, rd] = await Promise.all([
    guard.markSettledVerified(c.reservationId, evidence(hash2)),
    guard.markSettledVerified(d.reservationId, evidence(hash2))]);
  assert.equal([rc, rd].filter(r => r.settled).length, 1);
  assert.equal([rc, rd].filter(r => r.outcome === 'evidence_reused').length, 1);
  console.log('JS PG VERIFIED SETTLEMENT EXECUTED');
});

maybe('settle-vs-release and double-release races: one winner, no fork', async () => {
  const r = await guard.reserve(payout(`${tag}-sr`), 'op', { binding: { network: 'testnet' } });
  const hash = hashOf(tag + 'sr');
  const outcomes = await Promise.all([
    guard.markSettledVerified(r.reservationId, evidence(hash)),
    ...Array.from({ length: 15 }, () => guard.release(r.reservationId)),
  ]);
  const settled = outcomes[0].settled === true;
  const released = outcomes.slice(1).filter(x => x.released).length;
  assert.ok(settled !== (released === 1), `settled=${settled} released=${released}`);
  assert.ok(released <= 1);
  const rec = await guard.getReservation(r.reservationId);
  if (settled) assert.equal(rec.status, 'settled'); else assert.equal(rec, null);
  console.log('JS PG SETTLE-RELEASE RACE EXECUTED');
});

maybe('chain append: 64 concurrent writers cannot fork', async () => {
  const before = (await store.chainEntries()).length;
  await Promise.all(Array.from({ length: 64 }, (_, i) =>
    store.appendChain('audit', { tag, i }, Date.now() + i)));
  const v = await store.verifyChain({ nowMs: Date.now() + 100_000 });
  assert.equal(v.ok, true, v.errors.join(';'));
  assert.equal(v.length, before + 64);
  console.log('JS PG CHAIN NO-FORK EXECUTED');
});

maybe('recovery lifecycle: FAILED -> repair -> reissue once, receipts + audit', async () => {
  const caseId = `${tag}-life`;
  const created = await repo.createCase({ caseId, payout: payout(`${tag}-life`) });
  assert.equal(created.created, true); assert.ok(created.receipt.digest);
  const again = await repo.createCase({ caseId, payout: payout(`${tag}-life`) });
  assert.equal(again.created, false); // lost-response create retry
  const step = async (to, evidenceIn = {}, opts = {}) => {
    const r = await repo.transition(caseId, to, { evidence: evidenceIn, ...opts });
    assert.equal(r.ok, true, `${to}: ${r.reason}`);
    assert.ok(r.receipt.digest && r.receipt.hash, `${to} receipt`);
    return r;
  };
  await step('SUBMITTED');
  await step('PENDING');
  // Uncertain lookup: UNKNOWN, and UNKNOWN can never reissue.
  await step('UNKNOWN');
  for (const to of ['REISSUE_ELIGIBLE', 'REISSUE_PROPOSED', 'NOT_SUBMITTED']) {
    const r = await repo.transition(caseId, to, { evidence: { freshEvidence: true } });
    assert.equal(r.ok, false, to);
  }
  // Ledger proves failure (sequence consumed on-chain).
  await step('FAILED', { failureKind: 'failed_on_chain', hash: hashOf(tag) });
  await step('DIAGNOSED');
  await step('REPAIR_REQUIRED');
  await step('REPAIR_PROPOSED');
  await step('REPAIR_EXECUTED_BY_OPERATOR');
  // Executed != verified; reissue needs fresh evidence after verify.
  assert.equal((await repo.transition(caseId, 'REISSUE_ELIGIBLE',
    { evidence: { freshEvidence: true } })).ok, false);
  await step('REPAIR_VERIFIED');
  assert.equal((await repo.transition(caseId, 'REISSUE_ELIGIBLE')).ok, false);
  await step('REISSUE_ELIGIBLE', { freshEvidence: true });
  await step('REISSUE_PROPOSED', {}, { actionKey: 'propose-1' });
  const audit = await repo.verifyAudit(caseId);
  assert.equal(audit.ok, true, audit.errors.join(';'));
  console.log('JS PG RECOVERY LIFECYCLE EXECUTED');
});

maybe('recovery: success-lost UNKNOWN -> CONFIRMED only with ledger proof', async () => {
  const caseId = `${tag}-lost`;
  await repo.createCase({ caseId, payout: payout(`${tag}-lost`) });
  await repo.transition(caseId, 'SUBMITTED');
  await repo.transition(caseId, 'UNKNOWN'); // response lost, Horizon timeout
  assert.equal((await repo.transition(caseId, 'CONFIRMED')).ok, false);
  assert.equal((await repo.transition(caseId, 'FAILED')).ok, false);
  const ok = await repo.transition(caseId, 'CONFIRMED',
    { evidence: { ledgerProven: true, hash: hashOf(tag + 'lost'), operationIndex: 0 } });
  assert.equal(ok.ok, true, ok.reason);
  const sv = await repo.transition(caseId, 'SETTLEMENT_VERIFIED',
    { evidence: { ledgerProven: true, hash: hashOf(tag + 'lost'), operationIndex: 0 } });
  assert.equal(sv.ok, true, sv.reason);
  console.log('JS PG RECOVERY SUCCESS-LOST EXECUTED');
});

maybe('recovery: expired timebounds FAILED, two-worker race, lost-response replay', async () => {
  const caseId = `${tag}-race`;
  await repo.createCase({ caseId, payout: payout(`${tag}-race`) });
  await repo.transition(caseId, 'SUBMITTED');
  await repo.transition(caseId, 'PENDING');
  // Two workers act on the same read (version 2): exactly one wins.
  const [w1, w2] = await Promise.all([
    repo.transition(caseId, 'FAILED',
      { evidence: { failureKind: 'expired_never_landed' }, expectedVersion: 2, actionKey: 'w1' }),
    repo.transition(caseId, 'UNKNOWN', { expectedVersion: 2, actionKey: 'w2' }),
  ]);
  assert.equal([w1, w2].filter(r => r.ok).length, 1);
  const winner = w1.ok ? { r: w1, key: 'w1', to: 'FAILED' } : { r: w2, key: 'w2', to: 'UNKNOWN' };
  // Lost response: retry with same actionKey returns original receipt.
  const replay = await repo.transition(caseId, winner.to,
    { evidence: { failureKind: 'expired_never_landed' }, actionKey: winner.key });
  assert.equal(replay.ok, true); assert.equal(replay.replayed, true);
  assert.equal(replay.receipt.digest, winner.r.receipt.digest);
  const c = await repo.getCase(caseId);
  assert.equal(c.version, 3); // applied exactly once
  console.log('JS PG RECOVERY TWO-WORKER EXECUTED');
});

maybe('recovery: restart resume fail-closed, proposal stays consumed', async () => {
  const a = `${tag}-restart-a`;
  await repo.createCase({ caseId: a, payout: payout(a) });
  await repo.transition(a, 'SUBMITTED');
  const resumed = await repo.resume(a); // crash while in-flight
  assert.equal(resumed.state, 'UNKNOWN'); assert.equal(resumed.resumed, true);
  assert.match(resumed.nextAction, /do NOT reissue/);
  // REISSUE_PROPOSED at crash: UNKNOWN, and max-1 proposal consumed.
  const b = `${tag}-restart-b`;
  await repo.createCase({ caseId: b, payout: payout(b) });
  for (const [to, ev] of [['SUBMITTED', {}], ['FAILED', { failureKind: 'failed_on_chain' }],
    ['DIAGNOSED', {}], ['REISSUE_ELIGIBLE', { freshEvidence: true }], ['REISSUE_PROPOSED', {}]])
    assert.equal((await repo.transition(b, to, { evidence: ev })).ok, true, to);
  const rb = await repo.resume(b);
  assert.equal(rb.state, 'UNKNOWN');
  // Even after proven failure + fresh evidence, no second proposal.
  await repo.transition(b, 'FAILED', { evidence: { failureKind: 'expired_never_landed' } });
  await repo.transition(b, 'DIAGNOSED');
  await repo.transition(b, 'REISSUE_ELIGIBLE', { evidence: { freshEvidence: true } });
  const second = await repo.transition(b, 'REISSUE_PROPOSED');
  assert.equal(second.ok, false); assert.match(second.reason, /already proposed once/);
  const audit = await repo.verifyAudit(b);
  assert.equal(audit.ok, true, audit.errors.join(';'));
  console.log('JS PG RECOVERY RESTART EXECUTED');
});

maybe('recovery: audit tamper detected; crash mid-transaction rolls back', async () => {
  const caseId = `${tag}-tamper`;
  await repo.createCase({ caseId, payout: payout(caseId) });
  await repo.transition(caseId, 'SUBMITTED');
  await pool.query(
    `UPDATE aegis_recovery_audit SET payload = payload || '{"forged":true}'
     WHERE case_id=$1 AND seq=1`, [caseId]);
  const v = await repo.verifyAudit(caseId);
  assert.equal(v.ok, false);
  // Crash: child holds an uncommitted transition, killed mid-hold.
  const crashId = `${tag}-crash`;
  await repo.createCase({ caseId: crashId, payout: payout(crashId) });
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import pg from 'pg';
    const c = new pg.Client(process.env.AEGIS_PG_URL);
    await c.connect();
    await c.query('BEGIN');
    await c.query("UPDATE aegis_recovery_cases SET state='SUBMITTED', version=1 WHERE case_id=$1", ['${crashId}']);
    console.log('READY');
    setInterval(() => {}, 1 << 30);
  `], { env: { ...process.env, AEGIS_PG_URL: url } });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', d => { if (String(d).includes('READY')) resolve(); });
    child.on('error', reject);
    setTimeout(() => reject(new Error('crash child not ready')), 15000);
  });
  child.kill('SIGKILL');
  await new Promise(r => child.on('close', r));
  const after = await repo.getCase(crashId);
  assert.equal(after.state, 'NOT_SUBMITTED'); // rolled back, no residue
  assert.equal(after.version, 0);
  console.log('JS PG RECOVERY CRASH EXECUTED');
});

maybe('backup/restore/recovery: logical export, loss, restore, full verification', async () => {
  // Seed acknowledged state: 3 reservations + 3 chain entries.
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const r = await guard.reserve(payout(`${tag}-backup-${i}`), 'backup-w', { binding: { network: 'testnet' } });
    assert.equal(r.reserved, true);
    ids.push(r.reservationId);
    await store.appendChain('backup-probe', { tag, i }, Date.now() + 200_000 + i);
  }
  // Logical backup: export every row that recovery must reproduce.
  const res = (await pool.query(
    'SELECT * FROM settleback_reservations WHERE reservation_id = ANY($1) ORDER BY reservation_id', [ids])).rows;
  const chain = (await pool.query(
    "SELECT * FROM settleback_chain WHERE type='backup-probe' AND payload->>'tag'=$1 ORDER BY idx", [tag])).rows;
  assert.equal(res.length, 3);
  assert.equal(chain.length, 3);
  const backup = JSON.parse(JSON.stringify({ reservations: res, chain }));
  const headBefore = (await store.verifyChain({ nowMs: Date.now() + 300_000 }));
  assert.equal(headBefore.ok, true, headBefore.errors.join(';'));
  // Simulated loss of exactly the backed-up state.
  await pool.query('DELETE FROM settleback_reservations WHERE reservation_id = ANY($1)', [ids]);
  await pool.query("DELETE FROM settleback_chain WHERE type='backup-probe' AND payload->>'tag'=$1", [tag]);
  assert.equal((await pool.query(
    'SELECT count(*)::int AS n FROM settleback_reservations WHERE reservation_id = ANY($1)', [ids])).rows[0].n, 0);
  // Restore from the backup artifact only.
  for (const r of backup.reservations)
    await pool.query(`INSERT INTO settleback_reservations
      (reservation_id, store_key, sender, idempotency_key, fingerprint, status, record,
       settlement_network, settlement_hash, settlement_operation_index, settlement_digest, settled_at_ms)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [r.reservation_id, r.store_key, r.sender, r.idempotency_key, r.fingerprint, r.status,
       JSON.stringify(r.record), r.settlement_network, r.settlement_hash,
       r.settlement_operation_index, r.settlement_digest, r.settled_at_ms]);
  for (const c of backup.chain)
    await pool.query(`INSERT INTO settleback_chain (idx, prev_hash, hash, type, payload, at_ms)
      VALUES ($1,$2,$3,$4,$5,$6)`,
      [c.idx, c.prev_hash, c.hash, c.type, JSON.stringify(c.payload), c.at_ms]);
  // Verify: counts, every record field-by-field, and the full hash-chain.
  const restored = (await pool.query(
    'SELECT * FROM settleback_reservations WHERE reservation_id = ANY($1) ORDER BY reservation_id', [ids])).rows;
  assert.equal(restored.length, backup.reservations.length);
  for (let i = 0; i < restored.length; i++) {
    assert.equal(restored[i].fingerprint, backup.reservations[i].fingerprint);
    assert.equal(restored[i].status, backup.reservations[i].status);
    assert.deepEqual(restored[i].record, backup.reservations[i].record);
  }
  const v = await store.verifyChain({ nowMs: Date.now() + 300_000 });
  assert.equal(v.ok, true, v.errors.join(';'));
  assert.equal(v.length, headBefore.length);
  assert.equal(v.head, headBefore.head);
  // Recovery behaviour after restore: duplicate of a restored payout is blocked.
  const dup = await guard.reserve(payout(`${tag}-backup-0`), 'backup-w2', { binding: { network: 'testnet' } });
  assert.equal(dup.reserved, false);
  console.log('JS PG BACKUP-RESTORE-RECOVERY EXECUTED');
  // PostgreSQL-path benchmark (CI only, separate from the in-process
  // judge-ready benchmark): 100 sequential reservations against real
  // PostgreSQL, per-request latency percentiles from actual timings.
  // CI numbers, not a production SLO.
  const lat = [];
  for (let i = 0; i < 100; i++) {
    const t0 = performance.now();
    const r = await guard.reserve(payout(`${tag}-bench-${i}`), 'bench-w', { binding: { network: 'testnet' } });
    lat.push(performance.now() - t0);
    assert.equal(r.reserved, true);
  }
  lat.sort((a, b) => a - b);
  const pct = (q) => lat[Math.min(lat.length - 1, Math.floor(q * lat.length))];
  const [p50, p95, p99] = [pct(0.5), pct(0.95), pct(0.99)];
  assert.ok([p50, p95, p99].every(Number.isFinite) && p50 <= p95 && p95 <= p99);
  console.log(`JS PG BENCHMARK reserve n=100 p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms p99=${p99.toFixed(2)}ms (PostgreSQL CI, not production SLO)`);
});

maybe('security registries: multi-process exactly-one-winner + receipt + key CAS', async () => {
  const reg = await new PostgresSecurityRegistries(pool).init();
  assert.equal(reg.persistent, true); assert.equal(reg.shared, true);
  const nonce = hashOf(tag + 'auth-nonce'), fp = hashOf(tag + 'auth-fp');
  const now = Date.now();
  const registered = await reg.signingAuthorizations.register({
    nonce, digest: hashOf(tag + 'auth-digest'), authorizerId: 'ops',
    networkPassphrase: 'Test SDF Network ; September 2015',
    issuedAtMs: now - 1000, expiresAtMs: now + 3600_000,
    steps: [{ txFingerprint: fp, xdrHash: hashOf(tag + 'xdr'),
      txHash: hashOf(tag + 'tx') }] }, { nowMs: now });
  assert.equal(registered.ok, true, JSON.stringify(registered));
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath,
      ['scripts/pg-registry-child.mjs', tag, nonce, fp],
      { env: { ...process.env, AEGIS_PG_URL: url } });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('close', code => code === 0
      ? resolve(JSON.parse(out.trim().split('\n').at(-1)))
      : reject(new Error(`child exit ${code}: ${out} ${err}`)));
  });
  const results = await Promise.all(Array.from({ length: 8 }, run));
  for (const k of ['approval', 'burn', 'intent', 'authorization'])
    assert.equal(results.filter(r => r[k]).length, 1, `${k}: exactly one winner`);
  // Receipt replay/conflict identities in shared storage.
  const receipt = sealReceipt({ paymentId: `${tag}-pay-1`, sender: SRC,
    destination: DST, asset: 'XLM', amount: '1.0000000', memo: 'm',
    idempotencyKey: `${tag}-idem`, preflightVerdict: 'GO',
    finalGateResult: 'READY FOR HUMAN SIGNING', status: 'VERIFIED',
    transactionHash: hashOf(tag + 'receipt-tx'), operationIndex: 0,
    ledger: 424243, ledgerVerificationResult: 'proven',
    recoveryActions: [], reconciliationResult: 'SETTLED',
    issuedAtMs: now, evidenceFetchedAtMs: now, evidenceFreshnessMs: 60000 });
  assert.equal((await reg.registerReceipt(receipt)).ok, true);
  assert.match((await reg.registerReceipt(receipt)).detail, /replay/);
  const conflict = sealReceipt({ ...receipt, paymentId: `${tag}-pay-2`,
    integrityDigest: undefined });
  assert.equal((await reg.registerReceipt(conflict)).ok, false);
  // Critical race (26 Dec 2026): 8 processes register DIFFERENT
  // receipts (different digests) for the SAME paymentId at once.
  // Exactly one may succeed; the rest must be rejected, and the
  // losers must burn nothing (no digest/operation/idempotency rows).
  const runReceipt = variant => new Promise((resolve, reject) => {
    const child = spawn(process.execPath,
      ['scripts/pg-receipt-child.mjs', tag, String(variant)],
      { env: { ...process.env, AEGIS_PG_URL: url } });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('close', code => code === 0
      ? resolve(JSON.parse(out.trim().split('\n').at(-1)))
      : reject(new Error(`receipt child exit ${code}: ${out} ${err}`)));
  });
  const race = await Promise.all(Array.from({ length: 8 }, (_, i) => runReceipt(i)));
  assert.equal(race.filter(r => r.ok).length, 1,
    `exactly one receipt wins the paymentId: ${JSON.stringify(race)}`);
  assert.equal(race.filter(r => !r.ok).length, 7);
  const winner = race.find(r => r.ok);
  const { rows: bound } = await pool.query(
    `SELECT record->>'owner' AS owner FROM praesidium_security_registry
      WHERE namespace='receipt-payment' AND registry_key=$1`,
    [`${tag}-race-pay`]);
  assert.equal(bound.length, 1);
  assert.equal(bound[0].owner, winner.digest);
  const { rows: digests } = await pool.query(
    `SELECT registry_key FROM praesidium_security_registry
      WHERE namespace='receipt-digest' AND registry_key = ANY($1)`,
    [race.map(r => r.digest)]);
  assert.deepEqual(digests.map(r => r.registry_key), [winner.digest],
    'losing receipts claimed nothing (rollback)');
  console.log('JS PG RECEIPT RACE EXECUTED');
  // Operator key-registry CAS: stale writer refused, fresh writer wins.
  const admin = generateOperatorKeyPair();
  const doc = createOperatorKeyRegistry({ registryId: `${tag}-keys`,
    adminId: 'admin', adminPrivateKey: admin.privateKeyPem,
    createdAtMs: now });
  await reg.createOperatorKeyRegistry(doc);
  const read = await reg.operatorKeyRegistryDocument(`${tag}-keys`);
  assert.equal(read.version, 1);
  assert.equal((await reg.updateOperatorKeyRegistry(
    `${tag}-keys`, 1, read.document)).ok, true);
  const stale = await reg.updateOperatorKeyRegistry(
    `${tag}-keys`, 1, read.document);
  assert.equal(stale.ok, false); assert.equal(stale.reason, 'VERSION_CONFLICT');
  console.log('JS PG SECURITY REGISTRIES EXECUTED');
});

maybe('identity conflicts: payment/ledger/idempotency/digest each rejected separately', async () => {
  const reg = await new PostgresSecurityRegistries(pool).init();
  const now = Date.now();
  const base = sealReceipt({ paymentId: `${tag}-ic-pay`, sender: SRC,
    destination: DST, asset: 'XLM', amount: '2.0000000', memo: 'ic',
    idempotencyKey: `${tag}-ic-idem`, preflightVerdict: 'GO',
    finalGateResult: 'READY FOR HUMAN SIGNING', status: 'VERIFIED',
    transactionHash: hashOf(tag + 'ic-tx'), operationIndex: 0,
    ledger: 424244, ledgerVerificationResult: 'proven',
    recoveryActions: [], reconciliationResult: 'SETTLED',
    issuedAtMs: now, evidenceFetchedAtMs: now, evidenceFreshnessMs: 60000 });
  assert.equal((await reg.registerReceipt(base)).ok, true);
  const variant = over => sealReceipt({ ...base, integrityDigest: undefined, ...over });
  // Only paymentId collides (new digest/tx/idempotency).
  const byPayment = await reg.registerReceipt(variant({
    idempotencyKey: `${tag}-ic-idem-2`,
    transactionHash: hashOf(tag + 'ic-tx-2') }));
  assert.equal(byPayment.ok, false); assert.match(byPayment.detail, /payment id/);
  // Only ledger operation collides (new payment/digest/idempotency).
  const byOperation = await reg.registerReceipt(variant({
    paymentId: `${tag}-ic-pay-2`, idempotencyKey: `${tag}-ic-idem-3` }));
  assert.equal(byOperation.ok, false);
  assert.match(byOperation.detail, /ledger operation/);
  // Only sender+idempotency collides (new payment/digest/tx).
  const byIdempotency = await reg.registerReceipt(variant({
    paymentId: `${tag}-ic-pay-3`,
    transactionHash: hashOf(tag + 'ic-tx-3') }));
  assert.equal(byIdempotency.ok, false);
  assert.match(byIdempotency.detail, /idempotency conflict/);
  // Exact digest replay (identical receipt) rejected as replay.
  const byDigest = await reg.registerReceipt(base);
  assert.equal(byDigest.ok, false); assert.match(byDigest.detail, /replay/);
  // Rejected variants burned nothing: their fresh identities remain
  // claimable by a legitimate receipt.
  const fresh = await reg.registerReceipt(variant({
    paymentId: `${tag}-ic-pay-2`, idempotencyKey: `${tag}-ic-idem-3`,
    transactionHash: hashOf(tag + 'ic-tx-9') }));
  assert.equal(fresh.ok, true, JSON.stringify(fresh));
  console.log('JS PG IDENTITY CONFLICTS EXECUTED');
});

maybe('failure: connection terminated, reconnect, restart, tx recovery', async () => {
  // Committed state on a dedicated pool.
  const key = `${tag}-fail-reconnect`;
  const poolA = new pg.Pool({ connectionString: url, max: 4 });
  poolA.on('error', () => {}); // terminated idle clients surface here
  const guardA = new AsyncDuplicateGuard(new PostgresGuardStore(poolA));
  const r = await guardA.reserve(payout(key), 'fail-w',
    { binding: { network: 'testnet' } });
  assert.equal(r.reserved, true);
  // Sever every backend of poolA from the server side (connection
  // interruption): the next query must fail or transparently
  // reconnect — never silently succeed on a dead connection, and
  // committed state must survive either way.
  const clientA = await poolA.connect();
  const pid = (await clientA.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  await pool.query('SELECT pg_terminate_backend($1)', [pid]);
  await assert.rejects(clientA.query('SELECT 1'));
  clientA.release(true);
  // Pool reconnects: duplicate of the committed payout still blocked.
  const dup = await guardA.reserve(payout(key), 'fail-w2',
    { binding: { network: 'testnet' } });
  assert.equal(dup.reserved, false);
  // Uncommitted transaction on a severed connection rolls back.
  const clientB = await poolA.connect();
  await clientB.query('BEGIN');
  await clientB.query(
    `INSERT INTO praesidium_security_registry
       (namespace, registry_key, record, created_at_ms)
     VALUES ('failure-probe', $1, '{"owner":"x"}', $2)`,
    [`${tag}-uncommitted`, Date.now()]);
  const pidB = (await clientB.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  await pool.query('SELECT pg_terminate_backend($1)', [pidB]);
  await assert.rejects(clientB.query('COMMIT'));
  clientB.release(true);
  const { rows: probe } = await pool.query(
    `SELECT count(*)::int AS n FROM praesidium_security_registry
      WHERE namespace='failure-probe' AND registry_key=$1`,
    [`${tag}-uncommitted`]);
  assert.equal(probe[0].n, 0, 'uncommitted insert rolled back');
  await poolA.end();
  // Restart: a brand-new pool (process restart equivalent) sees the
  // committed reservation and the chain still verifies.
  const poolB = new pg.Pool({ connectionString: url, max: 4 });
  const storeB = new PostgresGuardStore(poolB);
  const guardB = new AsyncDuplicateGuard(storeB);
  const dupAfterRestart = await guardB.reserve(payout(key), 'fail-w3',
    { binding: { network: 'testnet' } });
  assert.equal(dupAfterRestart.reserved, false);
  const rec = await guardB.getReservation(r.reservationId);
  assert.ok(rec && rec.status, 'reservation survives restart');
  const v = await storeB.verifyChain({ nowMs: Date.now() + 300_000 });
  assert.equal(v.ok, true, v.errors.join(';'));
  await poolB.end();
  console.log('JS PG FAILURE-RECONNECT EXECUTED');
});

maybe('pg fencing authority: durable shared epoch, two instances arbitrate, restart survives', async () => {
  const id = `${tag}-fencing`;
  const a = await new PostgresFencingAuthority(pool, { authorityId: id }).init();
  const b = await new PostgresFencingAuthority(pool, { authorityId: id }).init();
  assert.equal(await a.issue('n1'), 1);
  // Concurrent fences from two instances: strictly increasing, distinct.
  const tokens = await Promise.all([a.fence('n1'), b.fence('n1'), a.advanceEpoch(), b.advanceEpoch()]);
  assert.equal(new Set(tokens).size, 4, `distinct tokens ${tokens}`);
  assert.equal(Math.max(...tokens), 5);
  assert.equal(await b.currentToken(), 5, 'second instance sees durable epoch');
  assert.equal((await b.validateWrite({ nodeId: 'n1', token: 1 })).ok, false, 'stale primary dead');
  assert.equal((await a.adoptHolder('n2', 4)).ok, false, 'stale epoch adoption refused');
  assert.equal((await a.adoptHolder('n2', 5)).ok, true);
  assert.equal((await b.adoptHolder('n3', 5)).ok, false, 'exactly one holder per epoch');
  assert.equal((await b.validateWrite({ nodeId: 'n2', token: 5 })).ok, true);
  // Fresh instance (controller restart) reads the same durable state.
  const c = await new PostgresFencingAuthority(pool, { authorityId: id }).init();
  assert.equal(await c.currentToken(), 5);
  assert.equal((await c.validateWrite({ nodeId: 'n2', token: 5 })).ok, true);
  assert.equal((await c.validateWrite({ nodeId: 'n1', token: 5 })).ok, false);
  console.log('JS PG FENCING AUTHORITY EXECUTED');
});

// --- Hardening 9/10 multi-process receipt matrix (A/C/D/E/F/H) ---
const runReceiptChild = (variant, mode, barrierFile = null) =>
  new Promise((resolve, reject) => {
    const args = ['scripts/pg-receipt-child.mjs', tag, String(variant), mode];
    if (barrierFile) args.push(barrierFile);
    const child = spawn(process.execPath, args,
      { env: { ...process.env, AEGIS_PG_URL: url } });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('close', code => code === 0
      ? resolve(JSON.parse(out.trim().split('\n').at(-1)))
      : reject(new Error(`receipt child ${mode}/${variant} exit ${code}: ${out} ${err}`)));
  });
const registryRows = async (namespace, keys) => {
  const { rows } = await pool.query(
    `SELECT registry_key, record->>'owner' AS owner
       FROM praesidium_security_registry
      WHERE namespace=$1 AND registry_key = ANY($2)`, [namespace, keys]);
  return rows;
};

maybe('A/H receipt replay storm: identical receipt, 16 processes, one winner', async () => {
  const race = await Promise.all(
    Array.from({ length: 16 }, (_, i) => runReceiptChild(i, 'same')));
  assert.equal(race.filter(r => r.ok).length, 1,
    `exactly one identical receipt registers: ${JSON.stringify(race)}`);
  assert.equal(race.filter(r => !r.ok
    && /replay|already|conflict/i.test(r.detail ?? '')).length, 15);
  assert.equal(new Set(race.map(r => r.digest)).size, 1,
    'identical receipt in every process');
  console.log('JS PG RECEIPT SAME-RECEIPT STORM EXECUTED');
});

maybe('C receipt race: 32 processes, barrier-synchronized start, one winner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'praesidium-barrier-'));
  const barrier = join(dir, 'go');
  const pending = Array.from({ length: 32 }, (_, i) =>
    runReceiptChild(i, 'barrier', barrier));
  // Let every child reach the barrier, then release them together.
  await new Promise(r => setTimeout(r, 3000));
  writeFileSync(barrier, 'go');
  const race = await Promise.all(pending);
  assert.equal(race.filter(r => r.ok).length, 1,
    `exactly one of 32 barrier racers wins: ${JSON.stringify(race.filter(r => r.ok))}`);
  assert.equal(race.filter(r => !r.ok).length, 31);
  console.log('JS PG RECEIPT BARRIER 32 EXECUTED');
});

maybe('E receipt race losers leave no rows in any identity namespace', async () => {
  const race = await Promise.all(
    Array.from({ length: 8 }, (_, i) => runReceiptChild(i, 'payment-e')));
  const winners = race.filter(r => r.ok);
  assert.equal(winners.length, 1);
  const loserDigests = race.filter(r => !r.ok).map(r => r.digest);
  assert.deepEqual(await registryRows('receipt-digest', loserDigests), [],
    'loser digest rows absent');
  const loserOps = race.filter(r => !r.ok)
    .map(r => `${r.transactionHash}:0`);
  assert.deepEqual(await registryRows('receipt-operation', loserOps), [],
    'loser operation rows absent');
  const loserIdem = race.filter(r => !r.ok)
    .map(r => `${SRC}\n${r.idempotencyKey}`);
  assert.deepEqual(await registryRows('receipt-idempotency', loserIdem), [],
    'loser idempotency rows absent');
  console.log('JS PG RECEIPT LOSER ROWS ABSENT EXECUTED');
});

maybe('H same-operation and same-idempotency races: one winner each', async () => {
  const opRace = await Promise.all(
    Array.from({ length: 8 }, (_, i) => runReceiptChild(i, 'operation')));
  assert.equal(opRace.filter(r => r.ok).length, 1,
    'one ledger operation proves exactly one payment');
  const idemRace = await Promise.all(
    Array.from({ length: 8 }, (_, i) => runReceiptChild(i, 'idempotency')));
  assert.equal(idemRace.filter(r => r.ok).length, 1,
    'one sender+idempotency key proves exactly one payment');
  console.log('JS PG RECEIPT OPERATION-IDEMPOTENCY RACE EXECUTED');
});

maybe('D disconnect mid-registerReceipt: rollback, no partial rows, retry wins', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'praesidium-crash-'));
  const ready = join(dir, 'ready');
  const child = spawn(process.execPath,
    ['scripts/pg-receipt-child.mjs', tag, '0', 'crash-mid', ready],
    { env: { ...process.env, AEGIS_PG_URL: url } });
  const deadline = Date.now() + 15000;
  while (!existsSync(ready)) {
    if (Date.now() > deadline) throw new Error('crash child never ready');
    await new Promise(r => setTimeout(r, 50));
  }
  child.kill('SIGKILL');
  await new Promise(r => child.on('close', r));
  // Give PostgreSQL a moment to roll back the dead connection.
  await new Promise(r => setTimeout(r, 1000));
  const reg = await new PostgresSecurityRegistries(pool).init();
  const receipt = sealReceipt({ paymentId: `${tag}-crash-pay`,
    sender: SRC, destination: DST, asset: 'XLM', amount: '1.0000000',
    memo: 'crash', idempotencyKey: `${tag}-crash-idem`,
    preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
    status: 'VERIFIED', transactionHash: hashOf(`${tag}-crash-tx`),
    operationIndex: 0, ledger: 424244, ledgerVerificationResult: 'proven',
    recoveryActions: [], reconciliationResult: 'SETTLED',
    issuedAtMs: 1700000000000, evidenceFetchedAtMs: 1700000000000,
    evidenceFreshnessMs: 60000 });
  const status = await reg.receiptRegistrationStatus(receipt);
  assert.equal(status.state, 'not-registered',
    `killed mid-transaction left no partial claims: ${JSON.stringify(status)}`);
  assert.equal((await reg.registerReceipt(receipt)).ok, true,
    'retry after crash registers cleanly');
  assert.equal((await reg.receiptRegistrationStatus(receipt)).state,
    'registered');
  console.log('JS PG RECEIPT CRASH-MID-REGISTER EXECUTED');
});

maybe('F lock timeout is distinguishable from conflict; retry after release wins', async () => {
  const reg = await new PostgresSecurityRegistries(pool).init();
  const now = Date.now();
  const receipt = sealReceipt({ paymentId: `${tag}-lock-pay`,
    sender: SRC, destination: DST, asset: 'XLM', amount: '1.0000000',
    memo: 'lock', idempotencyKey: `${tag}-lock-idem`,
    preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
    status: 'VERIFIED', transactionHash: hashOf(`${tag}-lock-tx`),
    operationIndex: 0, ledger: 424245, ledgerVerificationResult: 'proven',
    recoveryActions: [], reconciliationResult: 'SETTLED',
    issuedAtMs: now, evidenceFetchedAtMs: now, evidenceFreshnessMs: 60000 });
  const holder = await pool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`praesidium_receipt:receipt-digest:${receipt.integrityDigest}`]);
    await assert.rejects(
      reg.registerReceipt(receipt, { lockTimeoutMs: 300 }),
      e => e.code === '55P03',
      'lock timeout surfaces as 55P03, not a conflict verdict');
  } finally {
    await holder.query('ROLLBACK').catch(() => {});
    holder.release();
  }
  assert.equal((await reg.registerReceipt(receipt)).ok, true,
    'retry after lock release registers');
  const conflict = await reg.registerReceipt(receipt);
  assert.equal(conflict.ok, false);
  assert.match(conflict.detail, /replay/,
    'conflict verdict is distinguishable from the timeout error');
  console.log('JS PG RECEIPT LOCK-TIMEOUT EXECUTED');
});

maybe('bare Client registerReceipt concurrency serializes (one winner)', async () => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const reg = await new PostgresSecurityRegistries(client).init();
    const now = Date.now();
    const mk = i => sealReceipt({ paymentId: `${tag}-bare-pay`,
      sender: SRC, destination: DST, asset: 'XLM', amount: '1.0000000',
      memo: `bare-${i}`, idempotencyKey: `${tag}-bare-idem-${i}`,
      preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
      status: 'VERIFIED', transactionHash: hashOf(`${tag}-bare-tx-${i}`),
      operationIndex: 0, ledger: 424246, ledgerVerificationResult: 'proven',
      recoveryActions: [], reconciliationResult: 'SETTLED',
      issuedAtMs: now, evidenceFetchedAtMs: now, evidenceFreshnessMs: 60000 });
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => reg.registerReceipt(mk(i))));
    assert.equal(results.filter(r => r.ok).length, 1,
      `bare Client: exactly one winner, got ${JSON.stringify(results)}`);
  } finally { await client.end(); }
  console.log('JS PG BARE-CLIENT RECEIPT EXECUTED');
});


maybe('teardown', async () => { await pool.end(); });


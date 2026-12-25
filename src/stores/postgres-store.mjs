// Shared transactional guard store — Postgres backend for multi-host
// (Fase 4, top5 final hardening).
// Atomicity arbiters, all in the database:
//  * UNIQUE(sender, idempotency_key) — keyed reservation identity.
//  * pg_advisory_xact_lock per identity/similarity fingerprint inside
//    the reserve transaction — no-key similarity check+insert cannot
//    race (NULL keys never conflict in UNIQUE, so the lock matters).
//  * UNIQUE partial index on settlement evidence identity
//    (network, hash, operation_index) — one ledger operation settles
//    at most one reservation across all hosts.
//  * Conditional UPDATE/DELETE ... WHERE status='reserved' — settled
//    records can never be released or overwritten; concurrent settle
//    attempts yield exactly one winner, no lost update.
//  * Hash chain: advisory lock + UNIQUE(prev_hash) — appends cannot
//    fork even if locking were bypassed.
// Inject a node-postgres Pool (preferred: transactions check out one
// client) or a single Client exposing query(text, params). Honest
// scope: one PostgreSQL server, multi-client/multi-process. Network
// partition, failover, replication lag and clock skew are operator
// validation, not a claim. Anyone holding DB credentials is inside
// the trust boundary.
import { payoutDigest, payoutKey, DEFAULT_RESERVATION_TTL_MS, reservationExpired,
  validateBinding } from '../engines/guard.mjs';
import { validateLedgerEvidence } from '../engines/settlement-evidence.mjs';
import { verifyChain, chainEntryHash, GENESIS_HASH } from '../chain.mjs';
import { randomUUID } from 'node:crypto';
import { attachPoolErrorHandler } from '../observability.mjs';

export const POSTGRES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS settleback_reservations (
  reservation_id TEXT PRIMARY KEY,
  store_key TEXT NOT NULL UNIQUE,
  sender TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved','settled')),
  record JSONB NOT NULL,
  settlement_network TEXT,
  settlement_hash TEXT,
  settlement_operation_index BIGINT,
  settlement_digest TEXT,
  settled_at_ms BIGINT,
  UNIQUE (sender, idempotency_key)
);
ALTER TABLE settleback_reservations ADD COLUMN IF NOT EXISTS settlement_network TEXT;
ALTER TABLE settleback_reservations ADD COLUMN IF NOT EXISTS settlement_hash TEXT;
ALTER TABLE settleback_reservations ADD COLUMN IF NOT EXISTS settlement_operation_index BIGINT;
ALTER TABLE settleback_reservations ADD COLUMN IF NOT EXISTS settlement_digest TEXT;
ALTER TABLE settleback_reservations ADD COLUMN IF NOT EXISTS settled_at_ms BIGINT;
CREATE INDEX IF NOT EXISTS idx_settleback_fingerprint
  ON settleback_reservations (fingerprint);
CREATE UNIQUE INDEX IF NOT EXISTS idx_settleback_evidence_identity
  ON settleback_reservations (settlement_network, settlement_hash, settlement_operation_index)
  WHERE settlement_hash IS NOT NULL;
CREATE TABLE IF NOT EXISTS settleback_chain (
  idx BIGINT PRIMARY KEY,
  prev_hash TEXT NOT NULL UNIQUE,
  hash TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  payload JSONB NOT NULL,
  at_ms BIGINT NOT NULL
);`;

// Run fn(q) inside one transaction on one connection. Pool clients
// are checked out and always released; a bare Client is used as-is.
export async function withTransaction(client, fn) {
  const conn = typeof client.connect === 'function' ? await client.connect() : client;
  const q = (text, params) => conn.query(text, params);
  try {
    await q('BEGIN');
    const out = await fn(q);
    await q('COMMIT');
    return out;
  } catch (e) {
    try { await q('ROLLBACK'); } catch {}
    throw e;
  } finally {
    if (conn !== client) conn.release?.();
  }
}
const advisoryLock = (q, key) =>
  q('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);

export class PostgresGuardStore {
  constructor(client, { logger = null } = {}) {
    this.client = client;
    // Idle pool connections dying in a partition must be a logged
    // event, not an unhandled-'error' process crash.
    attachPoolErrorHandler(client, logger);
  }
  async init() {
    // Serialize schema creation across hosts; concurrent CREATE ...
    // IF NOT EXISTS races on pg_type otherwise.
    await withTransaction(this.client, async q => {
      await advisoryLock(q, 'settleback_reservations_schema');
      await q(POSTGRES_SCHEMA_SQL);
    });
  }
  async #getByKey(q, storeKey) {
    const { rows } = await q(
      'SELECT record FROM settleback_reservations WHERE store_key = $1', [storeKey]);
    return rows[0]?.record ?? null;
  }
  async getByKey(storeKey) { return this.#getByKey((t, p) => this.client.query(t, p), storeKey); }
  async #findSimilar(q, fingerprint, sender) {
    const { rows } = await q(
      'SELECT record FROM settleback_reservations WHERE fingerprint = $1', [fingerprint]);
    return rows.map(r => r.record)
      .filter(e => !sender || !e.payout?.sender || e.payout.sender === sender);
  }
  async findSimilar(fingerprint, sender) {
    return this.#findSimilar((t, p) => this.client.query(t, p), fingerprint, sender);
  }
  async #insert(q, record) {
    const { rowCount } = await q(
      `INSERT INTO settleback_reservations
         (reservation_id, store_key, sender, idempotency_key, fingerprint, status, record)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT DO NOTHING`,
      [record.reservationId, record.storeKey, record.sender ?? '',
       record.idempotencyKey ?? null, record.fingerprint, record.status,
       JSON.stringify(record)]);
    return rowCount === 1;
  }
  async insert(record) { return this.#insert((t, p) => this.client.query(t, p), record); }
  async #getByReservationId(q, id) {
    if (!id || typeof id !== 'string') return null;
    const { rows } = await q(
      'SELECT record FROM settleback_reservations WHERE reservation_id = $1', [id]);
    return rows[0]?.record ?? null;
  }
  async getByReservationId(id) {
    return this.#getByReservationId((t, p) => this.client.query(t, p), id);
  }
  // Check inside a caller transaction (q), purging expired leases of
  // the identities being checked. Settled records never expire.
  async #check(q, payout) {
    const key = payoutKey(payout), fingerprint = payoutDigest(payout);
    if (key) {
      let e = await this.#getByKey(q, key);
      if (reservationExpired(e)) { await this.#release(q, e.reservationId); e = null; }
      if (!e) return { key, digest: key, fingerprint, allowed: true, blocked: false,
        requiresConfirmation: false,
        detail: 'No prior reservation or settlement for this sender + idempotency key.' };
      return { key, digest: key, fingerprint, allowed: false, blocked: true,
        requiresConfirmation: false, existing: e,
        detail: e.status === 'settled'
          ? `Already settled (tx ${e.hash}) under this idempotency key; sending again would double-pay.`
          : `Already reserved by ${e.reservedBy} at ${e.reservedAt} under this idempotency key; a second send would risk double-pay.` };
    }
    const similar = [];
    for (const e of await this.#findSimilar(q, fingerprint, payout.sender ?? null)) {
      if (reservationExpired(e)) await this.#release(q, e.reservationId);
      else similar.push(e);
    }
    if (!similar.length) return { key: null, digest: fingerprint, fingerprint, allowed: true,
      blocked: false, requiresConfirmation: false,
      detail: 'No idempotency key and no similar prior payout. Supply a stable idempotency key for hard duplicate protection.' };
    return { key: null, digest: fingerprint, fingerprint, allowed: true, blocked: false,
      requiresConfirmation: true,
      similar: similar.map(e => ({ reservationId: e.reservationId, status: e.status,
        hash: e.hash, reservedBy: e.reservedBy, reservedAt: e.reservedAt })),
      detail: `No idempotency key: ${similar.length} similar prior payout(s) (same destination/asset/amount/memo) exist. ` +
        'This may be a legitimate recurring payout or a duplicate — operator confirmation required; not hard-blocked.' };
  }
  async check(payout) { return this.#check((t, p) => this.client.query(t, p), payout); }

  // Atomic reserve: advisory xact lock on the hard identity (or the
  // similarity fingerprint when unkeyed) serializes check+insert
  // across hosts; UNIQUE(sender, idempotency_key) is the backstop.
  async reserve(payout, reservedBy = 'operator', {
    confirmSimilar = false, confirmedBy = null,
    ttlMs = DEFAULT_RESERVATION_TTL_MS, binding = null,
  } = {}) {
    const vb = validateBinding(binding);
    if (!vb.ok) return { reserved: false, blocked: true,
      detail: `Malformed reservation binding (${vb.detail}); refusing fail-closed.` };
    const key = payoutKey(payout);
    const lockKey = key ? `aegis:key:${payout.sender ?? ''}:${payout.idempotencyKey}`
      : `aegis:similar:${payoutDigest(payout)}`;
    return withTransaction(this.client, async q => {
      await advisoryLock(q, lockKey);
      const c = await this.#check(q, payout);
      if (c.blocked) return { ...c, reserved: false };
      if (c.requiresConfirmation && !confirmSimilar) return { ...c, reserved: false };
      const reservationId = randomUUID(), now = new Date().toISOString();
      const storeKey = c.key ?? `sim:${c.fingerprint}:${reservationId}`;
      const expiresAt = ttlMs == null ? null
        : new Date(Date.parse(now) + ttlMs).toISOString();
      const record = { storeKey, reservationId, status: 'reserved', reservedBy,
        reservedAt: now, expiresAt, sender: payout.sender ?? '',
        idempotencyKey: payout.idempotencyKey ?? null, fingerprint: c.fingerprint,
        keyed: !!c.key, confirmedSimilar: !!c.requiresConfirmation,
        confirmedBy: c.requiresConfirmation ? (confirmedBy ?? reservedBy) : null,
        confirmedAt: c.requiresConfirmation ? now : null, payout, binding: vb.binding };
      if (!await this.#insert(q, record)) {
        const e = c.key ? await this.#getByKey(q, c.key) : null;
        return { ...c, reserved: false, blocked: true, existing: e,
          detail: e?.status === 'settled'
            ? `Already settled (tx ${e.hash}) under this idempotency key; sending again would double-pay.`
            : `Already reserved by ${e?.reservedBy} at ${e?.reservedAt} under this idempotency key; a second send would risk double-pay.` };
      }
      return { ...c, digest: storeKey, reservationId, reserved: true, expiresAt,
        confirmedBy: record.confirmedBy, confirmedAt: record.confirmedAt,
        detail: c.key ? 'Reserved under sender + idempotency key. Only this reservation may proceed to signing.'
          : 'Reserved after operator confirmation of a similar prior payout (no idempotency key — similarity alone cannot prove duplication).' };
    });
  }

  // Atomic verified settlement. The row is locked FOR UPDATE, the
  // evidence identity unique index arbitrates cross-reservation
  // reuse, and the conditional UPDATE makes concurrent attempts
  // yield exactly one winner. Outcomes mirror the sync store.
  async settleVerified(id, settlement, nowMs = Date.now()) {
    try {
      return await withTransaction(this.client, async q => {
        const { rows } = await q(
          'SELECT record FROM settleback_reservations WHERE reservation_id=$1 FOR UPDATE', [id]);
        const e = rows[0]?.record ?? null;
        if (!e) return { outcome: 'unknown', record: null };
        const { core } = settlement;
        if (e.status === 'settled')
          return { outcome: e.settlement?.core?.hash === core.hash &&
            e.settlement?.core?.operationIndex === core.operationIndex &&
            e.settlement?.core?.network === core.network ? 'already' : 'conflict', record: e };
        if (reservationExpired(e, nowMs)) return { outcome: 'expired', record: e };
        const next = { ...e, status: 'settled', hash: core.hash,
          settledAt: settlement.settledAt, settlement, expiresAt: null };
        const { rowCount } = await q(
          `UPDATE settleback_reservations SET status='settled', record=$2,
             settlement_network=$3, settlement_hash=$4,
             settlement_operation_index=$5, settlement_digest=$6, settled_at_ms=$7
           WHERE reservation_id=$1 AND status='reserved'`,
          [id, JSON.stringify(next), core.network, core.hash,
           core.operationIndex, settlement.digest, settlement.settledAtMs]);
        if (rowCount === 0) {
          const cur = await this.#getByReservationId(q, id);
          return { outcome: cur?.status === 'settled' ? 'conflict' : 'unknown', record: cur };
        }
        return { outcome: 'settled', record: next };
      });
    } catch (err) {
      if (err?.code === '23505') { // evidence identity unique index
        const { core } = settlement;
        const { rows } = await this.client.query(
          `SELECT record FROM settleback_reservations WHERE settlement_network=$1
             AND settlement_hash=$2 AND settlement_operation_index=$3`,
          [core.network, core.hash, core.operationIndex]);
        return { outcome: 'reused', record: await this.getByReservationId(id),
          other: rows[0]?.record ?? null };
      }
      throw err;
    }
  }
  // TEST-ONLY bare-hash settle; never a production path.
  async settle(id, hash) {
    const e = await this.getByReservationId(id);
    if (!e) return { outcome: 'unknown', record: null };
    if (e.status === 'settled') return { outcome: 'already', record: e };
    const next = { ...e, status: 'settled', hash, settledAt: new Date().toISOString() };
    const { rowCount } = await this.client.query(
      `UPDATE settleback_reservations SET status='settled', record=$2
       WHERE reservation_id=$1 AND status='reserved'`, [id, JSON.stringify(next)]);
    if (rowCount === 0) { const cur = await this.getByReservationId(id);
      return { outcome: cur?.status === 'settled' ? 'already' : 'unknown', record: cur }; }
    return { outcome: 'settled', record: next };
  }
  async #release(q, id) {
    const e = await this.#getByReservationId(q, id);
    if (!e) return { outcome: 'unknown', record: null };
    if (e.status === 'settled') return { outcome: 'settled', record: e };
    const { rowCount } = await q(
      "DELETE FROM settleback_reservations WHERE reservation_id=$1 AND status='reserved'", [id]);
    if (rowCount === 0) { const cur = await this.#getByReservationId(q, id);
      return { outcome: cur?.status === 'settled' ? 'settled' : 'unknown', record: cur }; }
    return { outcome: 'released', record: e };
  }
  async release(id) { return this.#release((t, p) => this.client.query(t, p), id); }

  // Fork-proof hash chain append (parity with Rust pg_store):
  // advisory xact lock serializes writers, UNIQUE(prev_hash) makes a
  // fork impossible even if locking were bypassed.
  async appendChain(type, payload, atMs = Date.now()) {
    return withTransaction(this.client, async q => {
      await advisoryLock(q, 'settleback_chain');
      const { rows } = await q(
        'SELECT idx, hash, at_ms FROM settleback_chain ORDER BY idx DESC LIMIT 1');
      // Concurrent writers may carry skewed caller clocks; chain
      // timestamps never go backwards (clamped to the head).
      const entry = { index: rows.length ? Number(rows[0].idx) + 1 : 0,
        prevHash: rows.length ? rows[0].hash : GENESIS_HASH,
        type, payload,
        atMs: rows.length ? Math.max(atMs, Number(rows[0].at_ms)) : atMs,
        expiresAtMs: null };
      entry.hash = chainEntryHash(entry);
      await q(`INSERT INTO settleback_chain (idx, prev_hash, hash, type, payload, at_ms)
               VALUES ($1,$2,$3,$4,$5,$6)`,
        [entry.index, entry.prevHash, entry.hash, entry.type,
         JSON.stringify(entry.payload), entry.atMs]);
      return entry;
    });
  }
  async chainEntries() {
    const { rows } = await this.client.query(
      'SELECT idx, prev_hash, hash, type, payload, at_ms FROM settleback_chain ORDER BY idx');
    return rows.map(r => ({ index: Number(r.idx), prevHash: r.prev_hash,
      hash: r.hash, type: r.type, payload: r.payload, atMs: Number(r.at_ms),
      expiresAtMs: null }));
  }
  async verifyChain(opts = {}) {
    const entries = await this.chainEntries();
    const tampered = entries.find(e => chainEntryHash(e) !== e.hash);
    if (tampered) return { ok: false,
      errors: [`entry ${tampered.index}: hash mismatch (tampered)`],
      length: entries.length, head: entries.at(-1)?.hash ?? GENESIS_HASH };
    return verifyChain(entries, opts);
  }
}

// Async twin of DuplicateGuard over a PostgresGuardStore.
export class AsyncDuplicateGuard {
  constructor(store) { this.store = store; }
  async check(payout) { return this.store.check(payout); }
  async reserve(payout, reservedBy = 'operator', opts = {}) {
    return this.store.reserve(payout, reservedBy, opts);
  }
  async getReservation(id) { const e = await this.store.getByReservationId(id);
    if (!e) return null;
    return reservationExpired(e) ? { ...e, status: 'expired' } : { ...e }; }
  async releasePlanReservations(reservationIds = []) {
    const results = [];
    for (const id of reservationIds || []) results.push(await this.release(id));
    return { released: results.filter(r => r.released).map(r => r.reservationId),
      refused: results.filter(r => !r.released) };
  }
  // THE production settlement path (async/PG twin of
  // DuplicateGuard.markSettledVerified).
  async markSettledVerified(reservationId, ledgerEvidence, opts = {}) {
    const record = await this.store.getByReservationId(reservationId);
    if (!record) return { reservationId, settled: false, outcome: 'unknown_reservation',
      detail: 'Unknown reservationId; evidence cannot settle a reservation that does not exist.' };
    const nowMs = opts.nowMs ?? Date.now();
    const v = validateLedgerEvidence(record, ledgerEvidence, { ...opts, nowMs });
    if (!v.ok) return { reservationId, settled: false, outcome: v.outcome, detail: v.detail };
    const settlement = { core: v.core, digest: v.digest,
      settledAt: new Date(nowMs).toISOString(), settledAtMs: nowMs };
    const { outcome, record: e, other } =
      await this.store.settleVerified(reservationId, settlement, nowMs);
    if (outcome === 'settled') return { reservationId, settled: true, status: 'settled',
      outcome, hash: v.core.hash, ledger: v.core.ledger,
      operationIndex: v.core.operationIndex, network: v.core.network,
      evidenceDigest: v.digest, settledAt: settlement.settledAt };
    if (outcome === 'already') return { reservationId, settled: false, status: 'settled',
      outcome, hash: e.hash, evidenceDigest: e.settlement?.digest ?? null,
      detail: 'Already settled with this exact ledger evidence (idempotent replay); record unchanged.' };
    if (outcome === 'reused') return { reservationId, settled: false, outcome: 'evidence_reused',
      detail: `This ledger operation already settled reservation ${other?.reservationId}; one operation settles at most one reservation.` };
    if (outcome === 'expired') return { reservationId, settled: false, outcome: 'expired_reservation',
      detail: 'Reservation lease expired before settlement; refusing — manual review, never auto-settle an expired lease.' };
    return { reservationId, settled: false, outcome,
      detail: 'Reservation already settled with different evidence; refusing to overwrite.' };
  }
  // TEST-ONLY: bare-hash settle, never a production path.
  async markSettledUnverifiedTestOnly(reservationId, hash) {
    const { outcome, record: e } = await this.store.settle(reservationId, hash);
    if (outcome === 'unknown') return { reservationId, settled: false,
      detail: 'Unknown reservationId. markSettledUnverifiedTestOnly requires the ID returned by reserve(); fingerprint lookup is not accepted.' };
    if (outcome === 'already') return { reservationId, digest: e.storeKey, settled: false, status: 'settled', hash: e.hash,
      detail: `Already settled (tx ${e.hash}); refusing to overwrite the settlement record.` };
    return { reservationId, digest: e.storeKey, settled: true, status: 'settled', hash };
  }
  async release(reservationId) {
    const { outcome, record: e } = await this.store.release(reservationId);
    if (outcome === 'unknown') return { reservationId, released: false,
      detail: 'Unknown reservationId. release requires the ID returned by reserve(); fingerprint lookup is not accepted.' };
    if (outcome === 'settled') return { reservationId, digest: e.storeKey, released: false,
      detail: `Refused: payout already settled (tx ${e.hash}); settled records can never be released.` };
    return { reservationId, digest: e.storeKey, released: true };
  }
}

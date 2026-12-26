// Shared transactional guard store — SQLite reference backend.
// UNIQUE(sender, idempotency_key) is the race arbiter: when several
// SettleBack processes reserve the same sender+key against one database,
// exactly one INSERT commits; the rest get a constraint conflict and are
// refused. WAL + busy_timeout serialize writers; BEGIN IMMEDIATE makes
// check+insert atomic. Crash recovery is SQLite's: a process killed
// mid-transaction rolls back (key stays free), a committed reservation
// survives (key stays blocked).
// Honest scope: SQLite on a shared file proves the transactional semantics
// multi-process on one host / shared volume. True multi-host production
// should point the same store interface at Postgres (postgres-store.mjs),
// where the identical UNIQUE constraint arbitrates across hosts — SQLite
// over NFS/SMB is not a multi-host database.
import { DatabaseSync } from 'node:sqlite';
import { brandCapability } from '../capability.mjs';

export const GUARD_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS settleback_reservations (
  reservation_id TEXT PRIMARY KEY,
  store_key TEXT NOT NULL UNIQUE,
  sender TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved','settled')),
  record TEXT NOT NULL,
  UNIQUE (sender, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_settleback_fingerprint
  ON settleback_reservations (fingerprint);`;
const SETTLEMENT_COLUMNS = [
  ['settlement_network', 'TEXT'], ['settlement_hash', 'TEXT'],
  ['settlement_operation_index', 'INTEGER'], ['settlement_digest', 'TEXT'],
  ['settled_at_ms', 'INTEGER']];

export class SqliteGuardStore {
  constructor(path) {
    this.path = path;
    // ':memory:' is in-process only — never shared, never durable,
    // however it is labelled by the caller. A file path is
    // single-host persistent (shared filesystem), not multi-host.
    if (path === ':memory:' || path === '' || path == null)
      brandCapability(this, { scope: 'in-process-memory' });
    else brandCapability(this, { persistent: true, durable: true,
      scope: 'single-host-sqlite-file' });
    this.db = new DatabaseSync(path);
    // busy_timeout FIRST: switching journal mode / creating schema needs a
    // write lock, and several hosts opening a fresh DB at once must queue
    // on it instead of failing with 'database is locked'.
    this.db.exec('PRAGMA busy_timeout = 10000;');
    for (let attempt = 0; ; attempt++) {
      try {
        this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
        this.db.exec(GUARD_SCHEMA_SQL);
        // Settlement-evidence columns + UNIQUE evidence identity: one
        // ledger operation settles at most one reservation, enforced
        // by the database across processes, not by check-then-write.
        const cols = new Set(this.db.prepare(
          "SELECT name FROM pragma_table_info('settleback_reservations')").all().map(r => r.name));
        for (const [name, type] of SETTLEMENT_COLUMNS)
          if (!cols.has(name)) this.db.exec(
            `ALTER TABLE settleback_reservations ADD COLUMN ${name} ${type}`);
        this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_settleback_evidence_identity
          ON settleback_reservations (settlement_network, settlement_hash, settlement_operation_index)
          WHERE settlement_hash IS NOT NULL`);
        break;
      } catch (e) {
        if (!/locked|busy/i.test(e.message) || attempt >= 50) throw e;
        const until = Date.now() + 100; while (Date.now() < until);
      }
    }
    this.depth = 0;
  }
  close() { this.db.close(); }
  transact(fn) {
    if (this.depth > 0) return fn();
    this.db.exec('BEGIN IMMEDIATE'); this.depth++;
    try { const r = fn(); this.db.exec('COMMIT'); return r; }
    catch (e) { try { this.db.exec('ROLLBACK'); } catch {} throw e; }
    finally { this.depth--; }
  }
  #row(r) { return r ? JSON.parse(r.record) : null; }
  getByKey(storeKey) {
    return this.#row(this.db.prepare(
      'SELECT record FROM settleback_reservations WHERE store_key = ?').get(storeKey));
  }
  findSimilar(fingerprint, sender) {
    return this.db.prepare(
      'SELECT record FROM settleback_reservations WHERE fingerprint = ?').all(fingerprint)
      .map(r => this.#row(r))
      .filter(e => !sender || !e.payout?.sender || e.payout.sender === sender);
  }
  insert(record) {
    try {
      this.db.prepare(`INSERT INTO settleback_reservations
        (reservation_id, store_key, sender, idempotency_key, fingerprint, status, record)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(record.reservationId, record.storeKey, record.sender ?? '',
          record.idempotencyKey ?? null, record.fingerprint, record.status,
          JSON.stringify(record));
      return true;
    } catch (e) {
      if (/UNIQUE constraint/i.test(e.message)) return false;
      throw e;
    }
  }
  listAll() {
    return this.db.prepare('SELECT record FROM settleback_reservations').all()
      .map(r => this.#row(r));
  }
  getByReservationId(id) {
    if (!id || typeof id !== 'string') return null;
    return this.#row(this.db.prepare(
      'SELECT record FROM settleback_reservations WHERE reservation_id = ?').get(id));
  }
  settle(id, hash) {
    const e = this.getByReservationId(id);
    if (!e) return { outcome: 'unknown', record: null };
    if (e.status === 'settled') return { outcome: 'already', record: e };
    e.status = 'settled'; e.hash = hash; e.settledAt = new Date().toISOString();
    const r = this.db.prepare(`UPDATE settleback_reservations
      SET status = 'settled', record = ? WHERE reservation_id = ? AND status = 'reserved'`)
      .run(JSON.stringify(e), id);
    if (Number(r.changes) === 0) { // lost a concurrent settle race
      const cur = this.getByReservationId(id);
      return { outcome: cur?.status === 'settled' ? 'already' : 'unknown', record: cur };
    }
    return { outcome: 'settled', record: e };
  }
  settleVerified(id, settlement, nowMs = Date.now()) {
    const e = this.getByReservationId(id);
    if (!e) return { outcome: 'unknown', record: null };
    const { core } = settlement;
    if (e.status === 'settled')
      return { outcome: e.settlement?.core?.hash === core.hash &&
        e.settlement?.core?.operationIndex === core.operationIndex &&
        e.settlement?.core?.network === core.network ? 'already' : 'conflict', record: e };
    if (e.expiresAt && Date.parse(e.expiresAt) <= nowMs)
      return { outcome: 'expired', record: e };
    const next = { ...e, status: 'settled', hash: core.hash,
      settledAt: settlement.settledAt, settlement, expiresAt: null };
    try {
      const r = this.db.prepare(`UPDATE settleback_reservations
        SET status='settled', record=?, settlement_network=?, settlement_hash=?,
            settlement_operation_index=?, settlement_digest=?, settled_at_ms=?
        WHERE reservation_id=? AND status='reserved'`)
        .run(JSON.stringify(next), core.network, core.hash, core.operationIndex,
          settlement.digest, settlement.settledAtMs, id);
      if (Number(r.changes) === 0) {
        const cur = this.getByReservationId(id);
        return { outcome: cur?.status === 'settled' ? 'conflict' : 'unknown', record: cur };
      }
    } catch (err) {
      if (/UNIQUE constraint/i.test(err.message)) {
        const other = this.#row(this.db.prepare(
          `SELECT record FROM settleback_reservations WHERE settlement_network=?
             AND settlement_hash=? AND settlement_operation_index=?`)
          .get(core.network, core.hash, core.operationIndex));
        return { outcome: 'reused', record: e, other };
      }
      throw err;
    }
    return { outcome: 'settled', record: next };
  }
  release(id) {
    const e = this.getByReservationId(id);
    if (!e) return { outcome: 'unknown', record: null };
    if (e.status === 'settled') return { outcome: 'settled', record: e };
    const r = this.db.prepare(
      "DELETE FROM settleback_reservations WHERE reservation_id = ? AND status = 'reserved'").run(id);
    if (Number(r.changes) === 0) {
      const cur = this.getByReservationId(id);
      return { outcome: cur?.status === 'settled' ? 'settled' : 'unknown', record: cur };
    }
    return { outcome: 'released', record: e };
  }
}

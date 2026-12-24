// P0-C: hash-chained audit/receipt log that concurrent writers cannot fork.
// SQLite: BEGIN IMMEDIATE + UNIQUE(prev_hash). PostgreSQL: advisory xact lock
// + UNIQUE(prev_hash) (DB-enforced; loser gets conflict, retries on new head).
// Single-server / shared-file scope stated honestly — not multi-host proof.
import { DatabaseSync } from 'node:sqlite';
import { GENESIS_HASH, chainEntryHash, verifyChain } from './chain.mjs';

export const CHAIN_SCHEMA_SQLITE = `CREATE TABLE IF NOT EXISTS aegis_chain (
  idx INTEGER PRIMARY KEY, prev_hash TEXT NOT NULL UNIQUE, hash TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL, payload TEXT NOT NULL, at_ms INTEGER NOT NULL, expires_at_ms INTEGER);`;
export const CHAIN_SCHEMA_PG = `CREATE TABLE IF NOT EXISTS aegis_chain (
  idx BIGINT PRIMARY KEY, prev_hash TEXT NOT NULL UNIQUE, hash TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL, payload JSONB NOT NULL, at_ms BIGINT NOT NULL, expires_at_ms BIGINT);`;

const entry = (idx, prevHash, type, payload, atMs, expiresAtMs) => {
  const e = { index: idx, prevHash, type, payload, atMs, expiresAtMs };
  e.hash = chainEntryHash(e); return e;
};

export class SqliteChainStore {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.db.exec(CHAIN_SCHEMA_SQLITE);
  }
  close() { this.db.close(); }
  head() { const r = this.db.prepare('SELECT hash, idx FROM aegis_chain ORDER BY idx DESC LIMIT 1').get();
    return r ? { hash: r.hash, index: Number(r.idx) } : { hash: GENESIS_HASH, index: -1 }; }
  append(type, payload, atMs = Date.now(), expiresAtMs = null) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const h = this.head();
      const e = entry(h.index + 1, h.hash, type, payload, atMs, expiresAtMs);
      this.db.prepare('INSERT INTO aegis_chain (idx,prev_hash,hash,type,payload,at_ms,expires_at_ms) VALUES (?,?,?,?,?,?,?)')
        .run(e.index, e.prevHash, e.hash, e.type, JSON.stringify(e.payload), e.atMs, e.expiresAtMs);
      this.db.exec('COMMIT'); return e;
    } catch (err) { try { this.db.exec('ROLLBACK'); } catch {} throw err; }
  }
  all() { return this.db.prepare('SELECT * FROM aegis_chain ORDER BY idx').all().map(r => ({
    index: Number(r.idx), prevHash: r.prev_hash, hash: r.hash, type: r.type,
    payload: JSON.parse(r.payload), atMs: Number(r.at_ms), expiresAtMs: r.expires_at_ms == null ? null : Number(r.expires_at_ms) })); }
  verify(opts) { return verifyChain(this.all(), opts); }
}

// PostgreSQL backend: inject node-postgres-like client {query(text,params)}.
// Append is one transaction: advisory lock serializes writers AND
// UNIQUE(prev_hash) makes a fork impossible even if locking is bypassed.
export class PostgresChainStore {
  constructor(client) { this.client = client; }
  async init() { await this.client.query(CHAIN_SCHEMA_PG); }
  async append(type, payload, atMs = Date.now(), expiresAtMs = null) {
    await this.client.query('BEGIN');
    try {
      await this.client.query("SELECT pg_advisory_xact_lock(hashtext('aegis_chain'))");
      const { rows } = await this.client.query('SELECT hash, idx FROM aegis_chain ORDER BY idx DESC LIMIT 1');
      const head = rows[0] ? { hash: rows[0].hash, index: Number(rows[0].idx) } : { hash: GENESIS_HASH, index: -1 };
      const e = entry(head.index + 1, head.hash, type, payload, atMs, expiresAtMs);
      await this.client.query(
        'INSERT INTO aegis_chain (idx,prev_hash,hash,type,payload,at_ms,expires_at_ms) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [e.index, e.prevHash, e.hash, e.type, JSON.stringify(e.payload), e.atMs, e.expiresAtMs]);
      await this.client.query('COMMIT'); return e;
    } catch (err) { try { await this.client.query('ROLLBACK'); } catch {} throw err; }
  }
  async all() {
    const { rows } = await this.client.query('SELECT * FROM aegis_chain ORDER BY idx');
    return rows.map(r => ({ index: Number(r.idx), prevHash: r.prev_hash, hash: r.hash, type: r.type,
      payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload,
      atMs: Number(r.at_ms), expiresAtMs: r.expires_at_ms == null ? null : Number(r.expires_at_ms) }));
  }
  async verify(opts) { return verifyChain(await this.all(), opts); }
}

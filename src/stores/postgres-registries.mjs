// PostgreSQL shared durable storage for EVERY security registry
// (26 Dec 2026). Before this module the approval-replay, signing-burn
// and signing-authorization registries were file-backed: cross-process
// on ONE host / shared filesystem, but not multi-host. These async
// twins put the same state behind PostgreSQL UNIQUE constraints and
// advisory transaction locks, so processes on different hosts sharing
// one database arbitrate exactly-one-winner in the database itself.
//
// Covered registries (all security state that must survive restart
// and be shared): approval replay nonces, signing-envelope burns,
// durable signing authorizations (register/consume/revoke/prune),
// payment-intent replay, receipt replay/conflict identities, and the
// operator key-registry document (compare-and-swap on version).
// DuplicateGuard reservations + hash chain already live in
// postgres-store.mjs; recovery state in postgres-recovery.mjs.
//
// Honest limits: one PostgreSQL server (or an HA pair the operator
// runs); DB credentials are inside the trust boundary; async API —
// the synchronous file/memory registries remain for single-host
// deployments and are labelled single-host wherever they are offered.
// Nothing here is production-HA proof.
import { withTransaction } from './postgres-store.mjs';
import { ApprovalReplayRegistry } from '../operator-auth.mjs';
import { verifyReceipt } from '../evidence-receipt.mjs';
import { signingAuthorizationTransitions } from '../shared-registry.mjs';
import { attachPoolErrorHandler } from '../observability.mjs';

export const POSTGRES_REGISTRIES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS praesidium_security_registry (
  namespace TEXT NOT NULL,
  registry_key TEXT NOT NULL,
  record JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at_ms BIGINT NOT NULL,
  PRIMARY KEY (namespace, registry_key)
);
CREATE TABLE IF NOT EXISTS praesidium_operator_key_registry (
  registry_id TEXT PRIMARY KEY,
  version BIGINT NOT NULL,
  document JSONB NOT NULL,
  updated_at_ms BIGINT NOT NULL
);`;

const advisory = (q, key) =>
  q('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);

export class PostgresSecurityRegistries {
  constructor(client, { logger = null } = {}) {
    if (!client?.query) throw new TypeError('PostgresSecurityRegistries requires a pg Pool/Client');
    this.client = client;
    this.persistent = true;
    this.shared = true; // multi-process / multi-host via one database
    attachPoolErrorHandler(client, logger);
  }
  async init() {
    await withTransaction(this.client, async q => {
      await advisory(q, 'praesidium_security_registry_schema');
      await q(POSTGRES_REGISTRIES_SCHEMA_SQL);
    });
    return this;
  }
  // Insert-or-conflict is the atomicity arbiter: exactly one caller
  // across every process/host gets true.
  async #claim(namespace, key, record = {}) {
    if (typeof key !== 'string' || !key)
      throw new TypeError('registry key must be a non-empty string (fail-closed)');
    const { rowCount } = await this.client.query(
      `INSERT INTO praesidium_security_registry
         (namespace, registry_key, record, created_at_ms)
       VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [namespace, key, JSON.stringify(record), Date.now()]);
    return rowCount === 1;
  }
  async #has(namespace, key) {
    const { rows } = await this.client.query(
      'SELECT 1 FROM praesidium_security_registry WHERE namespace=$1 AND registry_key=$2',
      [namespace, key]);
    return rows.length === 1;
  }
  async #export(namespace) {
    const { rows } = await this.client.query(
      'SELECT registry_key FROM praesidium_security_registry WHERE namespace=$1 ORDER BY registry_key',
      [namespace]);
    return rows.map(r => r.registry_key);
  }

  // --- Approval replay (async twin of FileApprovalReplayRegistry) ---
  approvalReplay = {
    persistent: true, shared: true,
    has: approval => this.#has('approval-replay', ApprovalReplayRegistry.keyOf(approval)),
    record: approval => this.#claim('approval-replay', ApprovalReplayRegistry.keyOf(approval)),
    export: () => this.#export('approval-replay'),
  };
  // --- Signing-envelope burn (async twin of FileSigningBurnRegistry) ---
  signingBurn = {
    persistent: true, shared: true,
    has: key => this.#has('signing-burn', key),
    burn: key => this.#claim('signing-burn', key),
    export: () => this.#export('signing-burn'),
  };
  // --- Payment-intent replay (async twin of IntentReplayRegistry) ---
  intentReplay = {
    persistent: true, shared: true,
    has: id => this.#has('intent-replay', String(id ?? '')),
    consume: async id => (await this.#claim('intent-replay', String(id ?? '')))
      ? { ok: true, reason: 'INTENT_CONSUMED' }
      : { ok: false, reason: 'INTENT_REPLAYED' },
  };

  // --- Receipt replay/conflicts (async twin of ReceiptReplayRegistry).
  // All four identities claim in ONE transaction: a conflict on any
  // rolls back every claim, so a rejected receipt burns nothing.
  async registerReceipt(r) {
    const verdict = verifyReceipt(r);
    if (!verdict.ok) return verdict;
    // Every identity this receipt claims, computed BEFORE locking.
    // The advisory locks must cover ALL of them, not just the digest:
    // two different receipts (different digests) for the same
    // paymentId previously took different locks, both passed the
    // owner checks, and the loser's conflicting INSERT ... ON
    // CONFLICT DO NOTHING was silently ignored (rowCount unchecked),
    // so BOTH returned ok:true (critical finding, 26 Dec 2026).
    const opKey = r.transactionHash && Number.isInteger(r.operationIndex)
      ? `${r.transactionHash}:${r.operationIndex}` : null;
    const idemKey = r.idempotencyKey ? `${r.sender}\n${r.idempotencyKey}` : null;
    const claims = [['receipt-digest', r.integrityDigest, r.paymentId],
      ['receipt-payment', String(r.paymentId), r.integrityDigest]];
    if (opKey) claims.push(['receipt-operation', opKey, r.paymentId]);
    if (idemKey) claims.push(['receipt-idempotency', idemKey, r.paymentId]);
    // One global lock order (sorted identity keys) for every caller:
    // overlapping claim sets can never deadlock, because no two
    // transactions ever acquire the same locks in opposite order.
    const lockKeys = claims.map(([ns, key]) => `praesidium_receipt:${ns}:${key}`).sort();
    try {
    return await withTransaction(this.client, async q => {
      for (const lockKey of lockKeys) await advisory(q, lockKey);
      const ownerOf = async (ns, key) => {
        const { rows } = await q(
          `SELECT record->>'owner' AS owner FROM praesidium_security_registry
            WHERE namespace=$1 AND registry_key=$2`, [ns, key]);
        return rows[0]?.owner ?? null;
      };
      if (await ownerOf('receipt-digest', r.integrityDigest) != null)
        return { ok: false, detail: 'replay: this exact receipt was already registered' };
      const byPayment = await ownerOf('receipt-payment', String(r.paymentId));
      if (byPayment != null && byPayment !== r.integrityDigest)
        return { ok: false, detail: 'conflicting evidence: payment id already bound to a different receipt' };
      if (opKey) {
        const owner = await ownerOf('receipt-operation', opKey);
        if (owner != null && owner !== r.paymentId)
          return { ok: false, detail: 'duplicate settlement evidence: one ledger operation cannot prove two payments' };
      }
      if (idemKey) {
        const owner = await ownerOf('receipt-idempotency', idemKey);
        if (owner != null && owner !== r.paymentId)
          return { ok: false, detail: 'idempotency conflict: one sender+idempotency key cannot prove two payments' };
      }
      // rowCount is checked for EVERY claim: if any identity was
      // already taken (e.g. a writer outside the advisory-lock
      // protocol, or a partial legacy row), throw so withTransaction
      // rolls back ALL claims — a rejected receipt burns nothing and
      // never returns ok:true on a conflict it lost.
      for (const [ns, key, owner] of claims) {
        const { rowCount } = await q(`INSERT INTO praesidium_security_registry
                   (namespace, registry_key, record, created_at_ms)
                 VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
          [ns, key, JSON.stringify({ owner }), Date.now()]);
        if (rowCount !== 1) {
          const e = new Error(`receipt identity already claimed: ${ns}`);
          e.code = 'RECEIPT_IDENTITY_CONFLICT'; e.namespace = ns;
          throw e;
        }
      }
      return { ok: true, digest: r.integrityDigest };
    });
    } catch (e) {
      if (e?.code === 'RECEIPT_IDENTITY_CONFLICT')
        return { ok: false,
          detail: `conflicting evidence: ${e.namespace} identity already bound to a different receipt (transaction rolled back, nothing claimed)` };
      throw e;
    }
  }

  // --- Durable signing authorizations: same pure transitions as the
  // file/memory registries, run under an advisory lock over the full
  // record set loaded from PostgreSQL, persisted before commit.
  async #mutateAuthorizations(fn) {
    return withTransaction(this.client, async q => {
      await advisory(q, 'praesidium_signing_authorizations');
      const { rows } = await q(
        `SELECT record FROM praesidium_security_registry
          WHERE namespace='signing-authorization' ORDER BY registry_key`);
      const records = rows.map(r => structuredClone(r.record));
      const result = fn(records);
      if (result.ok || result.pruned != null) {
        await q(`DELETE FROM praesidium_security_registry
                  WHERE namespace='signing-authorization'`);
        for (const rec of records)
          await q(`INSERT INTO praesidium_security_registry
                     (namespace, registry_key, record, created_at_ms)
                   VALUES ('signing-authorization',$1,$2,$3)`,
            [rec.nonce, JSON.stringify(rec), Date.now()]);
      }
      return result;
    });
  }
  signingAuthorizations = {
    persistent: true, shared: true,
    register: (record, { nowMs = Date.now() } = {}) =>
      this.#mutateAuthorizations(rs =>
        signingAuthorizationTransitions.registerIn(rs, record, nowMs)),
    consume: (args = {}) =>
      this.#mutateAuthorizations(rs =>
        signingAuthorizationTransitions.consumeIn(rs, args)),
    revoke: (nonce, opts = {}) =>
      this.#mutateAuthorizations(rs =>
        signingAuthorizationTransitions.revokeIn(rs, nonce, opts)),
    pruneExpired: async ({ nowMs = Date.now() } = {}) => {
      let out;
      await this.#mutateAuthorizations(rs => {
        const { kept, pruned } = signingAuthorizationTransitions.pruneIn(rs, nowMs);
        rs.length = 0; rs.push(...kept);
        out = { ok: true, pruned, retained: kept.length };
        return out;
      });
      return out;
    },
    get: async nonce => {
      const { rows } = await this.client.query(
        `SELECT record FROM praesidium_security_registry
          WHERE namespace='signing-authorization' AND registry_key=$1`, [nonce]);
      return rows[0]?.record ?? null;
    },
    export: async () => {
      const { rows } = await this.client.query(
        `SELECT record FROM praesidium_security_registry
          WHERE namespace='signing-authorization' ORDER BY registry_key`);
      return rows.map(r => r.record);
    },
  };

  // --- Operator key-registry document with compare-and-swap version:
  // concurrent writers on different hosts cannot silently overwrite
  // each other's rotation/revocation history.
  async createOperatorKeyRegistry(document) {
    const id = document?.registryId;
    if (!id || document?.kind !== 'praesidium-operator-key-registry')
      throw new TypeError('operator key registry document malformed (fail-closed)');
    const { rowCount } = await this.client.query(
      `INSERT INTO praesidium_operator_key_registry
         (registry_id, version, document, updated_at_ms)
       VALUES ($1,1,$2,$3) ON CONFLICT DO NOTHING`,
      [id, JSON.stringify(document), Date.now()]);
    if (rowCount !== 1)
      throw new Error(`operator key registry already exists (refusing to overwrite history): ${id}`);
    return { registryId: id, version: 1 };
  }
  async operatorKeyRegistryDocument(registryId) {
    const { rows } = await this.client.query(
      'SELECT version, document FROM praesidium_operator_key_registry WHERE registry_id=$1',
      [registryId]);
    if (!rows.length)
      throw new Error(`operator key registry not found (fail-closed): ${registryId}`);
    return { version: Number(rows[0].version), document: rows[0].document };
  }
  async updateOperatorKeyRegistry(registryId, expectedVersion, document) {
    if (document?.registryId !== registryId
        || document?.kind !== 'praesidium-operator-key-registry')
      throw new TypeError('operator key registry document malformed (fail-closed)');
    const { rowCount } = await this.client.query(
      `UPDATE praesidium_operator_key_registry
          SET version = version + 1, document = $3, updated_at_ms = $4
        WHERE registry_id = $1 AND version = $2`,
      [registryId, expectedVersion, JSON.stringify(document), Date.now()]);
    if (rowCount !== 1)
      return { ok: false, reason: 'VERSION_CONFLICT',
        detail: 'another writer updated the key registry first; re-read and retry (history is never overwritten blindly)' };
    return { ok: true, version: expectedVersion + 1 };
  }
}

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
import { withTransaction, serializeOnClient } from './postgres-store.mjs';
import { ApprovalReplayRegistry } from '../operator-auth.mjs';
import { verifyReceipt, normalizeTransactionHash } from '../evidence-receipt.mjs';
import { brandCapability } from '../capability.mjs';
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
  q('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
const pgBrand = obj => brandCapability(obj, { persistent: true,
  shared: true, durable: true, async: true, scope: 'postgres-shared' });

export class PostgresSecurityRegistries {
  constructor(client, { logger = null } = {}) {
    if (!client?.query) throw new TypeError('PostgresSecurityRegistries requires a pg Pool/Client');
    this.client = client;
    pgBrand(this);
    // Each registry surface is branded async so synchronous
    // consumers refuse it before any write (see capability.mjs).
    for (const surface of [this.approvalReplay, this.signingBurn,
        this.intentReplay, this.signingAuthorizations])
      pgBrand(surface);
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
    const { rowCount } = await serializeOnClient(this.client, () =>
      this.client.query(
      `INSERT INTO praesidium_security_registry
         (namespace, registry_key, record, created_at_ms)
       VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [namespace, key, JSON.stringify(record), Date.now()]));
    return rowCount === 1;
  }
  async #has(namespace, key) {
    const { rows } = await serializeOnClient(this.client, () =>
      this.client.query(
      'SELECT 1 FROM praesidium_security_registry WHERE namespace=$1 AND registry_key=$2',
      [namespace, key]));
    return rows.length === 1;
  }
  async #export(namespace) {
    const { rows } = await serializeOnClient(this.client, () =>
      this.client.query(
      'SELECT registry_key FROM praesidium_security_registry WHERE namespace=$1 ORDER BY registry_key',
      [namespace]));
    return rows.map(r => r.registry_key);
  }

  // --- Approval replay (async twin of FileApprovalReplayRegistry) ---
  approvalReplay = {
    has: approval => this.#has('approval-replay', ApprovalReplayRegistry.keyOf(approval)),
    record: approval => this.#claim('approval-replay', ApprovalReplayRegistry.keyOf(approval)),
    export: () => this.#export('approval-replay'),
  };
  // --- Signing-envelope burn (async twin of FileSigningBurnRegistry) ---
  signingBurn = {
    has: key => this.#has('signing-burn', key),
    burn: key => this.#claim('signing-burn', key),
    export: () => this.#export('signing-burn'),
  };
  // --- Payment-intent replay (async twin of IntentReplayRegistry) ---
  intentReplay = {
    has: id => this.#has('intent-replay', String(id ?? '')),
    consume: async id => (await this.#claim('intent-replay', String(id ?? '')))
      ? { ok: true, reason: 'INTENT_CONSUMED' }
      : { ok: false, reason: 'INTENT_REPLAYED' },
  };

  // --- Receipt replay/conflicts (async twin of ReceiptReplayRegistry).
  // All four identities claim in ONE transaction: a conflict on any
  // rolls back every claim, so a rejected receipt burns nothing.
  async registerReceipt(r, { lockTimeoutMs = 10_000 } = {}) {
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
      ? `${normalizeTransactionHash(r.transactionHash)}:${r.operationIndex}` : null;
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
    }, { lockTimeoutMs });
    } catch (e) {
      if (e?.code === 'RECEIPT_IDENTITY_CONFLICT')
        return { ok: false,
          detail: `conflicting evidence: ${e.namespace} identity already bound to a different receipt (transaction rolled back, nothing claimed)` };
      throw e;
    }
  }

  /** Reconciliation lookup for ambiguous COMMIT outcomes: reports
   *  exactly which of this receipt's identities are claimed and by
   *  whom, so a caller whose registerReceipt threw COMMIT_AMBIGUOUS
   *  can distinguish "landed" (all identities owned by this receipt)
   *  from "not landed" (none) from "conflict" (owned by another)
   *  before deciding to retry. Read-only. */
  async receiptRegistrationStatus(r) {
    const verdict = verifyReceipt(r);
    if (!verdict.ok) return { state: 'invalid', detail: verdict.detail };
    const opKey = r.transactionHash && Number.isInteger(r.operationIndex)
      ? `${normalizeTransactionHash(r.transactionHash)}:${r.operationIndex}` : null;
    const idemKey = r.idempotencyKey ? `${r.sender}\n${r.idempotencyKey}` : null;
    const claims = [['receipt-digest', r.integrityDigest, r.paymentId],
      ['receipt-payment', String(r.paymentId), r.integrityDigest]];
    if (opKey) claims.push(['receipt-operation', opKey, r.paymentId]);
    if (idemKey) claims.push(['receipt-idempotency', idemKey, r.paymentId]);
    const identities = {};
    for (const [ns, key, expectedOwner] of claims) {
      const { rows } = await serializeOnClient(this.client, () =>
        this.client.query(
          `SELECT record->>'owner' AS owner FROM praesidium_security_registry
            WHERE namespace=$1 AND registry_key=$2`, [ns, key]));
      const owner = rows[0]?.owner ?? null;
      identities[ns] = owner == null ? 'absent'
        : owner === expectedOwner ? 'owned-by-this-receipt' : 'owned-by-other';
    }
    const states = Object.values(identities);
    const state = states.every(v => v === 'owned-by-this-receipt')
      ? 'registered'
      : states.every(v => v === 'absent') ? 'not-registered'
      : states.some(v => v === 'owned-by-other') ? 'conflict'
      : 'partial';
    return { state, identities, digest: r.integrityDigest,
      detail: state === 'registered'
        ? 'all identities claimed by this receipt (the ambiguous commit landed)'
        : state === 'not-registered'
          ? 'no identity claimed (the ambiguous commit did not land; safe to retry registerReceipt)'
          : state === 'conflict'
            ? 'an identity is owned by a different receipt; do not retry, investigate'
            : 'partial identity claims (legacy/foreign writer); investigate before retrying' };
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
      const { rows } = await serializeOnClient(this.client, () =>
        this.client.query(
        `SELECT record FROM praesidium_security_registry
          WHERE namespace='signing-authorization' AND registry_key=$1`, [nonce]));
      return rows[0]?.record ?? null;
    },
    export: async () => {
      const { rows } = await serializeOnClient(this.client, () =>
        this.client.query(
        `SELECT record FROM praesidium_security_registry
          WHERE namespace='signing-authorization' ORDER BY registry_key`));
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
    const { rowCount } = await serializeOnClient(this.client, () =>
      this.client.query(
      `INSERT INTO praesidium_operator_key_registry
         (registry_id, version, document, updated_at_ms)
       VALUES ($1,1,$2,$3) ON CONFLICT DO NOTHING`,
      [id, JSON.stringify(document), Date.now()]));
    if (rowCount !== 1)
      throw new Error(`operator key registry already exists (refusing to overwrite history): ${id}`);
    return { registryId: id, version: 1 };
  }
  async operatorKeyRegistryDocument(registryId) {
    const { rows } = await serializeOnClient(this.client, () =>
      this.client.query(
      'SELECT version, document FROM praesidium_operator_key_registry WHERE registry_id=$1',
      [registryId]));
    if (!rows.length)
      throw new Error(`operator key registry not found (fail-closed): ${registryId}`);
    return { version: Number(rows[0].version), document: rows[0].document };
  }
  async updateOperatorKeyRegistry(registryId, expectedVersion, document) {
    if (document?.registryId !== registryId
        || document?.kind !== 'praesidium-operator-key-registry')
      throw new TypeError('operator key registry document malformed (fail-closed)');
    const { rowCount } = await serializeOnClient(this.client, () =>
      this.client.query(
      `UPDATE praesidium_operator_key_registry
          SET version = version + 1, document = $3, updated_at_ms = $4
        WHERE registry_id = $1 AND version = $2`,
      [registryId, expectedVersion, JSON.stringify(document), Date.now()]));
    if (rowCount !== 1)
      return { ok: false, reason: 'VERSION_CONFLICT',
        detail: 'another writer updated the key registry first; re-read and retry (history is never overwritten blindly)' };
    return { ok: true, version: expectedVersion + 1 };
  }
}

// --- Durable shared fencing authority ----------------------------
// Async twin of FencingAuthority (recovery-intelligence.mjs) with
// the state in PostgreSQL: highest token, fenced map and holder
// survive controller restart and are arbitrated across processes /
// hosts sharing one database. Every mutation runs in a transaction
// under one advisory lock, so two controllers racing to fence or
// adopt serialize in the database — tokens strictly increase and
// exactly one holder exists per epoch. Semantics mirror the
// in-process authority exactly (same refusals).
//
// Honest boundary: durable authority ≠ production HA. Observation,
// quorum acks and promote execution remain the operator's
// orchestrator on real hosts; writers must honour fencing tokens.
export const POSTGRES_FENCING_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS praesidium_fencing_authority (
  authority_id TEXT PRIMARY KEY,
  highest_token BIGINT NOT NULL,
  fenced JSONB NOT NULL DEFAULT '{}'::jsonb,
  holder JSONB,
  updated_at_ms BIGINT NOT NULL
);`;

export class PostgresFencingAuthority {
  constructor(client, { authorityId = 'default', logger = null } = {}) {
    if (!client?.query) throw new TypeError('PostgresFencingAuthority requires a pg Pool/Client');
    if (typeof authorityId !== 'string' || !authorityId)
      throw new TypeError('authorityId must be a non-empty string');
    this.client = client;
    this.authorityId = authorityId;
    pgBrand(this);
    attachPoolErrorHandler(client, logger);
  }
  async init() {
    await withTransaction(this.client, async q => {
      await advisory(q, 'praesidium_fencing_authority_schema');
      await q(POSTGRES_FENCING_SCHEMA_SQL);
      await q(`INSERT INTO praesidium_fencing_authority
                 (authority_id, highest_token, fenced, holder, updated_at_ms)
               VALUES ($1, 0, '{}'::jsonb, NULL, $2)
               ON CONFLICT (authority_id) DO NOTHING`,
        [this.authorityId, Date.now()]);
    });
    return this;
  }
  // Serialize read-modify-write of the singleton state row.
  async #mutate(fn) {
    return withTransaction(this.client, async q => {
      await advisory(q, `praesidium_fencing:${this.authorityId}`);
      const { rows } = await q(
        `SELECT highest_token, fenced, holder FROM praesidium_fencing_authority
          WHERE authority_id=$1 FOR UPDATE`, [this.authorityId]);
      if (rows.length !== 1)
        throw new Error('PostgresFencingAuthority not initialized — call init() first (fail-closed)');
      const state = {
        highestToken: Number(rows[0].highest_token),
        fenced: rows[0].fenced ?? {},
        holder: rows[0].holder ?? null,
      };
      if (!Number.isSafeInteger(state.highestToken) || state.highestToken < 0)
        throw new Error('fencing state corrupt: highest_token not a safe integer (fail-closed)');
      const result = fn(state);
      if (result?.changed) {
        const { rowCount } = await q(
          `UPDATE praesidium_fencing_authority
              SET highest_token=$2, fenced=$3, holder=$4, updated_at_ms=$5
            WHERE authority_id=$1`,
          [this.authorityId, state.highestToken, JSON.stringify(state.fenced),
           state.holder ? JSON.stringify(state.holder) : null, Date.now()]);
        if (rowCount !== 1) throw new Error('fencing state update lost (fail-closed)');
      }
      return result?.value;
    });
  }
  async #read() {
    const { rows } = await serializeOnClient(this.client, () =>
      this.client.query(
      `SELECT highest_token, fenced, holder FROM praesidium_fencing_authority
        WHERE authority_id=$1`, [this.authorityId]));
    if (rows.length !== 1)
      throw new Error('PostgresFencingAuthority not initialized — call init() first (fail-closed)');
    return { highestToken: Number(rows[0].highest_token),
             fenced: rows[0].fenced ?? {}, holder: rows[0].holder ?? null };
  }
  async currentToken() { return (await this.#read()).highestToken; }
  async issue(nodeId) {
    if (!nodeId || typeof nodeId !== 'string') throw new Error('issue: nodeId required');
    return this.#mutate(state => {
      const token = ++state.highestToken;
      state.holder = { nodeId, token };
      return { changed: true, value: token };
    });
  }
  async fence(nodeId) {
    if (!nodeId || typeof nodeId !== 'string') throw new Error('fence: nodeId required');
    return this.#mutate(state => {
      const token = ++state.highestToken;
      state.fenced[nodeId] = token;
      if (state.holder?.nodeId === nodeId) state.holder = null;
      return { changed: true, value: token };
    });
  }
  async advanceEpoch() {
    return this.#mutate(state => ({ changed: true, value: ++state.highestToken }));
  }
  async adoptHolder(nodeId, token) {
    return this.#mutate(state => {
      const refuse = reason => ({ changed: false, value: { ok: false, reason } });
      if (!nodeId || typeof nodeId !== 'string' || !Number.isSafeInteger(token))
        return refuse('adoptHolder requires nodeId + integer token');
      if (token !== state.highestToken)
        return refuse(`token ${token} is not the current epoch ${state.highestToken}`);
      const at = state.fenced[nodeId];
      if (at != null && token < at)
        return refuse(`node ${nodeId} is fenced at ${at}`);
      if (state.holder && state.holder.nodeId !== nodeId && state.holder.token === token)
        return refuse(`holder is already ${state.holder.nodeId} at this epoch`);
      state.holder = { nodeId, token };
      return { changed: true, value: { ok: true, nodeId, token } };
    });
  }
  async isFenced(nodeId, token) {
    const state = await this.#read();
    const at = state.fenced[nodeId];
    return at != null && (!Number.isSafeInteger(token) || token < at);
  }
  async validateWrite({ nodeId, token } = {}) {
    const state = await this.#read();
    if (!nodeId || !Number.isSafeInteger(token))
      return { ok: false, reason: 'write requires nodeId + integer fencing token' };
    const at = state.fenced[nodeId];
    if (at != null && token < at)
      return { ok: false, reason: `node ${nodeId} fenced at token ${at}; token ${token} is dead` };
    if (!state.holder) return { ok: false, reason: 'no current token holder; failover not completed' };
    if (state.holder.nodeId !== nodeId)
      return { ok: false, reason: `token holder is ${state.holder.nodeId}, not ${nodeId} (stale primary?)` };
    if (token !== state.highestToken)
      return { ok: false, reason: `stale fencing token ${token} < highest ${state.highestToken}` };
    return { ok: true, nodeId, token };
  }
}

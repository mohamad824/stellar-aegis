// Engine 4 — Duplicate Guard. Design rules (23 Dec 2026 reviews, by construction):
//  * HARD key = sender account + stable per-payment idempotency key. The same
//    key from the same sender blocks across batches, retries and restarts;
//    the same key from a different sender is a different payment.
//  * Attribute similarity (destination|asset|amount|memo) is NOT identity:
//    legitimate recurring payouts (monthly salary, same amount+memo) collide
//    on it. Without an idempotency key a similar prior payout is therefore a
//    WARNING requiring explicit operator confirmation, never a hard block.
//    Honest limit: without a stable key the guard cannot prove a repeat is a
//    duplicate — it can only surface the similarity for a human decision.
//  * every path uses the payout's REAL memo (per-payment, else plan memo).
//  * a settled record can never be released — it is permanent proof of payment.
//  * every reservation carries a unique reservationId returned by reserve();
//    markSettledVerified()/release() take ONLY that ID. Lookup by fingerprint is
//    forbidden: among several similar payouts it can pick the wrong record.
//  * persistence is a store interface (see below): in-memory, single-host
//    JSON file with lockfile, or a shared transactional database whose
//    UNIQUE(sender, idempotency_key) constraint is the arbiter when several
//    hosts run SettleBack (src/stores/sqlite-store.mjs reference backend,
//    src/stores/postgres-store.mjs same interface for multi-host).
//  * reservation lifecycle: a reservation is a lease, not a permanent lock.
//    reserve() stamps expiresAt (default TTL 24h; ttlMs:null = no expiry).
//    An expired *reserved* record no longer blocks and is lazily released on
//    check(); a *settled* record never expires and can never be released.
//    When the final gate fails, the caller releases the reservations it just
//    made (releasePlanReservations) so a DRAFT plan never locks the payout.
//  * on-chain similarity (destination|asset|amount|memo, sender-compatible,
//    native normalized to XLM) without the same idempotency key is a WARN
//    requiring explicit recorded operator confirmation, never a hard block;
//    the same sender + idempotency key on-chain is a hard block. A different
//    memo, a different sender, or a different key is a different payment.
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from '../chain.mjs';
import { validateLedgerEvidence, evidenceIdentity, SETTLEMENT_NETWORKS,
  resolveNetworkName, HASH_RE } from './settlement-evidence.mjs';
export { normalizeAssetLabel } from './settlement-evidence.mjs';
import { readFileSync, writeFileSync, existsSync, openSync, closeSync, unlinkSync, renameSync, statSync } from 'node:fs';
import { brandCapability, capabilityOf } from '../capability.mjs';
// SHA-256 here binds public plan/payout data for integrity.
// Aegis holds no keys and stores no passwords.
const sha = s => createHash('sha256').update(s).digest('hex');
// Similarity fingerprint only — never used as a hard identity on its own.
const lp = v => { const t = String(v ?? ''); return t.length + ':' + t; };
// Exact stroops (BigInt) — float Number(amount).toFixed(7) collapses
// 1-stroop differences near the int64 ceiling (validation finding A6/A8).
export function stroopsExact(amount) {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(amount ?? ''));
  if (!m) return null;
  return BigInt(m[1]) * 10000000n + BigInt((m[2] ?? '').padEnd(7, '0'));
}
export function payoutDigest({ destination, asset, amount, memo = '' }) {
  const st = stroopsExact(amount);
  return sha(['digest', destination, asset === 'native' ? 'XLM' : asset,
    st === null ? 'invalid:' + String(amount) : st.toString(), memo ?? ''].map(lp).join('|'));
}
// Hard identity, or null when the payout carries no stable idempotency key.
export function payoutKey(payout) {
  if (!payout?.idempotencyKey) return null;
  return sha(['key', payout.sender ?? '', payout.idempotencyKey].map(lp).join('|'));
}
export const DEFAULT_RESERVATION_TTL_MS = 24 * 60 * 60 * 1000;
export const reservationExpired = (e, now = Date.now()) =>
  !!e && e.status === 'reserved' && !!e.expiresAt
  && Number.isFinite(now) && Date.parse(e.expiresAt) <= now;
/** Reservation TTL: null = no expiry (explicit), otherwise finite
 *  positive. NaN TTL previously produced an Invalid Date expiry
 *  that never expired and never errored. */
export const validReservationTtl = ttlMs =>
  ttlMs === null || (Number.isFinite(ttlMs) && ttlMs > 0);
export const senderOf = r => r?.sender ?? r?.source ?? r?.from ?? null;
// Malformed payouts are never reservable (Rust Payout::is_well_formed
// parity): empty/oversized/whitespace identity, non-positive or
// unparsable amount, empty/oversized idempotency key fail closed.
export function payoutWellFormed(payout) {
  const clean = v => typeof v === 'string' && v.length > 0 && v.length <= 128
    && !/[\s\u0000-\u001f\u007f]/.test(v);
  const amt = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(payout?.amount ?? ''));
  const stroops = amt ? BigInt(amt[1]) * 10000000n + BigInt((amt[2] || '').padEnd(7, '0') || '0') : null;
  return !!payout && clean(payout.sender) && clean(payout.destination)
    && clean(payout.asset) && stroops !== null && stroops > 0n
    && stroops <= 9223372036854775807n // Stellar int64 stroop ceiling (Rust parity)
    && (payout.idempotencyKey == null
      || (typeof payout.idempotencyKey === 'string' && payout.idempotencyKey.length > 0
        && payout.idempotencyKey.length <= 256));
}
const senderCompat = (a, b) => !a || !b || a === b;
// Single source for extracting a plan's payouts with sender/memo/key resolved.
export function planPayouts(plan) {
  const out = [];
  for (const s of plan.steps || []) (s.payments || []).forEach((p, paymentIndex) =>
    out.push({ step: s.step, signer: s.signer, stepRef: s, paymentIndex, payout: { ...p,
      sender: p.sender ?? s.signer ?? plan.sender,
      memo: p.memo ?? plan.memo ?? '',
      idempotencyKey: p.idempotencyKey ?? (plan.idempotencyKey ? `${plan.idempotencyKey}:${p.destination}` : undefined) } }));
  return out;
}

// Digest of the exact plan a reservation was made for: network, memo,
// every step's action/signer/payments and envelope bytes. Rebuilding
// the plan (new sequence/XDR) changes the digest, so a reservation for
// the old plan can never authorize the new one.
export function planDigest(plan, networkName = null) {
  // Bind the network by resolved name (public/testnet/custom),
  // supplied by the caller. The passphrase string itself is never
  // read or hashed here; envelope bytes (embedding the network id)
  // distinguish custom-network plans via envelopeDigest, and the
  // signing gate pins the exact passphrase separately.
  const network = networkName ?? plan?.network ?? null;
  return sha('stellar-aegis/plan/v2\n' + canonicalJson({
    network, memo: plan?.memo ?? '',
    sender: plan?.sender ?? null,
    steps: (plan?.steps || []).map(s => ({ step: s.step ?? null, action: s.action ?? null,
      signer: s.signer ?? null, payments: s.payments ?? [],
      envelopeDigest: s.xdr ? sha(s.xdr) : null })) }));
}
export const envelopeDigest = xdr => (xdr ? sha(xdr) : null);
// Binding fields a reservation may carry; anything malformed refuses
// the reservation (fail-closed) instead of being silently dropped.
export function validateBinding(binding) {
  if (binding == null) return { ok: true, binding: null };
  if (typeof binding !== 'object') return { ok: false, detail: 'binding must be an object' };
  const b = {};
  if (binding.network != null) {
    if (!SETTLEMENT_NETWORKS.includes(binding.network))
      return { ok: false, detail: `binding.network must be public or testnet` };
    b.network = binding.network;
  }
  for (const k of ['planDigest', 'envelopeDigest', 'receiptDigest', 'transactionHash']) {
    if (binding[k] != null) {
      if (!HASH_RE.test(String(binding[k]).toLowerCase()))
        return { ok: false, detail: `binding.${k} must be 64 hex characters` };
      b[k] = String(binding[k]).toLowerCase();
    }
  }
  if (binding.operationIndex != null) {
    if (!Number.isInteger(binding.operationIndex) || binding.operationIndex < 0)
      return { ok: false, detail: 'binding.operationIndex must be a non-negative integer' };
    b.operationIndex = binding.operationIndex;
  }
  return { ok: true, binding: Object.keys(b).length ? b : null };
}

// ---------------------------------------------------------------------------
// Guard store interface (sync). A record is the reservation object plus
// storeKey/sender/idempotencyKey/fingerprint columns. Implementations:
//   getByKey(storeKey) -> record|null        (keyed hard identity lookup)
//   findSimilar(fingerprint, sender) -> []   (attribute-similarity lookup)
//   insert(record) -> true|false             (false = unique-constraint
//                                             conflict; THE race arbiter)
//   getByReservationId(id) -> record|null
//   settle(id, hash) -> {outcome, record}    outcome settled|already|unknown
//   release(id) -> {outcome, record}         outcome released|settled|unknown
//   transact(fn) -> fn() result              (atomic check+insert section)
//   refresh() optional                       (see other processes' writes)
// The JSON file store below is single-host. For several hosts sharing one
// database use SqliteGuardStore (reference, WAL + UNIQUE constraint, tested
// multi-process) or PostgresGuardStore (same semantics, async driver).
export class MemoryGuardStore {
  constructor() { this.state = {};
    brandCapability(this, { scope: 'in-process-memory' }); }
  transact(fn) { return fn(); }
  getByKey(k) { return this.state[k] ?? null; }
  findSimilar(fp, sender) { return Object.values(this.state).filter(e => e.fingerprint === fp &&
    (!sender || !e.payout?.sender || e.payout.sender === sender)); }
  insert(record) { if (this.state[record.storeKey]) return false;
    this.state[record.storeKey] = record; return true; }
  getByReservationId(id) { if (!id || typeof id !== 'string') return null;
    return Object.values(this.state).find(e => e.reservationId === id) ?? null; }
  settle(id, hash) { const e = this.getByReservationId(id);
    if (!e) return { outcome: 'unknown', record: null };
    if (e.status === 'settled') return { outcome: 'already', record: e };
    e.status = 'settled'; e.hash = hash; e.settledAt = new Date().toISOString();
    return { outcome: 'settled', record: e }; }
  release(id) { const e = this.getByReservationId(id);
    if (!e) return { outcome: 'unknown', record: null };
    if (e.status === 'settled') return { outcome: 'settled', record: e };
    delete this.state[e.storeKey]; return { outcome: 'released', record: e }; }
  // Atomic verified settlement. Outcomes: settled | already (same
  // evidence identity, idempotent replay) | conflict (settled with
  // different evidence) | reused (evidence identity already settled a
  // DIFFERENT reservation) | expired | unknown. One ledger operation
  // settles at most one reservation, ever.
  settleVerified(id, settlement, nowMs = Date.now()) {
    const e = this.getByReservationId(id);
    if (!e) return { outcome: 'unknown', record: null };
    const identity = evidenceIdentity(settlement.core);
    if (e.status === 'settled')
      return { outcome: e.settlement && evidenceIdentity(e.settlement.core) === identity
        ? 'already' : 'conflict', record: e };
    if (reservationExpired(e, nowMs)) return { outcome: 'expired', record: e };
    const other = Object.values(this.state).find(o => o.reservationId !== id &&
      o.status === 'settled' && o.settlement &&
      evidenceIdentity(o.settlement.core) === identity);
    if (other) return { outcome: 'reused', record: e, other };
    e.status = 'settled'; e.hash = settlement.core.hash;
    e.settledAt = settlement.settledAt; e.settlement = settlement;
    e.expiresAt = null;
    return { outcome: 'settled', record: e };
  }
}
// Single-host JSON file store: exclusive lockfile (open 'wx') +
// reload-inside-lock + write-temp-then-rename. Two processes on ONE host
// reserving the same sender+key: exactly one wins. Stale-lock recovery:
// lockfile records {pid, token, acquiredAt}; stale when owner pid is dead
// or older than staleLockMs; stealing renames aside atomically, verifies
// content, restores if a new owner slipped in; release unlinks only our
// token. NOT multi-host: use a transactional store for that.
export class FileGuardStore extends MemoryGuardStore {
  constructor(file, { staleLockMs = 30000 } = {}) { super(); this.file = file;
    this.staleLockMs = staleLockMs;
    brandCapability(this, { persistent: true, durable: true,
      scope: 'single-host-file' });
    this.state = this.#load();
    // After construction the file must exist (created on first
    // write; an absent file at startup is a fresh store). Once a
    // write has landed, a missing file means deletion — detected,
    // never silently reset to an empty guard.
    this._fileSeen = existsSync(file); }
  #load() {
    if (this._fileSeen && !existsSync(this.file))
      throw new Error(`guard store file missing (deleted after startup? fail-closed): ${this.file}`);
    const st = this.file && existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {};
    for (const [k, e] of Object.entries(st)) e.storeKey ??= k; // legacy records
    return st; }
  refresh() { this.state = this.#load(); }
  #save() { const tmp = `${this.file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2)); renameSync(tmp, this.file);
    this._fileSeen = true; }
  insert(record) { const ok = super.insert(record); if (ok) this.#save(); return ok; }
  settle(id, hash) { const r = super.settle(id, hash); if (r.outcome === 'settled') this.#save(); return r; }
  settleVerified(id, settlement, nowMs) { const r = super.settleVerified(id, settlement, nowMs);
    if (r.outcome === 'settled') this.#save(); return r; }
  release(id) { const r = super.release(id); if (r.outcome === 'released') this.#save(); return r; }
  #lockStale(lock) {
    let raw; try { raw = readFileSync(lock, 'utf8'); } catch { return null; }
    let meta = null; try { meta = JSON.parse(raw); } catch {}
    const age = Date.now() - (meta?.acquiredAt ?? (() => { try { return statSync(lock).mtimeMs; } catch { return Date.now(); } })());
    if (meta?.pid && meta.pid !== process.pid) {
      try { process.kill(meta.pid, 0); } catch (e) { if (e.code === 'ESRCH') return raw; }
    }
    return age > this.staleLockMs ? raw : null;
  }
  transact(fn) {
    const lock = this.file + '.lock', deadline = Date.now() + 10000;
    const token = randomUUID();
    for (;;) {
      try { const fd = openSync(lock, 'wx');
        writeFileSync(fd, JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() }));
        closeSync(fd); break; }
      catch (e) { if (e.code !== 'EEXIST') throw e;
        const stale = this.#lockStale(lock);
        if (stale !== null) {
          const aside = `${lock}.stale-${process.pid}-${token}`;
          try { renameSync(lock, aside); } catch { continue; }
          let moved = null; try { moved = readFileSync(aside, 'utf8'); } catch {}
          if (moved === stale) { try { unlinkSync(aside); } catch {} continue; }
          try { renameSync(aside, lock); } catch { try { unlinkSync(aside); } catch {} }
          continue;
        }
        if (Date.now() > deadline) throw e;
        const until = Date.now() + 5; while (Date.now() < until); } }
    try { this.state = this.#load(); return fn(); }
    finally { try { const meta = JSON.parse(readFileSync(lock, 'utf8'));
      if (meta.token === token) unlinkSync(lock); } catch {} }
  }
}
export class DuplicateGuard {
  // file path (single-host JSON) | null (in-memory) | store object
  constructor(fileOrStore, { staleLockMs = 30000 } = {}) {
    this.store = !fileOrStore ? new MemoryGuardStore()
      : typeof fileOrStore === 'string' ? new FileGuardStore(fileOrStore, { staleLockMs })
      : fileOrStore;
    this.file = typeof fileOrStore === 'string' ? fileOrStore : null;
    const cap = capabilityOf(this.store);
    if (cap) brandCapability(this, { persistent: cap.persistent,
      shared: cap.shared, durable: cap.durable, async: cap.async,
      scope: cap.scope });
  }
  get capability() { return capabilityOf(this.store); }
  check(payout) {
    if (!payoutWellFormed(payout)) return { key: null, digest: null, fingerprint: null,
      allowed: false, blocked: true, requiresConfirmation: false,
      detail: 'Malformed payout (empty identity, non-positive/unparsable amount, empty idempotency key); refusing fail-closed.' };
    this.store.refresh?.();
    const key = payoutKey(payout), fingerprint = payoutDigest(payout);
    if (key) {
      let e = this.store.getByKey(key);
      if (reservationExpired(e)) { this.store.release(e.reservationId); e = null; }
      if (!e) return { key, digest: key, fingerprint, allowed: true, blocked: false, requiresConfirmation: false,
        detail: 'No prior reservation or settlement for this sender + idempotency key.' };
      return { key, digest: key, fingerprint, allowed: false, blocked: true, requiresConfirmation: false, existing: e,
        detail: e.status === 'settled' ? `Already settled (tx ${e.hash}) under this idempotency key; sending again would double-pay.` :
          `Already reserved by ${e.reservedBy} at ${e.reservedAt} under this idempotency key; a second send would risk double-pay.` };
    }
    const similar = this.store.findSimilar(fingerprint, payout.sender ?? null)
      .filter(e => { if (reservationExpired(e)) { this.store.release(e.reservationId); return false; } return true; });
    if (!similar.length) return { key: null, digest: fingerprint, fingerprint, allowed: true, blocked: false,
      requiresConfirmation: false, detail: 'No idempotency key and no similar prior payout. Supply a stable idempotency key for hard duplicate protection.' };
    return { key: null, digest: fingerprint, fingerprint, allowed: true, blocked: false, requiresConfirmation: true,
      similar: similar.map(e => ({ reservationId: e.reservationId, status: e.status, hash: e.hash, reservedBy: e.reservedBy, reservedAt: e.reservedAt })),
      detail: `No idempotency key: ${similar.length} similar prior payout(s) (same destination/asset/amount/memo) exist. ` +
        'This may be a legitimate recurring payout or a duplicate — operator confirmation required; not hard-blocked.' };
  }
  reserve(payout, reservedBy = 'operator', { confirmSimilar = false, confirmedBy = null, ttlMs = DEFAULT_RESERVATION_TTL_MS, binding = null } = {}) {
    if (!validReservationTtl(ttlMs))
      return { reserved: false, blocked: true,
        detail: 'Malformed reservation ttlMs (finite positive, or null for no expiry); refusing fail-closed.' };
    const vb = validateBinding(binding);
    if (!vb.ok) return { reserved: false, blocked: true,
      detail: `Malformed reservation binding (${vb.detail}); refusing fail-closed.` };
    return this.store.transact(() => {
      const c = this.check(payout);
      if (c.blocked) return { ...c, reserved: false };
      if (c.requiresConfirmation && !confirmSimilar) return { ...c, reserved: false };
      const reservationId = randomUUID();
      const now = new Date().toISOString();
      const storeKey = c.key ?? `sim:${c.fingerprint}:${reservationId}`;
      const expiresAt = ttlMs == null ? null : new Date(Date.parse(now) + ttlMs).toISOString();
      const record = { storeKey, reservationId, status: 'reserved', reservedBy, reservedAt: now, expiresAt,
        sender: payout.sender ?? '', idempotencyKey: payout.idempotencyKey ?? null,
        fingerprint: c.fingerprint, keyed: !!c.key, confirmedSimilar: !!c.requiresConfirmation,
        confirmedBy: c.requiresConfirmation ? (confirmedBy ?? reservedBy) : null,
        confirmedAt: c.requiresConfirmation ? now : null, payout, binding: vb.binding };
      // The store's unique constraint is the final arbiter: if another
      // process/host won the race between check and insert, insert fails
      // and this reserve is refused — never a double reservation.
      if (!this.store.insert(record)) {
        const e = c.key ? this.store.getByKey(c.key) : null;
        return { ...c, reserved: false, blocked: true, existing: e,
          detail: e?.status === 'settled' ? `Already settled (tx ${e.hash}) under this idempotency key; sending again would double-pay.`
            : `Already reserved by ${e?.reservedBy} at ${e?.reservedAt} under this idempotency key; a second send would risk double-pay.` };
      }
      return { ...c, digest: storeKey, reservationId, reserved: true, expiresAt,
        confirmedBy: record.confirmedBy, confirmedAt: record.confirmedAt,
        detail: c.key ? 'Reserved under sender + idempotency key. Only this reservation may proceed to signing.'
          : 'Reserved after operator confirmation of a similar prior payout (no idempotency key — similarity alone cannot prove duplication).' };
    });
  }
  // Read-only listing for the authenticated dashboard backend.
  // Sanitized copies: payout identity + status only, never bindings
  // or store internals. Stores without an enumerable state fail
  // closed with null (caller reports unavailable, never fabricates).
  listReservations() {
    this.store.refresh?.();
    const records = typeof this.store.listAll === 'function'
      ? this.store.listAll()
      : (this.store.state && typeof this.store.state === 'object'
        ? Object.values(this.store.state) : null);
    if (!records) return null;
    return records.map(e => ({
      reservationId: e.reservationId,
      status: reservationExpired(e) ? 'expired' : e.status,
      reference: e.payout?.idempotencyKey ?? e.idempotencyKey ?? null,
      sender: e.payout?.sender ?? e.sender ?? null,
      destination: e.payout?.destination ?? null,
      asset: e.payout?.asset ?? null,
      amount: e.payout?.amount ?? null,
      reservedBy: e.reservedBy ?? null,
      reservedAt: e.reservedAt ?? null,
      expiresAt: e.expiresAt ?? null,
      hash: e.hash ?? null,
      ledger: e.settlement?.core?.ledger ?? null,
    })).sort((x, y) => String(y.reservedAt).localeCompare(String(x.reservedAt)));
  }
  getReservation(reservationId) {
    this.store.refresh?.();
    const e = this.store.getByReservationId(reservationId);
    if (!e) return null;
    return reservationExpired(e) ? { ...e, status: 'expired' } : { ...e };
  }
  // Settle/release address a reservation ONLY by the unique ID reserve()
  // returned. No fingerprint fallback.
  markSettledUnverifiedTestOnly(reservationId, hash) { return this.store.transact(() => {
    const { outcome, record: e } = this.store.settle(reservationId, hash);
    if (outcome === 'unknown') return { reservationId, settled: false,
      detail: 'Unknown reservationId. markSettledUnverifiedTestOnly requires the ID returned by reserve(); fingerprint lookup is not accepted.' };
    if (outcome === 'already') return { reservationId, digest: e.storeKey, settled: false, status: 'settled', hash: e.hash,
      detail: `Already settled (tx ${e.hash}); refusing to overwrite the settlement record.` };
    return { reservationId, digest: e.storeKey, settled: true, status: 'settled', hash };
  }); }
  // THE production settlement path: settle ONLY from structured ledger
  // evidence validated against this reservation's own payout + binding
  // (network/hash/ledger/op-index/sender/destination/asset/amount to
  // the stroop/memo, fresh, complete, unambiguous). The store applies
  // it atomically: one evidence identity settles at most one
  // reservation; replay of the same evidence is idempotent; different
  // evidence after settlement, evidence for another reservation,
  // expired reservations and stale evidence are all refused with the
  // record untouched. Stores without settleVerified fail closed.
  markSettledVerified(reservationId, ledgerEvidence, opts = {}) {
    if (typeof this.store.settleVerified !== 'function')
      return { reservationId, settled: false, outcome: 'store_unsupported',
        detail: 'Guard store does not implement atomic settleVerified; refusing to settle.' };
    return this.store.transact(() => {
      const record = this.store.getByReservationId(reservationId);
      if (!record) return { reservationId, settled: false, outcome: 'unknown_reservation',
        detail: 'Unknown reservationId; evidence cannot settle a reservation that does not exist.' };
      const nowMs = opts.nowMs ?? Date.now();
      const v = validateLedgerEvidence(record, ledgerEvidence, { ...opts, nowMs });
      if (!v.ok) return { reservationId, settled: false, outcome: v.outcome, detail: v.detail };
      const settlement = { core: v.core, digest: v.digest,
        settledAt: new Date(nowMs).toISOString(), settledAtMs: nowMs };
      const { outcome, record: e, other } = this.store.settleVerified(reservationId, settlement, nowMs);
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
    });
  }
  release(reservationId) { return this.store.transact(() => {
    const { outcome, record: e } = this.store.release(reservationId);
    if (outcome === 'unknown') return { reservationId, released: false,
      detail: 'Unknown reservationId. release requires the ID returned by reserve(); fingerprint lookup is not accepted.' };
    if (outcome === 'settled')
      return { reservationId, digest: e.storeKey, released: false, detail: `Refused: payout already settled (tx ${e.hash}); settled records can never be released.` };
    return { reservationId, digest: e.storeKey, released: true };
  }); }
}
export function guardPlan(plan, onchainSettled = [], guard = null, { reservationIds = [], confirmations = [] } = {}) {
  const verdicts = [], seenInPlan = new Map();
  const ownIds = new Set(reservationIds || []);
  // Explicit operator confirmations, one per WARN payout, recorded in the
  // verdict. A confirmation without confirmedBy is not explicit — ignored.
  const confirmationFor = payout => (confirmations || []).find(c => c?.confirmedBy &&
    c.destination === payout.destination &&
    normalizeAssetLabel(c.asset) === normalizeAssetLabel(payout.asset) &&
    stroopsExact(c.amount) !== null && stroopsExact(c.amount) === stroopsExact(payout.amount) &&
    (c.memo ?? '') === (payout.memo ?? '') &&
    senderCompat(c.sender ?? null, payout.sender ?? null)) || null;
  for (const { payout } of planPayouts(plan)) {
    const p = payout;
    // On-chain identity: same sender + same idempotency key = same payment,
    // hard block. Attribute match (destination|asset|amount|memo, sender
    // compatible, native=XLM) without that key is similarity only — a WARN
    // for recorded operator confirmation, so legitimate recurring payouts
    // (next period, same amount+memo) are not permanently blocked. Different
    // memo / sender / key = a different payment and does not match at all.
    // A field absent on the on-chain record (memo/sender unknown) is
    // compatible-but-unproven, which is exactly why it only warns.
    const keyMatch = payout.idempotencyKey ? onchainSettled.find(o =>
      o.idempotencyKey && o.idempotencyKey === payout.idempotencyKey &&
      senderCompat(senderOf(o), payout.sender ?? null)) : null;
    const similarOnchain = keyMatch ? null : onchainSettled.find(o =>
      o.destination === p.destination &&
      normalizeAssetLabel(o.asset) === normalizeAssetLabel(p.asset) &&
      stroopsExact(o.amount) !== null && stroopsExact(o.amount) === stroopsExact(p.amount) &&
      (o.memo === undefined || (o.memo ?? '') === (payout.memo ?? '')) &&
      senderCompat(senderOf(o), payout.sender ?? null) &&
      !(o.idempotencyKey && payout.idempotencyKey && o.idempotencyKey !== payout.idempotencyKey));
    const g = guard ? guard.check(payout) : { allowed: true, blocked: false, requiresConfirmation: false };
    // Own reservation (reserve() -> verify with that reservationId) is the
    // intended holder, not a duplicate of itself. Someone else's reservation
    // or a settled record still blocks.
    const ownReserved = !!(g.blocked && g.existing?.status === 'reserved' && ownIds.has(g.existing.reservationId));
    let guardWarn = !!g.requiresConfirmation;
    if (guardWarn && ownIds.size) {
      const others = (g.similar || []).filter(e => !ownIds.has(e.reservationId));
      const own = (g.similar || []).find(e => ownIds.has(e.reservationId) && e.status === 'reserved');
      const ownRecord = own && guard ? guard.getReservation(own.reservationId) : null;
      // Cleared when the only similar record is our own reservation, or the
      // operator confirmation was recorded on it at reserve() time.
      if (own && (!others.length || ownRecord?.confirmedSimilar)) guardWarn = false;
    }
    // Intra-plan duplicate: identical identity twice in ONE plan is a
    // double-pay inside a single recovery, even with an empty guard.
    // Distinct idempotency keys are distinct payments and pass.
    const identity = payoutKey(payout) ?? `sim:${payoutDigest(payout)}`;
    const intraDup = seenInPlan.has(identity); seenInPlan.set(identity, true);
    const warn = !keyMatch && !intraDup && !(g.blocked && !ownReserved) && (!!similarOnchain || guardWarn);
    const confirmation = warn ? confirmationFor(payout) : null;
    const verdict = keyMatch ? 'BLOCK_already_settled_on_chain'
      : intraDup ? 'BLOCK_intra_plan_duplicate'
      : (g.blocked && !ownReserved) ? 'BLOCK_guard_reservation'
      : similarOnchain ? 'WARN_onchain_similar_no_idempotency_key'
      : guardWarn ? 'WARN_similar_payout_no_idempotency_key' : 'clear';
    verdicts.push({ ...p, verdict, confirmed: !!confirmation,
      ...(confirmation ? { confirmation: { confirmedBy: confirmation.confirmedBy,
        confirmedAt: confirmation.confirmedAt ?? null, note: confirmation.note ?? null } } : {}),
      ...(ownReserved ? { ownReservationId: g.existing.reservationId } : {}),
      detail: keyMatch ? 'A successful on-chain payment carries the same sender + idempotency key; re-issuing would double-pay.'
        : intraDup ? 'Identical payout appears twice in this plan; sending both would double-pay. Give each a distinct idempotency key if both are legitimate.'
        : (g.blocked && !ownReserved) ? g.detail
        : similarOnchain ? `A successful on-chain payment matches destination/asset/amount/memo${senderOf(similarOnchain) ? '/sender' : ''} but no shared idempotency key proves it is this payment. Legitimate recurring payout or duplicate — explicit operator confirmation required; not hard-blocked.${confirmation ? ` Confirmed by ${confirmation.confirmedBy}.` : ''}`
        : guardWarn ? `${g.detail}${confirmation ? ` Confirmed by ${confirmation.confirmedBy}.` : ''}`
        : ownReserved ? 'Held by this plan\'s own reservation; only this reservation may proceed to signing.'
        : (g.detail || 'Clear.') });
  }
  const unconfirmedWarn = v => v.verdict.startsWith('WARN') && !v.confirmed;
  return { clear: verdicts.every(v => v.verdict === 'clear' || (v.verdict.startsWith('WARN') && v.confirmed)),
    blocked: verdicts.some(v => v.verdict.startsWith('BLOCK')),
    needsConfirmation: verdicts.some(unconfirmedWarn), verdicts };
}
// Reserve every payout in a plan before the final gate. Each reserve() is
// atomic; plan-level reservation is sequential with rollback — if any payout
// cannot be reserved (blocked, or similar without confirmSimilar), the
// reservations made by this call are released so no partial plan is held.
// Honest limit: two operators racing the same plan can interleave, but
// neither can pass verifyBeforeSigning without holding every reservationId.
export function reservePlan(plan, guard, reservedBy = 'operator', { confirmSimilar = false, confirmedBy = null, ttlMs = DEFAULT_RESERVATION_TTL_MS, receiptDigest = null } = {}) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)
      || !Array.isArray(plan.steps)
      || plan.steps.some(s => !s || typeof s !== 'object' || Array.isArray(s)
        || (s.payments != null && (!Array.isArray(s.payments)
          || s.payments.some(p => !p || typeof p !== 'object' || Array.isArray(p))))))
    return { reserved: false, reservationIds: [],
      detail: 'Malformed plan: plan.steps[] of step objects with payments[] of payout objects is required; nothing was reserved.' };
  // An empty plan must never reserve vacuously: reserved:true with
  // zero reservationIds reads as duplicate protection that does not
  // exist (chaos probe: REST 200 reserved, 0 payouts).
  if (planPayouts(plan).length === 0)
    return { reserved: false, reservationIds: [],
      detail: 'Plan carries no payouts (steps[].payments[] is empty); refusing vacuous reservation — nothing was reserved.' };
  if (!guard) return { reserved: false, reservationIds: [], detail: 'No Duplicate Guard supplied; a plan cannot be reserved or signed safely.' };
  const intra = guardPlan(plan, [], null).verdicts.filter(v => v.verdict === 'BLOCK_intra_plan_duplicate');
  if (intra.length) return { reserved: false, reservationIds: [], verdicts: intra,
    detail: 'Plan contains identical payouts; refusing to reserve any of it until each legitimate payment carries a distinct idempotency key.' };
  const made = [];
  const network = resolveNetworkName(plan.networkPassphrase);
  const digest = planDigest(plan, network ?? (plan.networkPassphrase ? 'custom' : null));
  for (const { payout, stepRef, paymentIndex } of planPayouts(plan)) {
    // Bind the reservation to this exact plan/network/envelope. The
    // operation index binds only for payment-operation steps (reissue),
    // where payments map 1:1 onto transaction operations in order.
    const binding = { ...(network ? { network } : {}), planDigest: digest,
      ...(stepRef?.xdr ? { envelopeDigest: envelopeDigest(stepRef.xdr) } : {}),
      ...(stepRef?.action === 'sender_reissues_payments' ? { operationIndex: paymentIndex } : {}),
      ...(receiptDigest ?? plan.receiptDigest ? { receiptDigest: receiptDigest ?? plan.receiptDigest } : {}) };
    const r = guard.reserve(payout, reservedBy, { confirmSimilar, confirmedBy, ttlMs, binding });
    if (!r.reserved) {
      const rolledBack = made.map(m => m.reservationId);
      for (const id of rolledBack) guard.release(id);
      return { reserved: false, reservationIds: [], rolledBack, failedPayout: payout, verdict: r,
        detail: `Reservation refused for ${payout.destination} (${r.detail}); rolled back ${rolledBack.length} reservation(s) from this call.` };
    }
    made.push({ reservationId: r.reservationId, destination: payout.destination, asset: payout.asset,
      amount: payout.amount, memo: payout.memo, confirmedBy: r.confirmedBy ?? null });
  }
  return { reserved: true, reservationIds: made.map(m => m.reservationId), reservations: made,
    detail: `Reserved ${made.length} payout(s). Verify with these reservationIds, sign, then markSettledVerified(reservationId, ledgerEvidence) per payout.` };
}

/** Async twin of reservePlan for PostgreSQL-shared guards
 *  (AsyncDuplicateGuard): identical plan validation, intra-plan
 *  duplicate refusal, binding and rollback semantics; every guard
 *  call is awaited and a guard failure rolls back this call's
 *  reservations and refuses (fail-closed, never partial-held). */
export async function reservePlanAsync(plan, guard, reservedBy = 'operator', { confirmSimilar = false, confirmedBy = null, ttlMs = DEFAULT_RESERVATION_TTL_MS, receiptDigest = null } = {}) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)
      || !Array.isArray(plan.steps)
      || plan.steps.some(s => !s || typeof s !== 'object' || Array.isArray(s)
        || (s.payments != null && (!Array.isArray(s.payments)
          || s.payments.some(p => !p || typeof p !== 'object' || Array.isArray(p))))))
    return { reserved: false, reservationIds: [],
      detail: 'Malformed plan: plan.steps[] of step objects with payments[] of payout objects is required; nothing was reserved.' };
  if (planPayouts(plan).length === 0)
    return { reserved: false, reservationIds: [],
      detail: 'Plan carries no payouts (steps[].payments[] is empty); refusing vacuous reservation — nothing was reserved.' };
  if (!guard) return { reserved: false, reservationIds: [], detail: 'No Duplicate Guard supplied; a plan cannot be reserved or signed safely.' };
  const intra = guardPlan(plan, [], null).verdicts.filter(v => v.verdict === 'BLOCK_intra_plan_duplicate');
  if (intra.length) return { reserved: false, reservationIds: [], verdicts: intra,
    detail: 'Plan contains identical payouts; refusing to reserve any of it until each legitimate payment carries a distinct idempotency key.' };
  const made = [];
  const network = resolveNetworkName(plan.networkPassphrase);
  const digest = planDigest(plan, network ?? (plan.networkPassphrase ? 'custom' : null));
  const rollback = async () => {
    const ids = made.map(m => m.reservationId);
    for (const id of ids) { try { await guard.release(id); } catch {} }
    return ids;
  };
  for (const { payout, stepRef, paymentIndex } of planPayouts(plan)) {
    const binding = { ...(network ? { network } : {}), planDigest: digest,
      ...(stepRef?.xdr ? { envelopeDigest: envelopeDigest(stepRef.xdr) } : {}),
      ...(stepRef?.action === 'sender_reissues_payments' ? { operationIndex: paymentIndex } : {}),
      ...(receiptDigest ?? plan.receiptDigest ? { receiptDigest: receiptDigest ?? plan.receiptDigest } : {}) };
    let r;
    try {
      r = await guard.reserve(payout, reservedBy, { confirmSimilar, confirmedBy, ttlMs, binding });
    } catch (e) {
      const rolledBack = await rollback();
      return { reserved: false, reservationIds: [], rolledBack, failedPayout: payout,
        detail: `Reservation guard unavailable (${e?.message ?? e}); rolled back ${rolledBack.length} reservation(s) from this call, refusing fail-closed.` };
    }
    if (!r?.reserved) {
      const rolledBack = await rollback();
      return { reserved: false, reservationIds: [], rolledBack, failedPayout: payout, verdict: r,
        detail: `Reservation refused for ${payout.destination} (${r?.detail}); rolled back ${rolledBack.length} reservation(s) from this call.` };
    }
    made.push({ reservationId: r.reservationId, destination: payout.destination, asset: payout.asset,
      amount: payout.amount, memo: payout.memo, confirmedBy: r.confirmedBy ?? null });
  }
  return { reserved: true, reservationIds: made.map(m => m.reservationId), reservations: made,
    detail: `Reserved ${made.length} payout(s). Verify with these reservationIds, sign, then markSettledVerified(reservationId, ledgerEvidence) per payout.` };
}

// Release reservations this caller made when the final gate fails (stale
// sequence, unsafe simulation, blocked step...). A DRAFT plan must not lock
// the payout forever: releasing frees the idempotency key so a rebuilt plan
// can reserve again. Settled records are refused by guard.release() and are
// reported, never deleted — settlement proof is permanent.
export function releasePlanReservations(guard, reservationIds = []) {
  const results = (reservationIds || []).map(id => guard.release(id));
  return { released: results.filter(r => r.released).map(r => r.reservationId),
    refused: results.filter(r => !r.released),
    detail: `Released ${results.filter(r => r.released).length}/${results.length} reservation(s) after final-gate failure; settled records (if any) remain permanently protected.` };
}

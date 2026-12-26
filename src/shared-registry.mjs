// Shared burn registry (P1-2, 25 Dec 2026) + cross-process file
// locking for the file-backed registries.
//
// Gaps closed:
//  * Signing burn was in-process only: `consumedEnvelopes` in
//    src/signing-gate.mjs is a module-level Set. Two signer processes
//    (or a restart) each had their own burn list, so the same
//    envelope could be consumed once per process. The one-time
//    authorization itself stays in-process by design (a serialized
//    verdict never authorizes signing), but the BURN — the record
//    that an envelope/nonce is spent — must be shared.
//  * FileApprovalReplayRegistry (P0) persisted across restarts but
//    was single-writer: two live instances over one file never saw
//    each other's writes after construction and silently overwrote
//    each other. It now re-reads under the same lock (see
//    src/persistent-recovery.mjs) — extended, not duplicated.
//
// Mechanism: a lockfile (`<file>.lock`, O_EXCL create) serializes the
// read-modify-write critical section across processes on one host;
// inside the lock the registry file is re-read fresh, the burn is
// checked/recorded, and the file is replaced atomically
// (tmp+fsync+rename+dir-fsync, 0600). Conflict = already burned =
// refuse. Lock timeout / corrupt file / write failure all throw —
// callers fail closed and never sign on an unrecorded burn.
//
// Honest limits: one host / shared filesystem with atomic O_EXCL and
// rename (local disk; NFS lock semantics vary — do not share over
// NFS). Multi-host signers need a transactional store (the Postgres
// guard pattern) behind the same {has, burn} interface. A stale lock
// from a crashed holder is broken only after `staleLockMs` and only
// if its mtime is unchanged on re-check; a live holder that exceeds
// `lockTimeoutMs` makes contenders throw fail-closed instead.
//
// Fase 4 (durable signing authorization): the burn list above records
// only that an envelope is spent — it cannot prove an authorization
// was ever issued, by whom, for which transaction fingerprint, or
// until when. FileSigningAuthorizationRegistry (below) is that
// missing state: issued authorizations are registered durably
// (single-use nonce + per-step tx fingerprint + network + expiry +
// authorizer), and consumption is an atomic check-and-mark under the
// same cross-process lock, so exactly one process can consume a
// nonce/fingerprint pair and every replay — same nonce, or the same
// fingerprint under a fresh nonce — is refused from durable state,
// not from one process's memory. Signature verification of the
// presented authorization stays in src/signing-gate.mjs; this
// registry is the replay/state half and deliberately does not trust
// a record alone (consume re-checks digest/network/expiry/fingerprint
// against the presented authorization inside the lock).
import {
  existsSync, fsyncSync, mkdirSync, openSync, closeSync, readFileSync,
  renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { brandCapability } from './capability.mjs';

export function atomicWriteJson(file, doc) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(doc, null, 2));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  renameSync(tmp, file);
  try { // fsync the directory so the rename itself is durable
    const dfd = openSync(dirname(file), 'r');
    try { fsyncSync(dfd); } finally { closeSync(dfd); }
  } catch { /* best-effort on filesystems that refuse dir fsync */ }
}

const sleepSync = ms => {
  // Synchronous sleep for the lock spin; Atomics.wait is available on
  // the main thread in Node (unlike browsers).
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * Run `fn` holding the cross-process lock for `file`. Throws
 * fail-closed on lock timeout; always releases (only our own lock:
 * the lockfile carries a random token checked before unlink).
 */
export function withFileLockSync(file, fn, {
  lockTimeoutMs = 5000, staleLockMs = 30000, pollMs = 10,
} = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const lockFile = `${file}.lock`;
  const token = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + lockTimeoutMs;
  for (;;) {
    try {
      const fd = openSync(lockFile, 'wx', 0o600);
      try { writeFileSync(fd, token); fsyncSync(fd); }
      finally { closeSync(fd); }
      break;
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
      // Break a stale lock (crashed holder) only when its mtime is
      // old AND stable across a re-check, so a live holder refreshing
      // it is never preempted.
      try {
        const st1 = statSync(lockFile);
        if (Date.now() - st1.mtimeMs > staleLockMs) {
          sleepSync(pollMs);
          const st2 = statSync(lockFile);
          if (st2.mtimeMs === st1.mtimeMs && st2.ino === st1.ino) {
            unlinkSync(lockFile);
            continue;
          }
        }
      } catch (e2) {
        if (e2?.code === 'ENOENT') continue; // holder released; retry
        throw e2;
      }
      if (Date.now() >= deadline)
        throw new Error(`shared registry lock timeout (fail-closed): ${lockFile} held by another process; refusing to proceed unserialized`);
      sleepSync(pollMs);
    }
  }
  try {
    return fn();
  } finally {
    try {
      if (readFileSync(lockFile, 'utf8') === token) unlinkSync(lockFile);
    } catch { /* already gone/replaced: nothing of ours to release */ }
  }
}

const BURN_FORMAT = 'stellar-praesidium/signing-burn-registry/v1';

function readBurnFile(file, { mustExist = false } = {}) {
  // A registry file deleted after startup must be DETECTED, never
  // silently reset to empty (that would resurrect every burned
  // envelope). Only the constructor may see a missing file (create).
  if (!existsSync(file)) {
    if (mustExist) throw new Error(
      `signing burn registry file missing (deleted after startup? fail-closed): ${file}`);
    return [];
  }
  let doc;
  try { doc = JSON.parse(readFileSync(file, 'utf8')); }
  catch { throw new Error(`signing burn registry unreadable (fail-closed): ${file}`); }
  if (doc?.format !== BURN_FORMAT || !Array.isArray(doc.burned)
      || doc.burned.some(k => typeof k !== 'string' || !k))
    throw new Error('signing burn registry malformed (fail-closed)');
  return doc.burned;
}

/**
 * File-backed, cross-process signing-burn registry. Interface used by
 * consumeSigningAuthorization: burn(key) -> true if this call burned
 * it, false if it was already burned (conflict: refuse). has(key)
 * re-reads the file so burns by other processes are visible.
 * Keys are opaque strings (signing-gate uses
 * `${networkPassphrase}|${xdrHash}`; approval nonces use their own
 * registry file/format — the two are deliberately not merged, so a
 * signing burn can never masquerade as an approval burn).
 */
export class FileSigningBurnRegistry {
  constructor({ file, lockTimeoutMs, staleLockMs } = {}) {
    if (!file) throw new TypeError('FileSigningBurnRegistry requires a file path');
    this.file = file;
    // Single-host file: persistent, NOT multi-host shared.
    brandCapability(this, { persistent: true, durable: true,
      scope: 'single-host-file' });
    this.lockOpts = { lockTimeoutMs, staleLockMs };
    // Validate/create eagerly so corruption surfaces at startup,
    // not at signing time.
    withFileLockSync(file, () => {
      const burned = readBurnFile(file);
      if (!existsSync(file))
        atomicWriteJson(file, { format: BURN_FORMAT, burned });
    }, this.lockOpts);
  }
  has(key) {
    if (typeof key !== 'string' || !key) return false;
    return readBurnFile(this.file, { mustExist: true }).includes(key);
  }
  /** Atomically burn `key` across processes. False = already burned. */
  burn(key) {
    if (typeof key !== 'string' || !key)
      throw new TypeError('burn(key) requires a non-empty string key');
    return withFileLockSync(this.file, () => {
      const burned = readBurnFile(this.file, { mustExist: true }); // fresh, under lock
      if (burned.includes(key)) return false;
      burned.push(key);
      atomicWriteJson(this.file, { format: BURN_FORMAT, burned });
      return true;
    }, this.lockOpts);
  }
  export() { return readBurnFile(this.file, { mustExist: true }); }
}

/** In-memory burn registry with the same interface (single process;
 *  the default in-process Set behaviour, made explicit/injectable). */
export class MemorySigningBurnRegistry {
  constructor(keys = []) { this.burned = new Set(keys);
    brandCapability(this, { scope: 'in-process-memory' }); }
  has(key) { return this.burned.has(key); }
  burn(key) {
    if (typeof key !== 'string' || !key)
      throw new TypeError('burn(key) requires a non-empty string key');
    if (this.burned.has(key)) return false;
    this.burned.add(key);
    return true;
  }
  export() { return [...this.burned]; }
}

// ---------------------------------------------------------------------
// Durable signing-authorization registry (Fase 4)
// ---------------------------------------------------------------------

const AUTH_FORMAT = 'stellar-praesidium/signing-authorization-registry/v1';
const HEX64_RE = /^[0-9a-f]{64}$/;

function validateAuthorizationRecord(rec) {
  const bad = why => { throw new TypeError(
    `signing authorization record malformed (fail-closed): ${why}`); };
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) bad('not an object');
  if (!HEX64_RE.test(rec.nonce ?? '')) bad('nonce must be 64 hex chars');
  if (!HEX64_RE.test(rec.digest ?? '')) bad('digest must be 64 hex chars');
  if (typeof rec.networkPassphrase !== 'string' || !rec.networkPassphrase)
    bad('networkPassphrase is required (network binding)');
  if (typeof rec.authorizerId !== 'string' || !rec.authorizerId)
    bad('authorizerId is required (durable authorizations are attributed)');
  if (!Number.isFinite(rec.issuedAtMs) || !Number.isFinite(rec.expiresAtMs)
      || rec.expiresAtMs <= rec.issuedAtMs)
    bad('expiresAtMs must be after issuedAtMs (authorizations must expire)');
  if (!Array.isArray(rec.steps) || rec.steps.length === 0)
    bad('at least one bound step is required');
  const seenFp = new Set();
  for (const s of rec.steps) {
    if (!s || !HEX64_RE.test(s.txFingerprint ?? '')
        || !HEX64_RE.test(s.xdrHash ?? '') || !HEX64_RE.test(s.txHash ?? ''))
      bad('every step needs txFingerprint, xdrHash and txHash (64 hex)');
    if (seenFp.has(s.txFingerprint)) bad('duplicate txFingerprint in one authorization');
    seenFp.add(s.txFingerprint);
  }
  if (rec.reservationIds != null && !Array.isArray(rec.reservationIds))
    bad('reservationIds must be an array');
  return {
    id: typeof rec.id === 'string' ? rec.id : null,
    nonce: rec.nonce, digest: rec.digest,
    authorizerId: rec.authorizerId,
    networkPassphrase: rec.networkPassphrase,
    issuedAtMs: rec.issuedAtMs, expiresAtMs: rec.expiresAtMs,
    reservationIds: [...(rec.reservationIds ?? [])],
    steps: rec.steps.map(s => ({
      step: s.step ?? null, signer: s.signer ?? null,
      sequenceUsed: s.sequenceUsed ?? null,
      envelopeSequence: s.envelopeSequence ?? null,
      txHash: s.txHash, xdrHash: s.xdrHash,
      txFingerprint: s.txFingerprint,
      feeStroops: s.feeStroops ?? null, operations: s.operations ?? null,
    })),
    status: 'pending', consumed: [], revokedAtMs: null, revokeReason: null,
  };
}

function validateStoredAuthorization(rec) {
  // Stored records must additionally carry coherent lifecycle state;
  // anything else is corruption/tampering and fails closed on read,
  // never silently treated as "not registered, proceed".
  const base = validateAuthorizationRecord(rec);
  if (!['pending', 'revoked'].includes(rec.status)
      || !Array.isArray(rec.consumed)
      || rec.consumed.some(c => !c || !HEX64_RE.test(c.txFingerprint ?? '')
          || !Number.isFinite(c.consumedAtMs)))
    throw new Error('signing authorization registry malformed (fail-closed)');
  const fps = new Set(base.steps.map(s => s.txFingerprint));
  if (rec.consumed.some(c => !fps.has(c.txFingerprint)))
    throw new Error('signing authorization registry malformed (fail-closed): consumed fingerprint not in steps');
  return { ...base, status: rec.status,
    consumed: rec.consumed.map(c => ({ ...c })),
    revokedAtMs: rec.revokedAtMs ?? null,
    revokeReason: rec.revokeReason ?? null };
}

function readAuthorizationFile(file, { mustExist = false } = {}) {
  if (!existsSync(file)) {
    if (mustExist) throw new Error(
      `signing authorization registry file missing (deleted after startup? fail-closed): ${file}`);
    return [];
  }
  let doc;
  try { doc = JSON.parse(readFileSync(file, 'utf8')); }
  catch { throw new Error(`signing authorization registry unreadable (fail-closed): ${file}`); }
  if (doc?.format !== AUTH_FORMAT || !Array.isArray(doc.authorizations))
    throw new Error('signing authorization registry malformed (fail-closed)');
  const records = doc.authorizations.map(validateStoredAuthorization);
  const nonces = new Set();
  for (const r of records) {
    if (nonces.has(r.nonce))
      throw new Error('signing authorization registry malformed (fail-closed): duplicate nonce');
    nonces.add(r.nonce);
  }
  return records;
}

// Core transitions over a records array. Pure apart from mutating the
// array handed in; the file registry runs them on a fresh read under
// the cross-process lock and persists before returning, the memory
// registry runs them on its own array. One implementation, so the
// two can never drift on replay semantics.
function registerIn(records, record, nowMs) {
  if (!Number.isFinite(nowMs))
    throw new TypeError('register requires a finite nowMs (fail-closed)');
  const rec = validateAuthorizationRecord(record);
  if (records.some(r => r.nonce === rec.nonce))
    return { ok: false, reason: 'DUPLICATE_NONCE',
      detail: 'this authorization nonce is already registered; nonces are single-use and never re-issued' };
  for (const step of rec.steps) {
    for (const other of records) {
      if (!other.steps.some(s => s.txFingerprint === step.txFingerprint)) continue;
      if (other.consumed.some(c => c.txFingerprint === step.txFingerprint))
        return { ok: false, reason: 'FINGERPRINT_ALREADY_CONSUMED',
          detail: 'this exact transaction fingerprint was already consumed for signing; duplicate signing refused' };
      // A live pending authorization for the same envelope blocks a
      // second one (two nonces for one envelope is a race waiting to
      // happen). Expired or revoked authorizations never signed
      // anything, so they do not block a fresh authorization.
      if (other.status === 'pending' && other.expiresAtMs > nowMs)
        return { ok: false, reason: 'FINGERPRINT_ALREADY_AUTHORIZED',
          detail: 'a live authorization already exists for this transaction fingerprint; consume, revoke, or let it expire first' };
    }
  }
  records.push(rec);
  return { ok: true, record: structuredClone(rec) };
}

function consumeIn(records, { nonce, txFingerprint, xdrHash = null,
    networkPassphrase = null, digest = null, nowMs = Date.now() } = {}) {
  const refuse = (reason, detail) => ({ ok: false, reason, detail });
  if (!Number.isFinite(nowMs))
    return refuse('MALFORMED_CONSUMPTION', 'a finite nowMs is required (expiry cannot be checked against NaN)');
  if (!HEX64_RE.test(nonce ?? '') || !HEX64_RE.test(txFingerprint ?? ''))
    return refuse('MALFORMED_CONSUMPTION', 'nonce and txFingerprint (64 hex) are required');
  const rec = records.find(r => r.nonce === nonce);
  if (!rec) return refuse('AUTHORIZATION_NOT_REGISTERED',
    'no durable authorization with this nonce; a presented token alone never authorizes signing');
  if (digest != null && digest !== rec.digest)
    return refuse('AUTHORIZATION_RECORD_MISMATCH',
      'presented authorization digest does not match the registered record');
  if (networkPassphrase != null && networkPassphrase !== rec.networkPassphrase)
    return refuse('NETWORK_MISMATCH',
      `authorization is bound to network "${rec.networkPassphrase}", not "${networkPassphrase}"`);
  if (rec.status === 'revoked')
    return refuse('AUTHORIZATION_REVOKED',
      'this authorization was revoked before consumption; re-run the gate for a fresh authorization');
  if (rec.issuedAtMs > nowMs + 60_000)
    return refuse('AUTHORIZATION_NOT_YET_VALID',
      'this authorization was issued in the future beyond clock skew; refusing');
  if (nowMs > rec.expiresAtMs)
    return refuse('AUTHORIZATION_EXPIRED',
      'this authorization has expired; re-run the gate for a fresh authorization (expiry does not burn the envelope)');
  const step = rec.steps.find(s => s.txFingerprint === txFingerprint);
  if (!step) return refuse('FINGERPRINT_NOT_AUTHORIZED',
    'this transaction fingerprint is not one of the steps this authorization binds');
  if (xdrHash != null && xdrHash !== step.xdrHash)
    return refuse('AUTHORIZATION_RECORD_MISMATCH',
      'presented envelope hash does not match the registered step');
  // Replay defence is fingerprint-global, not nonce-local: the same
  // envelope consumed under any authorization can never be consumed
  // again, even if a fresh nonce was somehow registered for it.
  for (const other of records)
    if (other.consumed.some(c => c.txFingerprint === txFingerprint))
      return refuse('FINGERPRINT_ALREADY_CONSUMED',
        'duplicate signing refused: this exact transaction fingerprint was already consumed (replay)');
  rec.consumed.push({ txFingerprint, xdrHash: step.xdrHash, consumedAtMs: nowMs });
  return { ok: true, record: structuredClone(rec), step: { ...step } };
}

function revokeIn(records, nonce, { revokedAtMs = Date.now(), reason = null } = {}) {
  if (!Number.isFinite(revokedAtMs))
    throw new TypeError('revoke requires a finite revokedAtMs (fail-closed)');
  const rec = records.find(r => r.nonce === nonce);
  if (!rec) return { ok: false, reason: 'AUTHORIZATION_NOT_REGISTERED' };
  if (rec.status === 'revoked') return { ok: false, reason: 'AUTHORIZATION_REVOKED' };
  // Revocation kills every unconsumed step; steps already consumed
  // stay consumed (history is never rewritten to un-burn an envelope).
  rec.status = 'revoked';
  rec.revokedAtMs = revokedAtMs;
  rec.revokeReason = reason;
  return { ok: true, record: structuredClone(rec) };
}

function pruneIn(records, nowMs) {
  if (!Number.isFinite(nowMs))
    throw new TypeError('pruneExpired requires a finite nowMs (fail-closed)');
  // Only expired, never-consumed records may be pruned. A record with
  // any consumption is replay evidence and is retained indefinitely:
  // pruning it would let the same envelope be re-authorized and
  // re-signed once the authorization window passed, while the
  // envelope's own timebounds may still be live.
  const kept = records.filter(r =>
    !(r.consumed.length === 0 && r.expiresAtMs <= nowMs));
  return { kept, pruned: records.length - kept.length };
}

/**
 * File-backed, cross-process durable signing-authorization registry.
 * register(record, {nowMs}) / consume({nonce, txFingerprint, ...}) /
 * revoke(nonce, ...) are each one locked read-modify-write with an
 * atomic replace before returning, so concurrent processes see
 * exactly one winner. Conflicts return {ok:false, reason, detail};
 * lock timeout / corrupt file / malformed record throw — callers
 * fail closed and never sign on unrecorded state.
 */
export class FileSigningAuthorizationRegistry {
  constructor({ file, lockTimeoutMs, staleLockMs } = {}) {
    if (!file) throw new TypeError('FileSigningAuthorizationRegistry requires a file path');
    this.file = file;
    brandCapability(this, { persistent: true, durable: true,
      scope: 'single-host-file' });
    this.lockOpts = { lockTimeoutMs, staleLockMs };
    withFileLockSync(file, () => {
      const records = readAuthorizationFile(file);
      if (!existsSync(file))
        atomicWriteJson(file, { format: AUTH_FORMAT, authorizations: records });
    }, this.lockOpts);
  }
  #mutate(fn) {
    return withFileLockSync(this.file, () => {
      const records = readAuthorizationFile(this.file, { mustExist: true }); // fresh, under lock
      const result = fn(records);
      if (result.ok) atomicWriteJson(this.file,
        { format: AUTH_FORMAT, authorizations: records });
      return result;
    }, this.lockOpts);
  }
  register(record, { nowMs = Date.now() } = {}) {
    return this.#mutate(records => registerIn(records, record, nowMs));
  }
  consume(args = {}) { return this.#mutate(records => consumeIn(records, args)); }
  revoke(nonce, opts = {}) {
    return this.#mutate(records => revokeIn(records, nonce, opts));
  }
  pruneExpired({ nowMs = Date.now() } = {}) {
    return withFileLockSync(this.file, () => {
      const records = readAuthorizationFile(this.file, { mustExist: true });
      const { kept, pruned } = pruneIn(records, nowMs);
      if (pruned) atomicWriteJson(this.file,
        { format: AUTH_FORMAT, authorizations: kept });
      return { ok: true, pruned, retained: kept.length };
    }, this.lockOpts);
  }
  get(nonce) {
    return readAuthorizationFile(this.file, { mustExist: true }).find(r => r.nonce === nonce) ?? null;
  }
  has(nonce) { return this.get(nonce) != null; }
  export() { return readAuthorizationFile(this.file, { mustExist: true }); }
}

/** In-memory authorization registry, same transitions/interface
 *  (single process; tests and explicit single-signer deployments). */
export class MemorySigningAuthorizationRegistry {
  constructor(records = []) {
    this.records = records.map(validateStoredAuthorization);
    brandCapability(this, { scope: 'in-process-memory' });
  }
  register(record, { nowMs = Date.now() } = {}) {
    return registerIn(this.records, record, nowMs);
  }
  consume(args = {}) { return consumeIn(this.records, args); }
  revoke(nonce, opts = {}) { return revokeIn(this.records, nonce, opts); }
  pruneExpired({ nowMs = Date.now() } = {}) {
    const { kept, pruned } = pruneIn(this.records, nowMs);
    this.records = kept;
    return { ok: true, pruned, retained: kept.length };
  }
  get(nonce) {
    const rec = this.records.find(r => r.nonce === nonce);
    return rec ? structuredClone(rec) : null;
  }
  has(nonce) { return this.records.some(r => r.nonce === nonce); }
  export() { return structuredClone(this.records); }
}

/** Pure transitions shared by file/memory/PostgreSQL authorization
 *  registries so replay semantics can never drift between backends. */
export const signingAuthorizationTransitions = {
  registerIn, consumeIn, revokeIn, pruneIn,
  validateAuthorizationRecord, validateStoredAuthorization,
};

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
import {
  existsSync, fsyncSync, mkdirSync, openSync, closeSync, readFileSync,
  renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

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

function readBurnFile(file) {
  if (!existsSync(file)) return [];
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
    return readBurnFile(this.file).includes(key);
  }
  /** Atomically burn `key` across processes. False = already burned. */
  burn(key) {
    if (typeof key !== 'string' || !key)
      throw new TypeError('burn(key) requires a non-empty string key');
    return withFileLockSync(this.file, () => {
      const burned = readBurnFile(this.file); // fresh, under lock
      if (burned.includes(key)) return false;
      burned.push(key);
      atomicWriteJson(this.file, { format: BURN_FORMAT, burned });
      return true;
    }, this.lockOpts);
  }
  export() { return readBurnFile(this.file); }
}

/** In-memory burn registry with the same interface (single process;
 *  the default in-process Set behaviour, made explicit/injectable). */
export class MemorySigningBurnRegistry {
  constructor(keys = []) { this.burned = new Set(keys); }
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

// Hash-chained evidence log (Aegis Verify): canonical JSON, SHA-256 chain.
// Tamper / reorder / truncate / replay / missing-entry all detectable by a
// standalone verifier with no trust in the app. Genesis prev = 64 zeros.
import { sha256Hex as pureSha256Hex } from './sha256.mjs';
export const GENESIS_HASH = '0'.repeat(64);
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}
export const sha256Hex = pureSha256Hex;
export function chainEntryHash(entry) {
  const { hash, ...rest } = entry;
  return sha256Hex('stellar-aegis/chain/v1\n' + canonicalJson(rest));
}
export function appendEntry(chain, { type, payload, atMs = Date.now(), expiresAtMs = null }) {
  if (!Number.isFinite(atMs))
    throw new TypeError('appendEntry requires a finite atMs (fail-closed)');
  if (expiresAtMs != null && !Number.isFinite(expiresAtMs))
    throw new TypeError('appendEntry expiresAtMs must be finite or null (fail-closed)');
  const prev = chain.length ? chain[chain.length - 1] : null;
  const entry = { index: chain.length, prevHash: prev ? prev.hash : GENESIS_HASH,
    type, payload, atMs, expiresAtMs };
  entry.hash = chainEntryHash(entry);
  return [...chain, entry];
}
export function verifyChain(chain, { nowMs = Date.now(), expectedHead = null, expectedLength = null } = {}) {
  const errors = [];
  if (!Number.isFinite(nowMs)) errors.push('malformed clock: finite nowMs required');
  if (expectedLength != null
      && (!Number.isSafeInteger(expectedLength) || expectedLength < 0))
    errors.push('malformed expectedLength');
  if (!Array.isArray(chain)) return { ok: false, errors: ['chain is not an array'] };
  const seen = new Set();
  chain.forEach((e, i) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      errors.push(`entry ${i}: not an object (malformed)`);
      return;
    }
    if (e.index !== i) errors.push(`entry ${i}: index ${e.index} (missing/reordered)`);
    const prev = i === 0 ? null : chain[i - 1];
    const wantPrev = i === 0 ? GENESIS_HASH
      : (prev && typeof prev === 'object' ? prev.hash : undefined);
    if (e.prevHash !== wantPrev) errors.push(`entry ${i}: prevHash mismatch (fork/reorder/truncate)`);
    if (e.hash !== chainEntryHash(e)) errors.push(`entry ${i}: hash mismatch (tampered)`);
    if (seen.has(e.hash)) errors.push(`entry ${i}: replayed hash`);
    seen.add(e.hash);
    if (e.expiresAtMs != null && !Number.isFinite(e.expiresAtMs))
      errors.push(`entry ${i}: expiresAtMs malformed`);
    else if (e.expiresAtMs != null && e.expiresAtMs < nowMs) errors.push(`entry ${i}: evidence expired`);
    if (!Number.isFinite(e.atMs)) errors.push(`entry ${i}: atMs malformed`);
    if (i > 0 && prev && typeof prev === 'object' && e.atMs < prev.atMs)
      errors.push(`entry ${i}: timestamp goes backwards`);
  });
  if (expectedLength != null && chain.length !== expectedLength)
    errors.push(`length ${chain.length} != expected ${expectedLength} (truncated/extended)`);
  const last = chain.length ? chain[chain.length - 1] : null;
  const head = last && typeof last === 'object' ? last.hash : GENESIS_HASH;
  if (expectedHead && head !== expectedHead) errors.push('head hash != expected published head');
  return { ok: errors.length === 0, errors, length: chain.length, head };
}
export function exportChain(chain) {
  return JSON.stringify({ format: 'stellar-aegis/chain/v1', exportedAtMs: Date.now(),
    length: chain.length, head: chain.length ? chain[chain.length - 1].hash : GENESIS_HASH, chain }, null, 2);
}
export function importAndVerifyChain(json, opts = {}) {
  let doc; try { doc = JSON.parse(json); } catch { return { ok: false, errors: ['invalid JSON'] }; }
  if (!doc || typeof doc !== 'object')
    return { ok: false, errors: ['chain document is not an object'] };
  const inner = doc.chain && !Array.isArray(doc.chain) ? doc.chain : doc;
  const chain = inner.chain || inner;
  if (Array.isArray(chain) && !chain.length)
    return { ok: false, errors: ['empty chain (missing evidence)'],
      length: 0, head: GENESIS_HASH };
  return verifyChain(chain, { expectedHead: opts.expectedHead ?? inner.head ?? doc.head ?? null,
    expectedLength: opts.expectedLength ?? inner.length ?? doc.length ?? null, nowMs: opts.nowMs });
}

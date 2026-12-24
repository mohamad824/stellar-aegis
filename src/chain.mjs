// Hash-chained evidence log (Aegis Verify): canonical JSON, SHA-256 chain.
// Tamper / reorder / truncate / replay / missing-entry all detectable by a
// standalone verifier with no trust in the app. Genesis prev = 64 zeros.
import { createHash } from 'node:crypto';
export const GENESIS_HASH = '0'.repeat(64);
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}
export const sha256Hex = s => createHash('sha256').update(s, 'utf8').digest('hex');
export function chainEntryHash(entry) {
  const { hash, ...rest } = entry;
  return sha256Hex('stellar-aegis/chain/v1\n' + canonicalJson(rest));
}
export function appendEntry(chain, { type, payload, atMs = Date.now(), expiresAtMs = null }) {
  const prev = chain.length ? chain[chain.length - 1] : null;
  const entry = { index: chain.length, prevHash: prev ? prev.hash : GENESIS_HASH,
    type, payload, atMs, expiresAtMs };
  entry.hash = chainEntryHash(entry);
  return [...chain, entry];
}
export function verifyChain(chain, { nowMs = Date.now(), expectedHead = null, expectedLength = null } = {}) {
  const errors = [];
  if (!Array.isArray(chain)) return { ok: false, errors: ['chain is not an array'] };
  const seen = new Set();
  chain.forEach((e, i) => {
    if (e.index !== i) errors.push(`entry ${i}: index ${e.index} (missing/reordered)`);
    const wantPrev = i === 0 ? GENESIS_HASH : chain[i - 1].hash;
    if (e.prevHash !== wantPrev) errors.push(`entry ${i}: prevHash mismatch (fork/reorder/truncate)`);
    if (e.hash !== chainEntryHash(e)) errors.push(`entry ${i}: hash mismatch (tampered)`);
    if (seen.has(e.hash)) errors.push(`entry ${i}: replayed hash`);
    seen.add(e.hash);
    if (e.expiresAtMs != null && e.expiresAtMs < nowMs) errors.push(`entry ${i}: evidence expired`);
    if (i > 0 && e.atMs < chain[i - 1].atMs) errors.push(`entry ${i}: timestamp goes backwards`);
  });
  if (expectedLength != null && chain.length !== expectedLength)
    errors.push(`length ${chain.length} != expected ${expectedLength} (truncated/extended)`);
  const head = chain.length ? chain[chain.length - 1].hash : GENESIS_HASH;
  if (expectedHead && head !== expectedHead) errors.push('head hash != expected published head');
  return { ok: errors.length === 0, errors, length: chain.length, head };
}
export function exportChain(chain) {
  return JSON.stringify({ format: 'stellar-aegis/chain/v1', exportedAtMs: Date.now(),
    length: chain.length, head: chain.length ? chain[chain.length - 1].hash : GENESIS_HASH, chain }, null, 2);
}
export function importAndVerifyChain(json, opts = {}) {
  let doc; try { doc = JSON.parse(json); } catch { return { ok: false, errors: ['invalid JSON'] }; }
  const inner = doc.chain && !Array.isArray(doc.chain) ? doc.chain : doc;
  const chain = inner.chain || inner;
  return verifyChain(chain, { expectedHead: opts.expectedHead ?? inner.head ?? doc.head ?? null,
    expectedLength: opts.expectedLength ?? inner.length ?? doc.length ?? null, nowMs: opts.nowMs });
}

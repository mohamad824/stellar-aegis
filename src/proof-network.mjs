// Feature C — Proof Network: Merkle-batched, replay-resistant,
// offline-verifiable proofs over arbitrary JSON evidence payloads
// (payment receipts, Sentinel verdict records, chain heads, ...).
//
// Model: evidence payloads are batched under an explicit (network,
// batchId). Each leaf binds its payload digest, subject id, position,
// network, and batch into a proof id and a leaf hash; leaves form a
// domain-separated SHA-256 Merkle tree; the published batch root is a
// commitment over the tree root plus batch metadata (leaf count,
// padding, creation time, previous batch root, duplicate policy).
// Anyone holding a single proof bundle + the published batch root can
// verify inclusion offline — no network, no trust in the exporter.
//
// Replay resistance, by construction + registry:
//   * A proof id is derived from (network, batchId, index, subjectId,
//     payloadDigest): transplanting a proof to another network, batch,
//     position, or payload changes the id and breaks verification.
//   * ProofNetworkRegistry remembers presented proof ids and batch
//     roots: re-presenting the same proof is REPLAY, reusing a batch id
//     with a different root is CONFLICT. Registry state exports/imports
//     as digest-bound JSON for offline continuity.
//   * Batches can chain via previousBatchRoot, so a dropped or forked
//     batch breaks the chain a verifier expects.
//
// Honest limits (same stance as chain.mjs / verifier.mjs): hashes are
// tamper-evidence, not authentication. A batch root proves inclusion
// only if the root itself reached the verifier through a trusted
// channel (published/anchored); this module never claims otherwise.
// Pure JS, deterministic: identical items + metadata -> identical
// roots and proof ids, in Node and in the browser. No Date.now().
import { sha256Hex } from './sha256.mjs';
import { canonicalJson } from './chain.mjs';

export const PROOF_BATCH_FORMAT = 'stellar-aegis/proof-network/batch/v1';
export const PROOF_FORMAT = 'stellar-aegis/proof-network/proof/v1';
export const PROOF_REGISTRY_FORMAT = 'stellar-aegis/proof-network/registry/v1';
export const PROOF_STATUSES = Object.freeze(
  ['VERIFIED', 'INVALID', 'UNKNOWN', 'REPLAY', 'CONFLICT']);

const DOMAIN = 'stellar-aegis/proof-network';
const EMPTY_LEAF_HASH = sha256Hex(`${DOMAIN}/empty-leaf/v1`);
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_PAYLOAD_DEPTH = 32;
const MAX_PAYLOAD_NODES = 100000;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const fail = (status, errors, extra = {}) =>
  ({ ok: false, status, errors: Array.isArray(errors) ? errors : [errors], ...extra });

// Payloads must be exact JSON values: canonicalization is only meaningful
// (and collision-free) over that domain. undefined/functions/BigInt/
// symbols, non-finite numbers, -0 (collides with 0 in JSON), class
// instances, cycles, and oversized structures are rejected, never coerced.
export function validateProofPayload(payload) {
  let nodes = 0;
  const seen = new Set();
  const walk = (v, depth, path) => {
    if (++nodes > MAX_PAYLOAD_NODES) return `payload exceeds ${MAX_PAYLOAD_NODES} nodes`;
    if (depth > MAX_PAYLOAD_DEPTH) return `payload nesting exceeds ${MAX_PAYLOAD_DEPTH} at ${path}`;
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return null;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return `non-finite number at ${path}`;
      if (Object.is(v, -0)) return `-0 at ${path} is not distinguishable from 0 in JSON; use 0 or a string`;
      return null;
    }
    if (Array.isArray(v)) {
      if (seen.has(v)) return `circular reference at ${path}`;
      seen.add(v);
      for (let i = 0; i < v.length; i++) {
        const err = walk(v[i], depth + 1, `${path}[${i}]`);
        if (err) return err;
      }
      seen.delete(v);
      return null;
    }
    if (isObj(v)) {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null)
        return `non-plain object at ${path}; payloads must be plain JSON values`;
      if (seen.has(v)) return `circular reference at ${path}`;
      seen.add(v);
      for (const [k, val] of Object.entries(v)) {
        if (val === undefined) return `undefined value at ${path}.${k} would vanish in JSON`;
        const err = walk(val, depth + 1, `${path}.${k}`);
        if (err) return err;
      }
      seen.delete(v);
      return null;
    }
    return `unsupported type ${typeof v} at ${path}; payloads must be JSON values (amounts as strings)`;
  };
  const error = walk(payload, 0, '$');
  return error ? { ok: false, errors: [error] } : { ok: true, errors: [] };
}

// Domain-separated digest of a payload. Key order does not matter
// (canonical JSON); string bytes are hashed exactly as given (no Unicode
// normalization — evidence is byte-exact).
export function payloadDigest(payload) {
  const v = validateProofPayload(payload);
  if (!v.ok) return null;
  return sha256Hex(`${DOMAIN}/payload/v1\n` + canonicalJson(payload));
}

// Replay-resistant proof identity: bound to network, batch, position,
// subject, and payload. The same payload in another batch/position is a
// different proof; the same proof presented twice is a replay.
export function proofIdFor({ network, batchId, index, subjectId = null, payloadDigest: digest }) {
  return sha256Hex(`${DOMAIN}/proof-id/v1\n` + canonicalJson(
    { network, batchId, index, subjectId, payloadDigest: digest }));
}
function leafHashFor(leaf) {
  return sha256Hex(`${DOMAIN}/leaf/v1\n` + canonicalJson({
    proofId: leaf.proofId, index: leaf.index, subjectId: leaf.subjectId,
    payloadDigest: leaf.payloadDigest,
  }));
}
const nodeHash = (left, right) => sha256Hex(`${DOMAIN}/node/v1\n${left}\n${right}`);
const paddedCount = n => { let p = 1; while (p < n) p <<= 1; return p; };

// Build all tree levels over leaf hashes, padding with the explicit
// empty-leaf hash to a power of two (never duplicating a real leaf, so
// padding can never be mistaken for evidence).
function buildLevels(leafHashes) {
  const padded = paddedCount(leafHashes.length);
  let level = [...leafHashes];
  while (level.length < padded) level.push(EMPTY_LEAF_HASH);
  const levels = [level];
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(nodeHash(level[i], level[i + 1]));
    levels.push(next);
    level = next;
  }
  return levels;
}
function batchRootFor(meta) {
  return sha256Hex(`${DOMAIN}/batch-root/v1\n` + canonicalJson({
    format: PROOF_BATCH_FORMAT, network: meta.network, batchId: meta.batchId,
    leafCount: meta.leafCount, paddedLeafCount: meta.paddedLeafCount,
    merkleRoot: meta.merkleRoot, createdAtMs: meta.createdAtMs,
    previousBatchRoot: meta.previousBatchRoot,
    allowDuplicatePayloads: meta.allowDuplicatePayloads,
  }));
}

function validateBatchMeta({ batchId, network, createdAtMs, previousBatchRoot }) {
  const errors = [];
  if (typeof batchId !== 'string' || !batchId)
    errors.push('batchId is required (non-empty string); proofs are bound to it');
  if (typeof network !== 'string' || !network)
    errors.push('network is required (e.g. "public"/"testnet"); refusing to default a network');
  if (createdAtMs !== null && createdAtMs !== undefined
      && (!Number.isSafeInteger(createdAtMs) || createdAtMs < 0))
    errors.push('createdAtMs must be a non-negative integer or null');
  if (previousBatchRoot !== null && previousBatchRoot !== undefined
      && !HEX64.test(previousBatchRoot || ''))
    errors.push('previousBatchRoot must be 64 lowercase hex characters or null');
  return errors;
}

/**
 * Build a Merkle batch over evidence items.
 * Item: { subjectId?, payload } | { subjectId?, payloadDigest } | raw payload.
 * Duplicate payloads and duplicate subject ids fail closed by default:
 * one subject/payload silently proving twice is exactly the replay shape
 * this module exists to stop. Pass allowDuplicatePayloads to override
 * (the choice is bound into the batch root).
 * Payloads are not retained unless retainPayloads:true (privacy default);
 * digests and proofs never need them again.
 */
export function buildProofBatch(items, {
  batchId, network, createdAtMs = null, previousBatchRoot = null,
  allowDuplicatePayloads = false, retainPayloads = false, maxLeaves = 100000,
} = {}) {
  const metaErrors = validateBatchMeta({ batchId, network, createdAtMs, previousBatchRoot });
  if (metaErrors.length) return fail('UNKNOWN', metaErrors);
  if (!Number.isSafeInteger(maxLeaves) || maxLeaves < 1)
    return fail('UNKNOWN', 'maxLeaves must be a positive integer');
  if (!Array.isArray(items) || items.length === 0)
    return fail('UNKNOWN', 'items must be a non-empty array; an empty batch proves nothing');
  if (items.length > maxLeaves)
    return fail('UNKNOWN', `${items.length} items exceed maxLeaves=${maxLeaves}; split the batch instead of truncating it`);

  const leaves = [];
  const payloads = retainPayloads ? [] : null;
  const byDigest = new Map(), bySubject = new Map();
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const wrapped = isObj(item)
      && (Object.hasOwn(item, 'payload') || Object.hasOwn(item, 'payloadDigest'));
    const subjectId = wrapped
      ? (item.subjectId ?? item.id ?? null)
      : null;
    if (subjectId !== null && (typeof subjectId !== 'string' || !subjectId))
      return fail('UNKNOWN', `item ${index}: subjectId must be a non-empty string or null`);
    let digest, payload;
    if (wrapped && item.payloadDigest !== undefined && item.payload === undefined) {
      digest = typeof item.payloadDigest === 'string'
        ? item.payloadDigest.toLowerCase() : '';
      if (!HEX64.test(digest))
        return fail('UNKNOWN', `item ${index}: payloadDigest must be 64 hex characters`);
    } else {
      payload = wrapped ? item.payload : item;
      digest = payloadDigest(payload);
      if (digest === null)
        return fail('UNKNOWN',
          `item ${index}: ${validateProofPayload(payload).errors[0]}`);
    }
    if (byDigest.has(digest) && !allowDuplicatePayloads)
      return fail('CONFLICT',
        `items ${byDigest.get(digest)} and ${index} carry the identical payload digest; duplicate evidence in one batch is rejected (allowDuplicatePayloads overrides, bound into the root)`,
        { duplicateIndexes: [byDigest.get(digest), index], payloadDigest: digest });
    if (subjectId !== null && bySubject.has(subjectId)) {
      const prev = bySubject.get(subjectId);
      return fail('CONFLICT',
        `subjectId ${JSON.stringify(subjectId)} appears at items ${prev.index} and ${index}${prev.payloadDigest === digest ? ' with the identical payload' : ' with different payloads'}; one subject gets one proof per batch`,
        { subjectId, duplicateIndexes: [prev.index, index] });
    }
    byDigest.set(digest, index);
    if (subjectId !== null) bySubject.set(subjectId, { index, payloadDigest: digest });
    const proofId = proofIdFor({ network, batchId, index, subjectId, payloadDigest: digest });
    const leaf = { index, subjectId, payloadDigest: digest, proofId };
    leaf.leafHash = leafHashFor(leaf);
    leaves.push(leaf);
    if (payloads) payloads.push(payload === undefined ? null : payload);
  }

  const levels = buildLevels(leaves.map(l => l.leafHash));
  const meta = {
    format: PROOF_BATCH_FORMAT, network, batchId,
    createdAtMs: createdAtMs ?? null, previousBatchRoot: previousBatchRoot ?? null,
    leafCount: leaves.length, paddedLeafCount: paddedCount(leaves.length),
    merkleRoot: levels[levels.length - 1][0],
    allowDuplicatePayloads: Boolean(allowDuplicatePayloads),
  };
  const batch = {
    ok: true, status: 'VERIFIED', ...meta,
    batchRoot: batchRootFor(meta), leaves,
    ...(payloads ? { payloads } : {}),
    // Internal: tree levels for proof extraction. Not exported; an
    // imported batch rebuilds them from the leaves after verification.
    _levels: levels,
  };
  return batch;
}

// Extract the inclusion proof for one leaf. The bundle is self-contained
// for offline verification against the published batch root.
export function getProof(batch, index) {
  if (!isObj(batch) || batch.format !== PROOF_BATCH_FORMAT || !Array.isArray(batch.leaves))
    return fail('UNKNOWN', 'not a proof batch (build or import one first)');
  if (!Number.isInteger(index) || index < 0 || index >= batch.leafCount)
    return fail('UNKNOWN', `index ${JSON.stringify(index)} out of range 0..${batch.leafCount - 1} (padding leaves are never provable)`);
  const levels = batch._levels || buildLevels(batch.leaves.map(l => l.leafHash));
  const steps = [];
  let pos = index;
  for (let level = 0; level < levels.length - 1; level++) {
    const sibling = pos % 2 === 0 ? pos + 1 : pos - 1;
    steps.push({ position: pos % 2 === 0 ? 'right' : 'left',
      hash: levels[level][sibling] });
    pos >>= 1;
  }
  const leaf = batch.leaves[index];
  return {
    ok: true, format: PROOF_FORMAT, network: batch.network, batchId: batch.batchId,
    createdAtMs: batch.createdAtMs, previousBatchRoot: batch.previousBatchRoot,
    allowDuplicatePayloads: batch.allowDuplicatePayloads,
    leafCount: batch.leafCount, paddedLeafCount: batch.paddedLeafCount,
    merkleRoot: batch.merkleRoot, batchRoot: batch.batchRoot,
    index, subjectId: leaf.subjectId, payloadDigest: leaf.payloadDigest,
    proofId: leaf.proofId, leafHash: leaf.leafHash, steps,
  };
}

// Shape errors are UNKNOWN (unassessable); internally contradictory
// claims (position vs index, padding vs leafCount) are INVALID tamper
// evidence, because a well-formed exporter can never produce them.
function checkProofShape(proof) {
  const unknown = error => ({ status: 'UNKNOWN', error });
  const invalid = error => ({ status: 'INVALID', error });
  if (!isObj(proof)) return unknown('proof is not an object');
  if (proof.format !== PROOF_FORMAT) return unknown('proof format not recognized');
  for (const f of ['network', 'batchId'])
    if (typeof proof[f] !== 'string' || !proof[f]) return unknown(`proof.${f} is missing`);
  for (const f of ['merkleRoot', 'batchRoot', 'payloadDigest', 'proofId', 'leafHash'])
    if (!HEX64.test(proof[f] || '')) return unknown(`proof.${f} must be 64 lowercase hex characters`);
  if (proof.previousBatchRoot !== null && proof.previousBatchRoot !== undefined
      && !HEX64.test(proof.previousBatchRoot))
    return unknown('proof.previousBatchRoot must be 64 hex characters or null');
  if (!Number.isSafeInteger(proof.leafCount) || proof.leafCount < 1)
    return unknown('proof.leafCount must be a positive integer');
  if (proof.paddedLeafCount !== paddedCount(proof.leafCount))
    return invalid('proof.paddedLeafCount is not the canonical padding for leafCount');
  if (!Number.isInteger(proof.index) || proof.index < 0 || proof.index >= proof.leafCount)
    return invalid('proof.index out of range for leafCount (padding is not evidence)');
  if (proof.subjectId !== null && proof.subjectId !== undefined
      && (typeof proof.subjectId !== 'string' || !proof.subjectId))
    return unknown('proof.subjectId must be a non-empty string or null');
  if (!Array.isArray(proof.steps)) return unknown('proof.steps must be an array');
  const wantSteps = Math.log2(proof.paddedLeafCount);
  if (proof.steps.length !== wantSteps)
    return invalid(`proof.steps has ${proof.steps.length} steps, expected ${wantSteps} for ${proof.paddedLeafCount} padded leaves`);
  for (let i = 0; i < proof.steps.length; i++) {
    const s = proof.steps[i];
    if (!isObj(s) || !HEX64.test(s.hash || '')
        || (s.position !== 'left' && s.position !== 'right'))
      return unknown(`proof.steps[${i}] is malformed`);
    // Position is fully determined by the index bits: a proof that lies
    // about left/right is claiming a different position in the tree.
    const wantPosition = ((proof.index >> i) & 1) === 0 ? 'right' : 'left';
    if (s.position !== wantPosition)
      return invalid(`proof.steps[${i}].position ${s.position} contradicts index ${proof.index} (expected ${wantPosition})`);
  }
  return null;
}

/**
 * Verify one inclusion proof offline. Pass expectedBatchRoot (the root
 * obtained through a trusted channel) and/or expectedNetwork; without an
 * expected root the proof is only self-consistent, which the result
 * states plainly (anchored:false) instead of implying trust.
 * Optionally pass `payload` to also bind the proof to the actual evidence.
 */
export function verifyProof(proof, { expectedBatchRoot = null, expectedNetwork = null,
    payload = undefined } = {}) {
  const shapeError = checkProofShape(proof);
  if (shapeError) return fail(shapeError.status, shapeError.error);
  const errors = [];
  const subjectId = proof.subjectId ?? null;
  const wantProofId = proofIdFor({ network: proof.network, batchId: proof.batchId,
    index: proof.index, subjectId, payloadDigest: proof.payloadDigest });
  if (wantProofId !== proof.proofId)
    errors.push('proofId does not match network/batchId/index/subjectId/payloadDigest (transplanted or tampered proof)');
  const wantLeaf = leafHashFor({ proofId: proof.proofId, index: proof.index,
    subjectId, payloadDigest: proof.payloadDigest });
  if (wantLeaf !== proof.leafHash)
    errors.push('leafHash does not match the proof fields (tampered leaf)');
  let hash = proof.leafHash;
  for (const step of proof.steps)
    hash = step.position === 'left' ? nodeHash(step.hash, hash) : nodeHash(hash, step.hash);
  if (hash !== proof.merkleRoot)
    errors.push('Merkle path does not recompute the claimed merkleRoot');
  const wantBatchRoot = batchRootFor({
    network: proof.network, batchId: proof.batchId, leafCount: proof.leafCount,
    paddedLeafCount: proof.paddedLeafCount, merkleRoot: proof.merkleRoot,
    createdAtMs: proof.createdAtMs ?? null,
    previousBatchRoot: proof.previousBatchRoot ?? null,
    allowDuplicatePayloads: Boolean(proof.allowDuplicatePayloads),
  });
  if (wantBatchRoot !== proof.batchRoot)
    errors.push('batchRoot does not commit to the claimed batch metadata (tampered metadata)');
  if (expectedBatchRoot !== null && expectedBatchRoot !== proof.batchRoot)
    errors.push('batchRoot does not match the expected published root');
  if (expectedNetwork !== null && expectedNetwork !== proof.network)
    errors.push(`network ${JSON.stringify(proof.network)} != expected ${JSON.stringify(expectedNetwork)}`);
  if (payload !== undefined && payloadDigest(payload) !== proof.payloadDigest)
    errors.push('payload does not hash to the proof payloadDigest');
  if (errors.length)
    return fail('INVALID', errors, { proofId: proof.proofId, batchRoot: proof.batchRoot });
  return { ok: true, status: 'VERIFIED', errors: [], proofId: proof.proofId,
    batchRoot: proof.batchRoot, network: proof.network, batchId: proof.batchId,
    index: proof.index, subjectId, anchored: expectedBatchRoot !== null,
    note: expectedBatchRoot !== null
      ? 'Inclusion verified against the expected published batch root.'
      : 'Proof is self-consistent only; no expected batch root was supplied, so this is not yet anchored trust.' };
}

// Offline export: deterministic JSON (no export timestamp unless the
// caller supplies one). Payloads included only when retained at build
// time and explicitly requested.
export function exportProofBatch(batch, { includePayloads = false, exportedAtMs = null } = {}) {
  if (!isObj(batch) || batch.format !== PROOF_BATCH_FORMAT)
    return fail('UNKNOWN', 'not a proof batch');
  if (includePayloads && !Array.isArray(batch.payloads))
    return fail('UNKNOWN', 'payloads were not retained at build time (retainPayloads:true); export digests only');
  const doc = {
    format: PROOF_BATCH_FORMAT, network: batch.network, batchId: batch.batchId,
    createdAtMs: batch.createdAtMs, previousBatchRoot: batch.previousBatchRoot,
    allowDuplicatePayloads: batch.allowDuplicatePayloads,
    leafCount: batch.leafCount, paddedLeafCount: batch.paddedLeafCount,
    merkleRoot: batch.merkleRoot, batchRoot: batch.batchRoot,
    exportedAtMs,
    leaves: batch.leaves.map((leaf, i) => ({
      index: leaf.index, subjectId: leaf.subjectId,
      payloadDigest: leaf.payloadDigest, proofId: leaf.proofId, leafHash: leaf.leafHash,
      ...(includePayloads ? { payload: batch.payloads[i] } : {}),
    })),
    note: 'Merkle inclusion evidence. Trust requires the batchRoot from a trusted channel; this file alone does not authenticate its exporter.',
  };
  return { ok: true, json: JSON.stringify(doc, null, 2), batchRoot: batch.batchRoot };
}
export function exportProof(proof) {
  const shapeError = checkProofShape(proof);
  if (shapeError) return fail(shapeError.status, shapeError.error);
  return { ok: true, json: JSON.stringify(proof, null, 2), proofId: proof.proofId };
}
export function importAndVerifyProof(json, opts = {}) {
  let doc; try { doc = typeof json === 'string' ? JSON.parse(json) : json; }
  catch { return fail('UNKNOWN', 'proof export is not valid JSON'); }
  const verdict = verifyProof(doc, opts);
  return { ...verdict, proof: verdict.ok ? doc : null };
}

// Import an exported batch and recompute everything: leaf ids/hashes,
// duplicate rules, tree root, batch commitment, count/padding. Any
// tamper, reorder, truncation, or extension fails closed.
export function importAndVerifyProofBatch(json, { expectedBatchRoot = null,
    expectedNetwork = null } = {}) {
  let doc; try { doc = typeof json === 'string' ? JSON.parse(json) : json; }
  catch { return fail('UNKNOWN', 'batch export is not valid JSON'); }
  if (!isObj(doc) || doc.format !== PROOF_BATCH_FORMAT)
    return fail('UNKNOWN', 'batch format not recognized');
  const metaErrors = validateBatchMeta(doc);
  if (metaErrors.length) return fail('UNKNOWN', metaErrors);
  if (!Array.isArray(doc.leaves) || doc.leaves.length === 0)
    return fail('UNKNOWN', 'batch export carries no leaves');
  if (doc.leafCount !== doc.leaves.length)
    return fail('INVALID', `leafCount ${doc.leafCount} != ${doc.leaves.length} leaves present (truncated or extended export)`);
  if (doc.paddedLeafCount !== paddedCount(doc.leafCount))
    return fail('INVALID', 'paddedLeafCount is not the canonical padding for leafCount');
  if (!HEX64.test(doc.merkleRoot || '') || !HEX64.test(doc.batchRoot || ''))
    return fail('UNKNOWN', 'merkleRoot/batchRoot must be 64 lowercase hex characters');

  const errors = [];
  const byDigest = new Map(), bySubject = new Map();
  const leaves = [];
  doc.leaves.forEach((leaf, i) => {
    if (!isObj(leaf)) { errors.push(`leaf ${i} is not an object`); return; }
    if (leaf.index !== i) errors.push(`leaf at position ${i} claims index ${leaf.index} (reordered export)`);
    const subjectId = leaf.subjectId ?? null;
    if (!HEX64.test(leaf.payloadDigest || '') || !HEX64.test(leaf.proofId || '')
        || !HEX64.test(leaf.leafHash || '')) {
      errors.push(`leaf ${i} has malformed digests`); return;
    }
    const wantProofId = proofIdFor({ network: doc.network, batchId: doc.batchId,
      index: i, subjectId, payloadDigest: leaf.payloadDigest });
    if (wantProofId !== leaf.proofId) errors.push(`leaf ${i} proofId mismatch (tampered/transplanted)`);
    if (leafHashFor({ proofId: leaf.proofId, index: i, subjectId,
        payloadDigest: leaf.payloadDigest }) !== leaf.leafHash)
      errors.push(`leaf ${i} leafHash mismatch (tampered leaf)`);
    if (Object.hasOwn(leaf, 'payload')
        && payloadDigest(leaf.payload) !== leaf.payloadDigest)
      errors.push(`leaf ${i} payload does not hash to its payloadDigest`);
    if (byDigest.has(leaf.payloadDigest) && !doc.allowDuplicatePayloads)
      errors.push(`leaves ${byDigest.get(leaf.payloadDigest)} and ${i} duplicate one payload digest`);
    if (subjectId !== null && bySubject.has(subjectId))
      errors.push(`subjectId ${JSON.stringify(subjectId)} appears more than once`);
    byDigest.set(leaf.payloadDigest, i);
    if (subjectId !== null) bySubject.set(subjectId, i);
    leaves.push({ index: i, subjectId, payloadDigest: leaf.payloadDigest,
      proofId: leaf.proofId, leafHash: leaf.leafHash });
  });
  if (errors.length) return fail('INVALID', errors);
  const levels = buildLevels(leaves.map(l => l.leafHash));
  if (levels[levels.length - 1][0] !== doc.merkleRoot)
    return fail('INVALID', 'recomputed Merkle root != exported merkleRoot (tampered leaves)');
  const meta = { network: doc.network, batchId: doc.batchId,
    createdAtMs: doc.createdAtMs ?? null, previousBatchRoot: doc.previousBatchRoot ?? null,
    allowDuplicatePayloads: Boolean(doc.allowDuplicatePayloads),
    leafCount: doc.leafCount, paddedLeafCount: doc.paddedLeafCount,
    merkleRoot: doc.merkleRoot };
  if (batchRootFor(meta) !== doc.batchRoot)
    return fail('INVALID', 'batchRoot does not commit to the exported metadata (tampered metadata)');
  if (expectedBatchRoot !== null && expectedBatchRoot !== doc.batchRoot)
    return fail('INVALID', 'batchRoot does not match the expected published root');
  if (expectedNetwork !== null && expectedNetwork !== doc.network)
    return fail('INVALID', `network ${JSON.stringify(doc.network)} != expected ${JSON.stringify(expectedNetwork)}`);
  return { ok: true, status: 'VERIFIED', errors: [],
    batch: { ok: true, status: 'VERIFIED', format: PROOF_BATCH_FORMAT, ...meta,
      batchRoot: doc.batchRoot, leaves, _levels: levels },
    anchored: expectedBatchRoot !== null };
}

/**
 * Replay registry: remembers batch roots (per network+batchId) and
 * presented proof ids. This is the stateful half of replay resistance —
 * persist it (exportState/importState) wherever proofs are redeemed.
 */
export class ProofNetworkRegistry {
  constructor() {
    this.batches = new Map(); // canonicalJson([network, batchId]) -> {network, batchId, batchRoot}
    // (JSON-tuple keys: a newline inside a batchId cannot forge a collision)
    this.roots = new Set();   // every registered batchRoot (chain checks)
    this.proofs = new Set();  // presented proofIds
  }
  registerBatch(batchOrExport, { expectedNetwork = null } = {}) {
    // Never trust a hand-assembled batch object: round-trip through the
    // exporter/verifier so leaves, roots, and metadata are recomputed.
    let exported = batchOrExport;
    if (isObj(batchOrExport) && batchOrExport.format === PROOF_BATCH_FORMAT
        && Array.isArray(batchOrExport.leaves) && batchOrExport._levels) {
      const out = exportProofBatch(batchOrExport);
      if (!out.ok) return out;
      exported = out.json;
    }
    const imported = importAndVerifyProofBatch(exported, { expectedNetwork });
    if (!imported.ok) return imported;
    const batch = imported.batch;
    if (expectedNetwork !== null && batch.network !== expectedNetwork)
      return fail('INVALID', `network ${JSON.stringify(batch.network)} != expected ${JSON.stringify(expectedNetwork)}`);
    if (batch.previousBatchRoot === batch.batchRoot)
      return fail('INVALID', 'batch claims itself as its previous batch');
    const key = canonicalJson([batch.network, batch.batchId]);
    const existing = this.batches.get(key)?.batchRoot;
    if (existing === batch.batchRoot)
      return fail('REPLAY', `batch ${JSON.stringify(batch.batchId)} on ${batch.network} was already registered with this root`,
        { batchRoot: batch.batchRoot });
    if (existing)
      return fail('CONFLICT', `batch ${JSON.stringify(batch.batchId)} on ${batch.network} is already bound to root ${existing}; refusing a forked root ${batch.batchRoot}`,
        { batchRoot: batch.batchRoot, registeredRoot: existing });
    const warnings = [];
    if (batch.previousBatchRoot && !this.roots.has(batch.previousBatchRoot))
      warnings.push('previousBatchRoot is not a registered root; the chain has a gap or fork before this batch');
    this.batches.set(key, { network: batch.network, batchId: batch.batchId, batchRoot: batch.batchRoot });
    this.roots.add(batch.batchRoot);
    return { ok: true, status: 'VERIFIED', errors: [], warnings,
      batchRoot: batch.batchRoot, network: batch.network, batchId: batch.batchId };
  }
  // Verify a proof and burn its id: the same proof can be redeemed once.
  verifyAndRegisterProof(proof, { expectedBatchRoot = null, expectedNetwork = null,
      payload = undefined, requireRegisteredBatch = false } = {}) {
    const verdict = verifyProof(proof, { expectedBatchRoot, expectedNetwork, payload });
    if (!verdict.ok) return verdict;
    const key = canonicalJson([proof.network, proof.batchId]);
    const registeredRoot = this.batches.get(key)?.batchRoot;
    if (registeredRoot && registeredRoot !== proof.batchRoot)
      return fail('CONFLICT', `proof batch ${JSON.stringify(proof.batchId)} is registered under root ${registeredRoot}, not ${proof.batchRoot}`,
        { proofId: proof.proofId });
    if (!registeredRoot && requireRegisteredBatch)
      return fail('UNKNOWN', `batch ${JSON.stringify(proof.batchId)} on ${proof.network} is not registered; register its root before redeeming proofs`,
        { proofId: proof.proofId });
    if (this.proofs.has(proof.proofId))
      return fail('REPLAY', `proof ${proof.proofId} was already presented; proofs are single-use`,
        { proofId: proof.proofId, batchRoot: proof.batchRoot });
    this.proofs.add(proof.proofId);
    return { ...verdict, registered: true };
  }
  hasProof(proofId) { return this.proofs.has(proofId); }
  hasBatch(network, batchId) { return this.batches.has(canonicalJson([network, batchId])); }
  exportState() {
    const body = { format: PROOF_REGISTRY_FORMAT,
      batches: [...this.batches.values()]
        .sort((a, b) => canonicalJson([a.network, a.batchId])
          .localeCompare(canonicalJson([b.network, b.batchId]))),
      proofIds: [...this.proofs].sort() };
    return JSON.stringify({ ...body,
      digest: sha256Hex(`${DOMAIN}/registry/v1\n` + canonicalJson(body)) }, null, 2);
  }
  static importState(json) {
    let doc; try { doc = typeof json === 'string' ? JSON.parse(json) : json; }
    catch { return fail('UNKNOWN', 'registry state is not valid JSON'); }
    if (!isObj(doc) || doc.format !== PROOF_REGISTRY_FORMAT
        || !Array.isArray(doc.batches) || !Array.isArray(doc.proofIds))
      return fail('UNKNOWN', 'registry state format not recognized');
    const { digest, ...body } = doc;
    if (digest !== sha256Hex(`${DOMAIN}/registry/v1\n` + canonicalJson(body)))
      return fail('INVALID', 'registry state digest mismatch (tampered or truncated)');
    const registry = new ProofNetworkRegistry();
    for (const b of doc.batches) {
      if (!isObj(b) || typeof b.network !== 'string' || typeof b.batchId !== 'string'
          || !HEX64.test(b.batchRoot || ''))
        return fail('INVALID', 'registry state carries a malformed batch entry');
      const key = canonicalJson([b.network, b.batchId]);
      if (registry.batches.has(key))
        return fail('INVALID', `registry state binds batch ${JSON.stringify(b.batchId)} twice`);
      registry.batches.set(key, { network: b.network, batchId: b.batchId, batchRoot: b.batchRoot });
      registry.roots.add(b.batchRoot);
    }
    for (const id of doc.proofIds) {
      if (!HEX64.test(id || '')) return fail('INVALID', 'registry state carries a malformed proof id');
      if (registry.proofs.has(id)) return fail('INVALID', 'registry state lists a proof id twice');
      registry.proofs.add(id);
    }
    return { ok: true, status: 'VERIFIED', errors: [], registry };
  }
}

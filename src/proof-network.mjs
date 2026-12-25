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

// =====================================================================
// Proof Network 2.0 (additive; the v1 API above is unchanged).
//
// A public verification package is one self-contained JSON document a
// third party can verify fully offline — no network, no database, no
// trust in the exporter: the receipts/payloads themselves, their Merkle
// inclusion proofs, the full batch commitment, an anchor reference, and
// (only if a real external signer produced them) Ed25519 signatures.
//
// Honesty rules, enforced in code rather than prose:
//   * The bundle digest is a SHA-256 digest seal, NOT a signature. It is
//     labelled `kind: 'digest-seal-not-a-signature'` everywhere and the
//     verifier never reports it as authentication. Anyone can reseal a
//     fabricated bundle; only a verified signature or an externally
//     anchored batch root/bundle digest adds trust.
//   * Signatures are never fabricated here (Aegis holds no keys). A
//     signature entry is accepted only with algorithm, public key,
//     signature bytes, and the exact digest it claims to sign; the sync
//     verifier reports present-but-unverified signatures as UNKNOWN
//     (fail-closed), and verifyPublicVerificationPackageAsync checks
//     them with WebCrypto Ed25519 where available.
//   * The Soroban anchor reference below is the real, already-deployed
//     testnet anchor. It anchored ONE evidence hash (the TESTNET-
//     EVIDENCE-10 chain head). A new package that merely references the
//     contract is labelled `reference-only-not-this-bundle`; claiming
//     `anchored` for a digest the anchor record does not carry is
//     INVALID. Offline verification cannot read the chain, so even a
//     matching claim is `claimed-anchored-unverified-offline` unless it
//     equals the known anchored hash recorded here.
// =====================================================================

export const PUBLIC_VERIFICATION_PACKAGE_FORMAT =
  'stellar-aegis/proof-network/public-verification-package/v2';

// Deployed 2026-12-25 on Stellar TESTNET (soroban-sdk 30.1.0) (docs/SOROBAN-ANCHOR.md).
// Testnet only; the ephemeral deployer secret was discarded, so this
// instance is frozen at its single anchor. It proves commitment of the
// anchored hash no later than ledger 6427279, not correctness.
export const AEGIS_SOROBAN_TESTNET_ANCHOR = Object.freeze({
  kind: 'soroban-evidence-anchor',
  network: 'testnet',
  contractId: 'CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB',
  anchorTxHash: '721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44',
  anchorLedger: 6427279,
  anchoredEvidenceHash: '39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467',
  anchoredWhat: 'chain.head of docs/TESTNET-EVIDENCE-10.json (10-scenario evidence hash-chain head)',
  explorerUrl: 'https://stellar.expert/explorer/testnet/contract/CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB',
  limits: 'Stellar testnet only (state can reset); single authorized submitter; '
    + 'instance frozen at one anchor (ephemeral deployer secret discarded); '
    + 'an anchor proves commitment time, not evidence correctness.',
});

const HEX128 = /^[0-9a-f]{128}$/;
const CONTRACT_ID = /^C[A-Z2-7]{55}$/;

// The exact bytes an external Ed25519 signer signs. Exported so a signer
// outside Aegis can produce a signature this verifier will accept.
export function publicVerificationSigningMessage(bundleDigest) {
  return `${PUBLIC_VERIFICATION_PACKAGE_FORMAT}\n${bundleDigest}`;
}

function normalizeAnchorRef(anchor, bundleDigest, batchRoot) {
  if (anchor === null || anchor === undefined)
    return { anchor: null, relation: 'none' };
  if (!isObj(anchor)) return { error: 'anchor reference must be an object or null' };
  const ref = {
    kind: typeof anchor.kind === 'string' ? anchor.kind : 'soroban-evidence-anchor',
    network: anchor.network ?? null,
    contractId: anchor.contractId ?? null,
    anchorTxHash: anchor.anchorTxHash ?? null,
    anchorLedger: anchor.anchorLedger ?? null,
    anchoredEvidenceHash: typeof anchor.anchoredEvidenceHash === 'string'
      ? anchor.anchoredEvidenceHash.toLowerCase() : null,
    anchoredWhat: anchor.anchoredWhat ?? null,
    explorerUrl: anchor.explorerUrl ?? null,
    limits: anchor.limits ?? null,
  };
  if (typeof ref.network !== 'string' || !ref.network)
    return { error: 'anchor.network is required (refusing to default a network)' };
  if (!CONTRACT_ID.test(ref.contractId || ''))
    return { error: 'anchor.contractId must be a Soroban contract id (C..., 56 chars)' };
  if (ref.anchorTxHash !== null && !HEX64.test(ref.anchorTxHash))
    return { error: 'anchor.anchorTxHash must be 64 lowercase hex characters or null' };
  if (ref.anchorLedger !== null
      && (!Number.isSafeInteger(ref.anchorLedger) || ref.anchorLedger <= 0))
    return { error: 'anchor.anchorLedger must be a positive integer or null' };
  if (ref.anchoredEvidenceHash !== null && !HEX64.test(ref.anchoredEvidenceHash))
    return { error: 'anchor.anchoredEvidenceHash must be 64 lowercase hex characters or null' };
  // Relation is derived, never caller-asserted.
  let relation = 'reference-only-not-this-bundle';
  if (ref.anchoredEvidenceHash
      && (ref.anchoredEvidenceHash === bundleDigest
        || ref.anchoredEvidenceHash === batchRoot)) {
    relation = ref.contractId === AEGIS_SOROBAN_TESTNET_ANCHOR.contractId
        && ref.anchoredEvidenceHash === AEGIS_SOROBAN_TESTNET_ANCHOR.anchoredEvidenceHash
      ? 'known-anchored-hash-matches'
      : 'claimed-anchored-unverified-offline';
  }
  return { anchor: { ...ref, relation } };
}

function normalizeSignatures(signatures) {
  if (signatures === undefined || signatures === null) return { signatures: [] };
  if (!Array.isArray(signatures)) return { error: 'signatures must be an array' };
  const out = [];
  for (let i = 0; i < signatures.length; i++) {
    const s = signatures[i];
    if (!isObj(s)) return { error: `signatures[${i}] is not an object` };
    const algorithm = typeof s.algorithm === 'string' ? s.algorithm : null;
    if (!algorithm || algorithm.toLowerCase() !== 'ed25519')
      return { error: `signatures[${i}].algorithm must be "Ed25519" (the only signature scheme this verifier checks); refusing to carry an unverifiable signature claim` };
    const publicKeyHex = typeof s.publicKeyHex === 'string'
      ? s.publicKeyHex.toLowerCase() : '';
    const signatureHex = typeof s.signatureHex === 'string'
      ? s.signatureHex.toLowerCase() : '';
    const signedDigest = typeof s.signedDigest === 'string'
      ? s.signedDigest.toLowerCase() : '';
    if (!HEX64.test(publicKeyHex))
      return { error: `signatures[${i}].publicKeyHex must be 64 hex characters (32-byte Ed25519 public key)` };
    if (!HEX128.test(signatureHex))
      return { error: `signatures[${i}].signatureHex must be 128 hex characters (64-byte Ed25519 signature)` };
    if (!HEX64.test(signedDigest))
      return { error: `signatures[${i}].signedDigest must be the 64-hex bundle digest that was signed` };
    out.push({
      signer: typeof s.signer === 'string' && s.signer ? s.signer : null,
      algorithm: 'Ed25519', publicKeyHex, signatureHex, signedDigest,
      signedMessageFormat: `${PUBLIC_VERIFICATION_PACKAGE_FORMAT}\\n<bundleDigest>`,
    });
  }
  return { signatures: out };
}

/**
 * Export a self-contained public verification package (offline JSON).
 * @param {object} batch a buildProofBatch result (or imported batch).
 * @param {object} [opts] { receipts: payloads to embed (each must hash to
 *   a leaf in the batch — a receipt that is not in the batch fails the
 *   export closed instead of implying inclusion), includeAllProofs=true,
 *   anchor=AEGIS_SOROBAN_TESTNET_ANCHOR (or null / custom ref),
 *   signatures=[] (real external Ed25519 signatures over the bundle
 *   digest; see publicVerificationSigningMessage), exportedAtMs=null,
 *   title=null }
 * Note on signing flow: export first (digest seal computed), have the
 * external signer sign publicVerificationSigningMessage(bundleDigest),
 * then re-export with `signatures` — signatures are excluded from the
 * digest body? No: they are part of the body, so re-exporting with
 * signatures changes bundleDigest. Sign the FINAL package: export with
 * placeholder-free signatures is impossible in one pass, therefore the
 * digest body deliberately excludes `signatures` and `digestSeal`
 * (see packageDigestOf / verify), so adding signatures never changes
 * the digest they sign.
 */
export function exportPublicVerificationPackage(batch, {
  receipts = null, includeAllProofs = true,
  anchor = AEGIS_SOROBAN_TESTNET_ANCHOR, signatures = [],
  exportedAtMs = null, title = null,
} = {}) {
  if (!isObj(batch) || batch.format !== PROOF_BATCH_FORMAT || !Array.isArray(batch.leaves))
    return fail('UNKNOWN', 'not a proof batch (build or import one first)');
  if (exportedAtMs !== null && (!Number.isSafeInteger(exportedAtMs) || exportedAtMs < 0))
    return fail('UNKNOWN', 'exportedAtMs must be a non-negative integer or null');
  const batchExport = exportProofBatch(batch, { includePayloads: false });
  if (!batchExport.ok) return batchExport;
  const batchDoc = JSON.parse(batchExport.json);
  delete batchDoc.note;

  // Receipts: caller-supplied, else retained payloads, else none (the
  // package then proves digests only and says so).
  let receiptPayloads = receipts;
  if (receiptPayloads === null && Array.isArray(batch.payloads))
    receiptPayloads = batch.payloads;
  if (receiptPayloads !== null && !Array.isArray(receiptPayloads))
    return fail('UNKNOWN', 'receipts must be an array of payloads or null');
  const leafByDigest = new Map(batch.leaves.map(l => [l.payloadDigest, l]));
  const receiptEntries = [];
  const seenReceiptDigests = new Set();
  for (let i = 0; i < (receiptPayloads || []).length; i++) {
    const payload = receiptPayloads[i];
    const digest = payloadDigest(payload);
    if (digest === null)
      return fail('UNKNOWN', `receipts[${i}]: ${validateProofPayload(payload).errors[0]}`);
    const leaf = leafByDigest.get(digest);
    if (!leaf)
      return fail('CONFLICT',
        `receipts[${i}] (digest ${digest}) is not a leaf of batch ${JSON.stringify(batch.batchId)}; refusing to package a receipt whose inclusion cannot be proven`);
    if (seenReceiptDigests.has(digest))
      return fail('CONFLICT', `receipts[${i}] duplicates an earlier receipt digest in this package`);
    seenReceiptDigests.add(digest);
    const proof = getProof(batch, leaf.index);
    if (!proof.ok) return proof;
    receiptEntries.push({ index: leaf.index, subjectId: leaf.subjectId,
      payloadDigest: digest, proofId: leaf.proofId, receipt: payload, proof });
  }
  receiptEntries.sort((a, b) => a.index - b.index);

  const proofs = [];
  if (includeAllProofs) {
    for (const leaf of batch.leaves) {
      const proof = getProof(batch, leaf.index);
      if (!proof.ok) return proof;
      proofs.push(proof);
    }
  } else {
    for (const entry of receiptEntries) proofs.push(entry.proof);
  }

  const normalizedSigs = normalizeSignatures(signatures);
  if (normalizedSigs.error) return fail('UNKNOWN', normalizedSigs.error);

  const doc = {
    format: PUBLIC_VERIFICATION_PACKAGE_FORMAT,
    version: 2,
    title: typeof title === 'string' && title ? title : null,
    network: batch.network,
    batchId: batch.batchId,
    batchRoot: batch.batchRoot,
    merkleRoot: batch.merkleRoot,
    leafCount: batch.leafCount,
    exportedAtMs,
    batch: batchDoc,
    receipts: receiptEntries,
    proofs,
    anchor: null, // filled below once the digest is known
    signatures: normalizedSigs.signatures,
    verification: {
      offline: true, networkRequired: false, databaseRequired: false,
      howToVerify: [
        'Recompute the bundle digest (SHA-256 over canonical JSON of the package body, excluding signatures and digestSeal) and compare with digestSeal.bundleDigest.',
        'Recompute every leaf id/hash, the Merkle root, and the batch root from batch.leaves; compare with batchRoot.',
        'For each receipt: hash the receipt payload, compare with its payloadDigest, and walk its Merkle proof steps to merkleRoot.',
        'Compare batchRoot (and/or bundleDigest) with a value obtained through a trusted channel or the Soroban anchor record; the package alone does not authenticate its exporter.',
        'If signatures are present, verify each Ed25519 signature over the signing message with the stated public key; a digest seal is not a signature.',
      ],
    },
    limitations: [
      'Digest seal is tamper-evidence, not a signature and not authentication.',
      'Merkle inclusion proves a receipt was in the batch committed by batchRoot; it does not prove the receipt contents are true or that a payment settled.',
      'Anchor relation is stated in anchor.relation; reference-only means this bundle was NOT anchored on-chain.',
      'Offline verification cannot read Stellar/Soroban state; anchor claims beyond the known recorded hash need an online read-back.',
    ],
  };
  // Digest first (anchor relation depends on it), then bind the anchor.
  // anchor.relation is derived from the digest, so it is excluded from
  // the digest body via packageDigestOf's caller contract below: we set
  // anchor, then compute the digest over the body with relation removed
  // by construction in packageDigestOfBody.
  const provisional = normalizeAnchorRef(anchor, null, batch.batchRoot);
  if (provisional.error) return fail('UNKNOWN', provisional.error);
  doc.anchor = provisional.anchor;
  doc.digestSeal = { algorithm: 'SHA-256', kind: 'digest-seal-not-a-signature',
    bundleDigest: null };
  const bundleDigest = packageDigestOfBody(doc);
  const finalAnchor = normalizeAnchorRef(anchor, bundleDigest, batch.batchRoot);
  if (finalAnchor.error) return fail('UNKNOWN', finalAnchor.error);
  doc.anchor = finalAnchor.anchor;
  doc.digestSeal.bundleDigest = bundleDigest;
  // A signature must sign THIS bundle digest; anything else is refused
  // at export instead of packaged as a false claim.
  for (const s of doc.signatures)
    if (s.signedDigest !== bundleDigest)
      return fail('CONFLICT',
        `signature by ${JSON.stringify(s.signer)} signs digest ${s.signedDigest}, not this package digest ${bundleDigest}; sign publicVerificationSigningMessage(bundleDigest) of the final package`);
  return { ok: true, status: 'VERIFIED', errors: [],
    json: JSON.stringify(doc, null, 2), bundleDigest,
    batchRoot: batch.batchRoot, package: doc,
    anchorRelation: doc.anchor?.relation ?? 'none',
    signatureStatus: doc.signatures.length ? 'PRESENT_UNVERIFIED' : 'NONE' };
}

// Digest body: everything except signatures, digestSeal, and the derived
// anchor.relation (which depends on the digest itself).
function packageDigestOfBody(doc) {
  const { signatures, digestSeal, ...rest } = doc;
  const body = { ...rest,
    anchor: doc.anchor ? (() => { const { relation, ...a } = doc.anchor; return a; })() : null };
  return sha256Hex(`${DOMAIN}/public-verification-package/v2\n` + canonicalJson(body));
}

/**
 * Verify a public verification package fully offline (no network/DB).
 * Sync version: everything except Ed25519 signature cryptography. If
 * signatures are present it fails closed with UNKNOWN /
 * SIGNATURES_UNVERIFIED unless allowUnverifiedSignatures is set — use
 * verifyPublicVerificationPackageAsync to actually check them.
 * Trust still requires expectedBatchRoot / expectedBundleDigest from a
 * trusted channel; without one the result says anchored:false plainly.
 */
export function verifyPublicVerificationPackage(json, {
  expectedBatchRoot = null, expectedBundleDigest = null,
  expectedNetwork = null, requireSignatures = false,
  allowUnverifiedSignatures = false,
} = {}) {
  let doc; try { doc = typeof json === 'string' ? JSON.parse(json) : json; }
  catch { return fail('UNKNOWN', 'public verification package is not valid JSON'); }
  if (!isObj(doc) || doc.format !== PUBLIC_VERIFICATION_PACKAGE_FORMAT)
    return fail('UNKNOWN', 'public verification package format not recognized');
  if (!isObj(doc.digestSeal) || doc.digestSeal.algorithm !== 'SHA-256'
      || doc.digestSeal.kind !== 'digest-seal-not-a-signature'
      || !HEX64.test(doc.digestSeal.bundleDigest || ''))
    return fail('UNKNOWN', 'package digestSeal is missing/malformed; a digest seal must be labelled as not-a-signature');
  const errors = [];
  const bundleDigest = packageDigestOfBody(doc);
  if (bundleDigest !== doc.digestSeal.bundleDigest)
    errors.push('bundle digest does not recompute (package body was altered after sealing)');
  if (expectedBundleDigest !== null && expectedBundleDigest !== doc.digestSeal.bundleDigest)
    errors.push('bundle digest does not match the expected published digest');

  // Batch commitment, recomputed from leaves.
  const batchVerdict = importAndVerifyProofBatch(doc.batch,
    { expectedBatchRoot, expectedNetwork });
  if (!batchVerdict.ok) errors.push(...batchVerdict.errors.map(e => `batch: ${e}`));
  else {
    if (doc.batchRoot !== batchVerdict.batch.batchRoot)
      errors.push('package batchRoot does not match the recomputed batch root');
    if (doc.merkleRoot !== batchVerdict.batch.merkleRoot)
      errors.push('package merkleRoot does not match the recomputed Merkle root');
    if (doc.leafCount !== batchVerdict.batch.leafCount)
      errors.push('package leafCount does not match the batch');
    if (doc.network !== batchVerdict.batch.network || doc.batchId !== batchVerdict.batch.batchId)
      errors.push('package network/batchId do not match the batch');
  }
  if (expectedNetwork !== null && doc.network !== expectedNetwork)
    errors.push(`network ${JSON.stringify(doc.network)} != expected ${JSON.stringify(expectedNetwork)}`);

  // Every proof must verify against the package batch root.
  if (!Array.isArray(doc.proofs)) errors.push('package proofs must be an array');
  const proofByIndex = new Map();
  for (const [i, proof] of (Array.isArray(doc.proofs) ? doc.proofs : []).entries()) {
    const verdict = verifyProof(proof, { expectedBatchRoot: doc.batchRoot,
      expectedNetwork: doc.network });
    if (!verdict.ok) errors.push(`proofs[${i}]: ${verdict.errors.join('; ')}`);
    else if (proofByIndex.has(proof.index))
      errors.push(`proofs[${i}] duplicates the proof for leaf index ${proof.index}`);
    else proofByIndex.set(proof.index, proof);
  }

  // Receipts must hash to their leaf and carry a matching proof.
  if (!Array.isArray(doc.receipts)) errors.push('package receipts must be an array');
  const seenReceipts = new Set();
  for (const [i, entry] of (Array.isArray(doc.receipts) ? doc.receipts : []).entries()) {
    if (!isObj(entry) || !Object.hasOwn(entry, 'receipt')) {
      errors.push(`receipts[${i}] is malformed`); continue;
    }
    const digest = payloadDigest(entry.receipt);
    if (digest === null)
      errors.push(`receipts[${i}]: ${validateProofPayload(entry.receipt).errors[0]}`);
    else if (digest !== entry.payloadDigest)
      errors.push(`receipts[${i}] payload does not hash to its payloadDigest (tampered receipt)`);
    if (seenReceipts.has(entry.payloadDigest))
      errors.push(`receipts[${i}] duplicates an earlier receipt digest`);
    seenReceipts.add(entry.payloadDigest);
    const proof = entry.proof ?? proofByIndex.get(entry.index);
    if (!proof) errors.push(`receipts[${i}] carries no Merkle proof`);
    else {
      const verdict = verifyProof(proof, { expectedBatchRoot: doc.batchRoot,
        expectedNetwork: doc.network, payload: entry.receipt });
      if (!verdict.ok) errors.push(`receipts[${i}] proof: ${verdict.errors.join('; ')}`);
      if (proof.index !== entry.index || proof.payloadDigest !== entry.payloadDigest
          || proof.proofId !== entry.proofId)
        errors.push(`receipts[${i}] does not match its proof (index/digest/proofId)`);
    }
  }

  // Anchor honesty: relation must be the derived one, never upgraded.
  let anchorRelation = 'none';
  if (doc.anchor !== null && doc.anchor !== undefined) {
    const normalized = normalizeAnchorRef(doc.anchor,
      doc.digestSeal.bundleDigest, doc.batchRoot);
    if (normalized.error) errors.push(`anchor: ${normalized.error}`);
    else {
      anchorRelation = normalized.anchor.relation;
      if (doc.anchor.relation !== anchorRelation)
        errors.push(`anchor.relation claims ${JSON.stringify(doc.anchor.relation)} but the anchored hash supports only ${JSON.stringify(anchorRelation)}`);
      if (doc.anchor.contractId === AEGIS_SOROBAN_TESTNET_ANCHOR.contractId
          && (doc.anchor.network !== AEGIS_SOROBAN_TESTNET_ANCHOR.network
            || (doc.anchor.anchoredEvidenceHash
              && doc.anchor.anchoredEvidenceHash
                !== AEGIS_SOROBAN_TESTNET_ANCHOR.anchoredEvidenceHash
              && anchorRelation !== 'reference-only-not-this-bundle')))
        errors.push('anchor claims the known Aegis testnet contract with a different network/anchored hash than the recorded deployment');
    }
  }

  // Signatures: shape + signed-digest binding here; cryptography async.
  const normalizedSigs = normalizeSignatures(doc.signatures ?? []);
  if (normalizedSigs.error) errors.push(normalizedSigs.error);
  const signatures = normalizedSigs.signatures || [];
  for (const [i, s] of signatures.entries())
    if (s.signedDigest !== doc.digestSeal.bundleDigest)
      errors.push(`signatures[${i}] signs a different digest than this package`);
  if (requireSignatures && signatures.length === 0)
    errors.push('policy requires at least one signature and the package carries none (a digest seal is not a signature)');

  if (errors.length)
    return fail('INVALID', errors, { bundleDigest: doc.digestSeal.bundleDigest,
      batchRoot: doc.batchRoot ?? null, anchorRelation,
      signatureStatus: signatures.length ? 'PRESENT_UNVERIFIED' : 'NONE' });
  if (signatures.length && !allowUnverifiedSignatures)
    return { ok: false, status: 'UNKNOWN',
      errors: ['package carries Ed25519 signature(s) that the sync verifier does not check; use verifyPublicVerificationPackageAsync (fail-closed, never assumed valid)'],
      bundleDigest: doc.digestSeal.bundleDigest, batchRoot: doc.batchRoot,
      anchorRelation, signatureStatus: 'PRESENT_UNVERIFIED',
      anchored: expectedBatchRoot !== null || expectedBundleDigest !== null };
  return { ok: true, status: 'VERIFIED', errors: [],
    bundleDigest: doc.digestSeal.bundleDigest, batchRoot: doc.batchRoot,
    network: doc.network, batchId: doc.batchId, leafCount: doc.leafCount,
    receiptCount: doc.receipts.length, proofCount: doc.proofs.length,
    anchorRelation,
    signatureStatus: signatures.length ? 'PRESENT_UNVERIFIED' : 'NONE',
    anchored: expectedBatchRoot !== null || expectedBundleDigest !== null,
    note: (expectedBatchRoot !== null || expectedBundleDigest !== null)
      ? 'Package verified offline against the expected published root/digest. Digest seal is tamper-evidence, not a signature.'
      : 'Package is internally consistent offline only; no expected batch root/bundle digest was supplied, so exporter authenticity is not established. Digest seal is not a signature.' };
}

const hexToBytes = hex => Uint8Array.from(
  hex.match(/.{2}/g).map(b => parseInt(b, 16)));

/**
 * Async verifier: sync checks + real Ed25519 signature verification via
 * WebCrypto (Node >= 22 / modern browsers). Unsupported runtime or a
 * malformed key is UNKNOWN (fail-closed), a bad signature is INVALID.
 * Still no network and no database.
 */
export async function verifyPublicVerificationPackageAsync(json, opts = {}) {
  const base = verifyPublicVerificationPackage(json,
    { ...opts, allowUnverifiedSignatures: true });
  if (!base.ok) return base;
  let doc; try { doc = typeof json === 'string' ? JSON.parse(json) : json; }
  catch { return base; }
  const signatures = normalizeSignatures(doc.signatures ?? []).signatures || [];
  if (!signatures.length)
    return { ...base, signatureStatus: 'NONE',
      ...(opts.requireSignatures
        ? { ok: false, status: 'INVALID',
            errors: ['policy requires a signature; package carries none'] } : {}) };
  const subtle = globalThis.crypto?.subtle;
  if (!subtle)
    return { ok: false, status: 'UNKNOWN',
      errors: ['WebCrypto is unavailable in this runtime; Ed25519 signatures cannot be verified here (fail-closed)'],
      bundleDigest: base.bundleDigest, batchRoot: base.batchRoot,
      anchorRelation: base.anchorRelation, signatureStatus: 'PRESENT_UNVERIFIED' };
  const message = new TextEncoder().encode(
    publicVerificationSigningMessage(doc.digestSeal.bundleDigest));
  const results = [];
  for (const [i, s] of signatures.entries()) {
    try {
      const key = await subtle.importKey('raw', hexToBytes(s.publicKeyHex),
        { name: 'Ed25519' }, false, ['verify']);
      const valid = await subtle.verify({ name: 'Ed25519' }, key,
        hexToBytes(s.signatureHex), message);
      results.push({ index: i, signer: s.signer, valid });
      if (!valid)
        return { ok: false, status: 'INVALID',
          errors: [`signatures[${i}] Ed25519 signature does not verify for the stated public key over this bundle digest`],
          bundleDigest: base.bundleDigest, batchRoot: base.batchRoot,
          anchorRelation: base.anchorRelation,
          signatureStatus: 'INVALID', signatureResults: results };
    } catch (err) {
      return { ok: false, status: 'UNKNOWN',
        errors: [`signatures[${i}] could not be verified in this runtime: ${err.message} (fail-closed)`],
        bundleDigest: base.bundleDigest, batchRoot: base.batchRoot,
        anchorRelation: base.anchorRelation,
        signatureStatus: 'PRESENT_UNVERIFIED', signatureResults: results };
    }
  }
  return { ...base, signatureStatus: 'VERIFIED', signatureResults: results,
    note: 'Package verified offline; Ed25519 signature(s) verified over the bundle digest. '
      + 'A signature proves the key holder signed this digest, not that receipt contents are true.' };
}

// =====================================================================
// Proof stages — staged public-package verification.
//
// verifyPublicVerificationPackage answers ok/not-ok; judges and
// operators also need WHERE a package stands. This staged verifier
// runs the same checks as eight named stages, each PASS / FAIL /
// UNKNOWN / SKIPPED / UNANCHORED with its own errors, and derives the
// overall status without ever upgrading an early failure:
//   1 structure        format + digest-seal shape + array shapes
//   2 digest-seal      bundle digest recomputes (+ expected digest)
//   3 batch-commitment leaves -> Merkle root -> batch root recompute
//   4 merkle-proofs    every carried proof verifies, no duplicates
//   5 receipts         payloads hash to leaves, proofs match entries
//   6 anchor-relation  claimed relation == derived relation (never
//                      upgraded; reference-only stays reference-only)
//   7 signatures       Ed25519 present? (sync: UNKNOWN, async: checked;
//                      absent + required: FAIL; absent: SKIPPED)
//   8 trust-anchor     expected root/digest supplied from a trusted
//                      channel? Absent => UNANCHORED: internally
//                      consistent is NOT exporter-authenticated.
// Overall: any FAIL => INVALID; else any UNKNOWN => UNKNOWN; else
// VERIFIED (with anchored:true only when stage 8 passes). A digest
// seal is tamper-evidence at every stage, never a signature.
// =====================================================================
export const PROOF_STAGES = Object.freeze([
  'structure', 'digest-seal', 'batch-commitment', 'merkle-proofs',
  'receipts', 'anchor-relation', 'signatures', 'trust-anchor',
]);

export function verifyPublicVerificationPackageStaged(json, {
  expectedBatchRoot = null, expectedBundleDigest = null,
  expectedNetwork = null, requireSignatures = false,
} = {}) {
  const stages = [];
  const stage = (name, status, errors = [], detail = null) => {
    stages.push({ stage: name, status, errors, detail });
    return status;
  };
  const finish = (extra = {}) => {
    const anyFail = stages.some(s => s.status === 'FAIL');
    const anyUnknown = stages.some(s => s.status === 'UNKNOWN');
    const anchored = stages.find(s => s.stage === 'trust-anchor')?.status === 'PASS';
    const status = anyFail ? 'INVALID' : anyUnknown ? 'UNKNOWN' : 'VERIFIED';
    return { ok: status === 'VERIFIED', status, anchored,
      trustLevel: status !== 'VERIFIED' ? 'none'
        : anchored ? 'anchored-to-expected-root-or-digest'
        : 'internally-consistent-only-unanchored',
      stages,
      errors: stages.flatMap(s => s.errors.map(e => `${s.stage}: ${e}`)),
      ...extra };
  };
  let doc;
  try { doc = typeof json === 'string' ? JSON.parse(json) : json; }
  catch {
    stage('structure', 'FAIL', ['package is not valid JSON']);
    for (const n of PROOF_STAGES.slice(1)) stage(n, 'SKIPPED', [], 'structure failed');
    return finish();
  }
  const structureErrors = [];
  if (!isObj(doc) || doc.format !== PUBLIC_VERIFICATION_PACKAGE_FORMAT)
    structureErrors.push('package format not recognized');
  else {
    if (!isObj(doc.digestSeal) || doc.digestSeal.algorithm !== 'SHA-256'
        || doc.digestSeal.kind !== 'digest-seal-not-a-signature'
        || !HEX64.test(doc.digestSeal.bundleDigest || ''))
      structureErrors.push('digestSeal missing/malformed or not labelled digest-seal-not-a-signature');
    if (!Array.isArray(doc.proofs)) structureErrors.push('proofs must be an array');
    if (!Array.isArray(doc.receipts)) structureErrors.push('receipts must be an array');
  }
  if (structureErrors.length) {
    stage('structure', 'FAIL', structureErrors);
    for (const n of PROOF_STAGES.slice(1)) stage(n, 'SKIPPED', [], 'structure failed');
    return finish();
  }
  stage('structure', 'PASS');

  const digestErrors = [];
  if (packageDigestOfBody(doc) !== doc.digestSeal.bundleDigest)
    digestErrors.push('bundle digest does not recompute (body altered after sealing)');
  if (expectedBundleDigest !== null
      && expectedBundleDigest !== doc.digestSeal.bundleDigest)
    digestErrors.push('bundle digest != expected published digest');
  stage('digest-seal', digestErrors.length ? 'FAIL' : 'PASS', digestErrors,
    'digest seal is tamper-evidence, not a signature');

  const batchErrors = [];
  const batchVerdict = importAndVerifyProofBatch(doc.batch,
    { expectedBatchRoot, expectedNetwork });
  if (!batchVerdict.ok) batchErrors.push(...batchVerdict.errors);
  else {
    if (doc.batchRoot !== batchVerdict.batch.batchRoot)
      batchErrors.push('package batchRoot != recomputed batch root');
    if (doc.merkleRoot !== batchVerdict.batch.merkleRoot)
      batchErrors.push('package merkleRoot != recomputed Merkle root');
    if (doc.leafCount !== batchVerdict.batch.leafCount)
      batchErrors.push('package leafCount != batch leafCount');
    if (doc.network !== batchVerdict.batch.network
        || doc.batchId !== batchVerdict.batch.batchId)
      batchErrors.push('package network/batchId != batch');
  }
  if (expectedNetwork !== null && doc.network !== expectedNetwork)
    batchErrors.push(`network ${JSON.stringify(doc.network)} != expected ${JSON.stringify(expectedNetwork)}`);
  stage('batch-commitment', batchErrors.length ? 'FAIL' : 'PASS', batchErrors);

  const proofErrors = [];
  const proofByIndex = new Map();
  for (const [i, proof] of doc.proofs.entries()) {
    const v = verifyProof(proof, { expectedBatchRoot: doc.batchRoot,
      expectedNetwork: doc.network });
    if (!v.ok) proofErrors.push(`proofs[${i}]: ${v.errors.join('; ')}`);
    else if (proofByIndex.has(proof.index))
      proofErrors.push(`proofs[${i}] duplicates leaf index ${proof.index}`);
    else proofByIndex.set(proof.index, proof);
  }
  stage('merkle-proofs',
    proofErrors.length ? 'FAIL' : doc.proofs.length ? 'PASS' : 'SKIPPED',
    proofErrors, doc.proofs.length ? `${doc.proofs.length} proof(s)`
      : 'package carries no proofs (digests only)');

  const receiptErrors = [];
  const seenReceipts = new Set();
  for (const [i, entry] of doc.receipts.entries()) {
    if (!isObj(entry) || !Object.hasOwn(entry, 'receipt')) {
      receiptErrors.push(`receipts[${i}] is malformed`); continue;
    }
    const digest = payloadDigest(entry.receipt);
    if (digest === null)
      receiptErrors.push(`receipts[${i}]: ${validateProofPayload(entry.receipt).errors[0]}`);
    else if (digest !== entry.payloadDigest)
      receiptErrors.push(`receipts[${i}] payload does not hash to payloadDigest`);
    if (seenReceipts.has(entry.payloadDigest))
      receiptErrors.push(`receipts[${i}] duplicates an earlier receipt digest`);
    seenReceipts.add(entry.payloadDigest);
    const proof = entry.proof ?? proofByIndex.get(entry.index);
    if (!proof) receiptErrors.push(`receipts[${i}] carries no Merkle proof`);
    else {
      const v = verifyProof(proof, { expectedBatchRoot: doc.batchRoot,
        expectedNetwork: doc.network, payload: entry.receipt });
      if (!v.ok) receiptErrors.push(`receipts[${i}] proof: ${v.errors.join('; ')}`);
      if (proof.index !== entry.index
          || proof.payloadDigest !== entry.payloadDigest
          || proof.proofId !== entry.proofId)
        receiptErrors.push(`receipts[${i}] does not match its proof`);
    }
  }
  stage('receipts',
    receiptErrors.length ? 'FAIL' : doc.receipts.length ? 'PASS' : 'SKIPPED',
    receiptErrors, doc.receipts.length ? `${doc.receipts.length} receipt(s)`
      : 'package carries no receipts');

  const anchorErrors = [];
  let anchorRelation = 'none';
  if (doc.anchor !== null && doc.anchor !== undefined) {
    const normalized = normalizeAnchorRef(doc.anchor,
      doc.digestSeal.bundleDigest, doc.batchRoot);
    if (normalized.error) anchorErrors.push(normalized.error);
    else {
      anchorRelation = normalized.anchor.relation;
      if (doc.anchor.relation !== anchorRelation)
        anchorErrors.push(`anchor.relation claims ${JSON.stringify(doc.anchor.relation)} but evidence supports only ${JSON.stringify(anchorRelation)}`);
    }
  }
  stage('anchor-relation', anchorErrors.length ? 'FAIL' : 'PASS',
    anchorErrors, anchorRelation);

  const sigErrors = [];
  const normalizedSigs = normalizeSignatures(doc.signatures ?? []);
  if (normalizedSigs.error) sigErrors.push(normalizedSigs.error);
  const signatures = normalizedSigs.signatures || [];
  for (const [i, s] of signatures.entries())
    if (s.signedDigest !== doc.digestSeal.bundleDigest)
      sigErrors.push(`signatures[${i}] signs a different digest`);
  if (requireSignatures && signatures.length === 0)
    sigErrors.push('policy requires a signature; package carries none (digest seal is not a signature)');
  stage('signatures',
    sigErrors.length ? 'FAIL'
      : signatures.length ? 'UNKNOWN' : 'SKIPPED',
    sigErrors.length ? sigErrors
      : signatures.length
        ? ['Ed25519 signature(s) present; sync staged verifier does not check cryptography — use the async staged verifier']
        : [],
    signatures.length ? `${signatures.length} signature(s) present`
      : 'no signatures');

  const anchored = expectedBatchRoot !== null || expectedBundleDigest !== null;
  stage('trust-anchor', anchored ? 'PASS' : 'UNANCHORED', [],
    anchored ? 'expected root/digest supplied by caller'
      : 'no expected batch root/bundle digest supplied; exporter authenticity not established');

  return finish({ bundleDigest: doc.digestSeal.bundleDigest,
    batchRoot: doc.batchRoot ?? null, network: doc.network ?? null,
    anchorRelation,
    signatureStatus: signatures.length ? 'PRESENT_UNVERIFIED' : 'NONE' });
}

/** Async staged verifier: stage 7 actually checks Ed25519 via WebCrypto. */
export async function verifyPublicVerificationPackageStagedAsync(json, opts = {}) {
  const staged = verifyPublicVerificationPackageStaged(json, opts);
  const sigStage = staged.stages.find(s => s.stage === 'signatures');
  if (!sigStage || sigStage.status !== 'UNKNOWN') return staged;
  const checked = await verifyPublicVerificationPackageAsync(json, opts);
  if (checked.ok && checked.signatureStatus === 'VERIFIED') {
    sigStage.status = 'PASS'; sigStage.errors = [];
    sigStage.detail = 'Ed25519 signature(s) verified over bundle digest';
  } else if (checked.status === 'INVALID') {
    sigStage.status = 'FAIL'; sigStage.errors = checked.errors;
  } else {
    sigStage.errors = checked.errors; // stays UNKNOWN, fail-closed
    return { ...staged, signatureStatus: checked.signatureStatus ?? 'PRESENT_UNVERIFIED' };
  }
  const anyFail = staged.stages.some(s => s.status === 'FAIL');
  const anyUnknown = staged.stages.some(s => s.status === 'UNKNOWN');
  const status = anyFail ? 'INVALID' : anyUnknown ? 'UNKNOWN' : 'VERIFIED';
  return { ...staged, ok: status === 'VERIFIED', status,
    trustLevel: status !== 'VERIFIED' ? 'none'
      : staged.anchored ? 'anchored-to-expected-root-or-digest'
      : 'internally-consistent-only-unanchored',
    errors: staged.stages.flatMap(s => s.errors.map(e => `${s.stage}: ${e}`)),
    signatureStatus: checked.signatureStatus ?? staged.signatureStatus };
}

// Operator key rotation / revocation registry (25 Dec 2026).
//
// Gap closed: Signed Proof Certificate issuers (src/operator-auth.mjs)
// and Evidence Registry authorizers (Soroban `aegis-anchor`, see
// docs/EVIDENCE-REGISTRY-OPERATIONS.md) each had exactly one pinned
// key and no lifecycle. Rotating meant silently re-pinning a new key
// everywhere (old certificates unverifiable, no record of when the
// change happened); revoking a compromised key was impossible to
// express at all — a verifier either trusted the key forever or
// distrusted every document it had ever signed, with nothing signed
// or timestamped to justify either choice.
//
// This module is the missing registry: an append-only, hash-chained
// event log signed by a registry admin key (pinned out-of-band by
// verifiers, exactly like issuer keys). Events:
//
//   register  a key becomes trusted for (role, subjectId) from
//             notBeforeMs. Requires proof of possession: the new key
//             itself signs the registration, so an admin cannot
//             register a key nobody controls (or somebody else's).
//   rotate    scheduled replacement: the old key stays valid for
//             documents issued BEFORE effectiveAtMs and is refused
//             for documents issued at/after it; the new key (proof
//             of possession required) is valid from effectiveAtMs.
//             History is preserved — pre-rotation certificates keep
//             verifying, post-rotation use of the old key does not.
//   revoke    compromise response: with compromisedSinceMs, documents
//             issued at/after that instant are refused and earlier
//             ones verify with an explicit KEY_LATER_REVOKED flag;
//             without it, distrust is fully retroactive (the honest
//             default when the compromise window is unknown).
//
// Roles: 'certificate-issuer' (Ed25519 public key hex, as pinned by
// verifySignedCertificate) and 'evidence-authorizer' (Stellar G...
// address, as authorized on-chain by the anchor contract). The
// on-chain contract still enforces who may append; this registry is
// the off-chain trust record a verifier uses to attribute an anchor
// to the authorizer key that was trusted at anchor time, including
// after rotation/revocation. Approver/policy-signer keys can use the
// same registry under their own role strings.
//
// Fail-closed everywhere: no pinned admin key, a broken hash chain,
// a bad admin signature, an unknown key, or a document timestamped
// outside its key's trusted window all refuse. Honest limits:
// document timestamps (certificate verifiedAtMs, anchor time as
// reported off-chain) are issuer-asserted — a compromised key can
// backdate into its trusted window, so revocation bounds exposure,
// it does not erase it; on-chain ledger time is the stronger anchor
// timestamp when available. The admin key is the root of trust:
// whoever holds it can register/rotate/revoke, so it belongs in the
// same cold custody as the Evidence Registry admin
// (docs/EVIDENCE-REGISTRY-OPERATIONS.md §1). This registry does not
// rotate the on-chain authorizer by itself — that remains the
// admin-signed `rotate_authorizer` contract call; record it here in
// the same ceremony so off-chain verifiers see the same history.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import * as S from '@stellar/stellar-sdk';
import { canonicalJson } from './chain.mjs';
import {
  ed25519PublicKeyHex, signOperatorPayload, verifyOperatorPayload,
  verifySignedCertificate, verifySignedPolicy,
} from './operator-auth.mjs';
import { atomicWriteJson, withFileLockSync } from './shared-registry.mjs';
import { brandCapability } from './capability.mjs';

const sha256 = s => createHash('sha256').update(s, 'utf8').digest('hex');
const HEX64 = /^[0-9a-f]{64}$/;

export const KEY_REGISTRY_DOMAIN = 'operator-key-registry';
export const KEY_POSSESSION_DOMAIN = 'operator-key-registry-possession';
export const KEY_ROLES = Object.freeze({
  CERTIFICATE_ISSUER: 'certificate-issuer',
  EVIDENCE_AUTHORIZER: 'evidence-authorizer',
  // Fase 4: keys that sign durable signing authorizations
  // (src/signing-gate.mjs). Same lifecycle semantics: rotation keeps
  // authorizations issued before the cutover consumable until their
  // short expiry, revocation kills outstanding authorizations at
  // consumption time (see signingAuthorizerStatusCheck below).
  SIGNING_AUTHORIZER: 'signing-authorizer',
  // P2 (26 Dec 2026): keys that sign firewall policies
  // (signPolicy/verifySignedPolicy). Same lifecycle semantics as
  // certificate issuers: validity window judged at policy issuance,
  // revocation/compromise windows enforced, rotation preserves
  // policies issued before the cutover.
  POLICY_SIGNER: 'policy-signer',
});

/** Stable key id: first 16 hex of sha256(key value), as in operator-auth. */
export const operatorKeyId = value => sha256(String(value)).slice(0, 16);

function normalizeKey(key) {
  if (!key || typeof key !== 'object') throw new TypeError('key {kind, value} is required');
  if (key.kind === 'ed25519-hex') {
    const value = String(key.value ?? '').toLowerCase();
    if (!HEX64.test(value)) throw new TypeError('ed25519-hex key value must be 64 hex chars');
    return { kind: key.kind, value, keyId: operatorKeyId(value) };
  }
  if (key.kind === 'stellar-address') {
    const value = String(key.value ?? '');
    if (!S.StrKey.isValidEd25519PublicKey(value))
      throw new TypeError('stellar-address key value must be a G... account address');
    return { kind: key.kind, value, keyId: operatorKeyId(value) };
  }
  throw new TypeError(`unknown key kind ${key.kind}`);
}

/** Exact payload a new key signs to prove possession at registration. */
export const keyPossessionPayload = ({ registryId, role, subjectId, key, validFromMs }) => ({
  registryId, role, subjectId,
  keyKind: key.kind, keyValue: key.value, keyId: key.keyId, validFromMs,
});

/**
 * Build a proof-of-possession block for a new key. For ed25519-hex
 * keys pass the operator private key (PEM/KeyObject, held outside the
 * repo); for stellar-address keys pass a Stellar Keypair (or secret
 * seed string) — it signs the same domain-separated message and only
 * the signature is recorded, never the secret.
 */
export function proveKeyPossession({ registryId, role, subjectId, key, validFromMs }, signer) {
  const k = normalizeKey(key);
  const payload = keyPossessionPayload(
    { registryId, role, subjectId, key: k, validFromMs });
  if (k.kind === 'ed25519-hex') {
    const sig = signOperatorPayload(KEY_POSSESSION_DOMAIN, payload, signer);
    if (sig.publicKeyHex !== k.value)
      throw new TypeError('proof-of-possession signer does not match the key being registered');
    return { algorithm: 'Ed25519', signatureHex: sig.signatureHex };
  }
  const kp = typeof signer === 'string' ? S.Keypair.fromSecret(signer) : signer;
  if (!kp || kp.publicKey?.() !== k.value)
    throw new TypeError('proof-of-possession signer does not match the key being registered');
  const message = `stellar-praesidium/${KEY_POSSESSION_DOMAIN}/v1\n`
    + canonicalJson(payload);
  return { algorithm: 'Ed25519',
    signatureHex: Buffer.from(kp.sign(Buffer.from(message, 'utf8')))
      .toString('hex') };
}

function verifyPossession({ registryId, role, subjectId, key, validFromMs, proof }) {
  if (!proof || proof.algorithm !== 'Ed25519'
      || !/^[0-9a-f]{128}$/.test(proof.signatureHex ?? ''))
    return false;
  const payload = keyPossessionPayload(
    { registryId, role, subjectId, key, validFromMs });
  if (key.kind === 'ed25519-hex') {
    return verifyOperatorPayload(KEY_POSSESSION_DOMAIN, payload,
      { algorithm: 'Ed25519', publicKeyHex: key.value,
        signatureHex: proof.signatureHex }, key.value).ok;
  }
  try {
    const message = `stellar-praesidium/${KEY_POSSESSION_DOMAIN}/v1\n`
      + canonicalJson(payload);
    return S.Keypair.fromPublicKey(key.value)
      .verify(Buffer.from(message, 'utf8'),
        Buffer.from(proof.signatureHex, 'hex'));
  } catch { return false; }
}

const genesisHash = registryId =>
  sha256(`stellar-praesidium/${KEY_REGISTRY_DOMAIN}/genesis/${registryId}`);

function eventHash(event) {
  const { hash, adminSignature, ...body } = event;
  return sha256(canonicalJson(body));
}

/** Create an empty registry document; the admin key signs every event. */
export function createOperatorKeyRegistry(
  { registryId, adminId, adminPrivateKey, createdAtMs = Date.now() } = {}) {
  if (!registryId || !adminId)
    throw new TypeError('createOperatorKeyRegistry requires registryId and adminId');
  const adminPublicKeyHex = ed25519PublicKeyHex(
    // signOperatorPayload validates the private key; derive the
    // public half the same way so a bad key fails here, not later.
    (() => { signOperatorPayload(KEY_REGISTRY_DOMAIN, { probe: registryId },
      adminPrivateKey); return adminPrivateKey; })());
  return { v: 1, kind: 'praesidium-operator-key-registry',
    registryId, adminId, adminPublicKeyHex, createdAtMs, events: [] };
}

// Replay events into per-key lifecycle state, enforcing transition
// rules. Returns {keys: Map<`${role}|${subjectId}|${keyId}`, state>}
// or throws with the first invalid transition. Used identically by
// append (before signing) and by verification (after signature
// checks), so a registry that appends cleanly also verifies cleanly.
function replayEvents(doc) {
  const keys = new Map();
  const id = (role, subjectId, keyId) => `${role}|${subjectId}|${keyId}`;
  for (const ev of doc.events) {
    if (ev.type === 'register') {
      const k = normalizeKey(ev.key);
      if (k.keyId !== ev.key.keyId) throw new Error(`event ${ev.seq}: keyId mismatch`);
      const slot = id(ev.role, ev.subjectId, k.keyId);
      if (keys.has(slot))
        throw new Error(`event ${ev.seq}: key ${k.keyId} already registered for ${ev.role}/${ev.subjectId}`);
      if (!verifyPossession({ registryId: doc.registryId, role: ev.role,
        subjectId: ev.subjectId, key: k, validFromMs: ev.notBeforeMs,
        proof: ev.proofOfPossession }))
        throw new Error(`event ${ev.seq}: proof of possession invalid for key ${k.keyId}`);
      keys.set(slot, { role: ev.role, subjectId: ev.subjectId, key: k,
        notBeforeMs: ev.notBeforeMs, supersededAtMs: null,
        revokedAtMs: null, compromisedSinceMs: null, revokeReason: null });
    } else if (ev.type === 'rotate') {
      const from = keys.get(id(ev.role, ev.subjectId, ev.fromKeyId));
      if (!from) throw new Error(`event ${ev.seq}: rotate of unknown key ${ev.fromKeyId}`);
      if (from.revokedAtMs != null)
        throw new Error(`event ${ev.seq}: cannot rotate revoked key ${ev.fromKeyId}; register a fresh key instead`);
      if (from.supersededAtMs != null)
        throw new Error(`event ${ev.seq}: key ${ev.fromKeyId} already superseded`);
      if (!(ev.effectiveAtMs > from.notBeforeMs))
        throw new Error(`event ${ev.seq}: rotation effectiveAtMs must be after the old key's notBeforeMs`);
      const to = normalizeKey(ev.toKey);
      if (to.keyId !== ev.toKey.keyId) throw new Error(`event ${ev.seq}: keyId mismatch`);
      if (to.keyId === ev.fromKeyId)
        throw new Error(`event ${ev.seq}: rotation to the same key is not a rotation`);
      const slot = id(ev.role, ev.subjectId, to.keyId);
      if (keys.has(slot))
        throw new Error(`event ${ev.seq}: replacement key ${to.keyId} already registered`);
      if (!verifyPossession({ registryId: doc.registryId, role: ev.role,
        subjectId: ev.subjectId, key: to, validFromMs: ev.effectiveAtMs,
        proof: ev.proofOfPossession }))
        throw new Error(`event ${ev.seq}: proof of possession invalid for replacement key ${to.keyId}`);
      from.supersededAtMs = ev.effectiveAtMs;
      keys.set(slot, { role: ev.role, subjectId: ev.subjectId, key: to,
        notBeforeMs: ev.effectiveAtMs, supersededAtMs: null,
        revokedAtMs: null, compromisedSinceMs: null, revokeReason: null });
    } else if (ev.type === 'revoke') {
      const st = keys.get(id(ev.role, ev.subjectId, ev.keyId));
      if (!st) throw new Error(`event ${ev.seq}: revoke of unknown key ${ev.keyId}`);
      if (st.revokedAtMs != null)
        throw new Error(`event ${ev.seq}: key ${ev.keyId} already revoked`);
      if (ev.compromisedSinceMs != null
          && !(ev.compromisedSinceMs >= st.notBeforeMs
               && ev.compromisedSinceMs <= ev.effectiveAtMs))
        throw new Error(`event ${ev.seq}: compromisedSinceMs outside the key's lifetime`);
      st.revokedAtMs = ev.effectiveAtMs;
      st.compromisedSinceMs = ev.compromisedSinceMs ?? null;
      st.revokeReason = ev.reason ?? null;
    } else {
      throw new Error(`event ${ev.seq}: unknown event type ${ev.type}`);
    }
  }
  return keys;
}

function appendEvent(doc, event, adminPrivateKey) {
  const next = structuredClone(doc);
  const seq = next.events.length;
  const prevHash = seq === 0 ? genesisHash(next.registryId)
    : next.events[seq - 1].hash;
  const body = { seq, prevHash, ...event };
  body.hash = eventHash(body);
  // Validate semantics BEFORE signing: an invalid transition must
  // never acquire a valid admin signature.
  replayEvents({ ...next, events: [...next.events, body] });
  body.adminSignature = signOperatorPayload(
    KEY_REGISTRY_DOMAIN, body, adminPrivateKey);
  if (body.adminSignature.publicKeyHex !== next.adminPublicKeyHex)
    throw new TypeError('admin private key does not match the registry adminPublicKeyHex');
  next.events.push(body);
  return next;
}

const requireFields = (obj, fields, what) => {
  for (const f of fields)
    if (obj?.[f] == null || obj[f] === '')
      throw new TypeError(`${what} requires ${f}`);
};

/** Register a trusted key. Returns a NEW registry document. */
export function registerOperatorKey(doc,
  { role, subjectId, key, notBeforeMs = Date.now(), proofOfPossession,
    recordedAtMs = Date.now() } = {}, { adminPrivateKey } = {}) {
  requireFields({ role, subjectId }, ['role', 'subjectId'], 'registerOperatorKey');
  const k = normalizeKey(key);
  return appendEvent(doc, { type: 'register', role, subjectId, key: k,
    notBeforeMs, proofOfPossession: proofOfPossession ?? null, recordedAtMs },
    adminPrivateKey);
}

/** Rotate: old key valid before effectiveAtMs, new key from then on. */
export function rotateOperatorKey(doc,
  { role, subjectId, fromKeyId, toKey, effectiveAtMs = Date.now(),
    proofOfPossession, reason = null, recordedAtMs = Date.now() } = {},
  { adminPrivateKey } = {}) {
  requireFields({ role, subjectId, fromKeyId },
    ['role', 'subjectId', 'fromKeyId'], 'rotateOperatorKey');
  const to = normalizeKey(toKey);
  return appendEvent(doc, { type: 'rotate', role, subjectId, fromKeyId,
    toKey: to, effectiveAtMs, reason,
    proofOfPossession: proofOfPossession ?? null, recordedAtMs },
    adminPrivateKey);
}

/**
 * Revoke a compromised key. compromisedSinceMs bounds retroactive
 * distrust; omit it (null) when the compromise window is unknown —
 * every document the key ever signed is then refused.
 */
export function revokeOperatorKey(doc,
  { role, subjectId, keyId, effectiveAtMs = Date.now(),
    compromisedSinceMs = null, reason = null,
    recordedAtMs = Date.now() } = {}, { adminPrivateKey } = {}) {
  requireFields({ role, subjectId, keyId },
    ['role', 'subjectId', 'keyId'], 'revokeOperatorKey');
  return appendEvent(doc, { type: 'revoke', role, subjectId, keyId,
    effectiveAtMs, compromisedSinceMs, reason, recordedAtMs },
    adminPrivateKey);
}

/**
 * Verify a registry document against the PINNED admin public key:
 * shape, hash chain, per-event admin signatures, monotonic recorded
 * times, and lifecycle transition rules. Fail-closed: without pinned
 * trust the registry proves nothing (a self-embedded admin key is
 * exactly as forgeable as a self-embedded issuer key).
 */
export function verifyOperatorKeyRegistry(doc,
  { trustedAdminPublicKeyHex = null } = {}) {
  const fail = reason => ({ ok: false, reason, keys: null });
  if (!doc || doc.kind !== 'praesidium-operator-key-registry'
      || !Array.isArray(doc.events) || !doc.registryId)
    return fail('MALFORMED_KEY_REGISTRY');
  if (!trustedAdminPublicKeyHex || !HEX64.test(trustedAdminPublicKeyHex))
    return fail('TRUSTED_REGISTRY_ADMIN_NOT_CONFIGURED');
  if (doc.adminPublicKeyHex !== trustedAdminPublicKeyHex.toLowerCase())
    return fail('REGISTRY_ADMIN_KEY_NOT_TRUSTED');
  let prevHash = genesisHash(doc.registryId);
  let prevRecorded = -Infinity;
  for (const [i, ev] of doc.events.entries()) {
    if (ev.seq !== i || ev.prevHash !== prevHash)
      return fail('KEY_REGISTRY_CHAIN_BROKEN');
    if (eventHash(ev) !== ev.hash) return fail('KEY_REGISTRY_EVENT_TAMPERED');
    const { adminSignature, ...body } = ev;
    const v = verifyOperatorPayload(KEY_REGISTRY_DOMAIN, body,
      adminSignature, trustedAdminPublicKeyHex);
    if (!v.ok) return fail(`KEY_REGISTRY_ADMIN_SIGNATURE_${v.reason}`);
    if (!(ev.recordedAtMs >= prevRecorded))
      return fail('KEY_REGISTRY_RECORDED_TIME_NOT_MONOTONIC');
    prevRecorded = ev.recordedAtMs;
    prevHash = ev.hash;
  }
  let keys;
  try { keys = replayEvents(doc); }
  catch (e) { return fail(`KEY_REGISTRY_INVALID_TRANSITION: ${e.message}`); }
  return { ok: true, reason: 'KEY_REGISTRY_VERIFIED', keys,
    headHash: prevHash, eventCount: doc.events.length };
}

/**
 * Was this key trusted to issue at atMs? Pure lifecycle judgement
 * over an already-verified registry (pass verifyOperatorKeyRegistry's
 * result, or a document + pinned admin key to verify inline).
 */
export function operatorKeyStatusAt(verifiedOrDoc,
  { role, subjectId, keyId = null, keyValue = null, atMs,
    trustedAdminPublicKeyHex = null } = {}) {
  const verified = verifiedOrDoc?.keys instanceof Map
    ? verifiedOrDoc
    : verifyOperatorKeyRegistry(verifiedOrDoc, { trustedAdminPublicKeyHex });
  if (!verified.ok)
    return { trusted: false, status: 'registry-unverified',
      reasons: [verified.reason] };
  // Identity is derived from keyValue when present; a supplied
  // keyId that does not recompute from it is tampering (e.g. dodging
  // a revocation), refused rather than honoured.
  const derivedId = keyValue != null ? operatorKeyId(
    keyValue.length === 64 ? keyValue.toLowerCase() : keyValue) : null;
  if (derivedId != null && keyId != null && keyId !== derivedId)
    return { trusted: false, status: 'unknown',
      reasons: ['KEY_ID_MISMATCH'] };
  const id = derivedId ?? keyId;
  const st = verified.keys.get(`${role}|${subjectId}|${id}`);
  if (!st) return { trusted: false, status: 'unknown',
    reasons: ['KEY_NOT_IN_REGISTRY'] };
  if (!Number.isFinite(atMs))
    return { trusted: false, status: 'unknown',
      reasons: ['ISSUANCE_TIME_UNKNOWN'] };
  if (atMs < st.notBeforeMs)
    return { trusted: false, status: 'not-yet-valid',
      reasons: ['KEY_NOT_YET_VALID_AT_ISSUANCE'], key: st.key };
  if (st.revokedAtMs != null) {
    if (st.compromisedSinceMs == null)
      return { trusted: false, status: 'revoked',
        reasons: ['KEY_REVOKED_RETROACTIVE'], key: st.key };
    if (atMs >= st.compromisedSinceMs)
      return { trusted: false, status: 'revoked',
        reasons: ['KEY_COMPROMISED_AT_ISSUANCE'], key: st.key };
    return { trusted: true, status: 'revoked-after-issuance',
      reasons: ['KEY_LATER_REVOKED_ISSUED_BEFORE_COMPROMISE'], key: st.key };
  }
  if (st.supersededAtMs != null && atMs >= st.supersededAtMs)
    return { trusted: false, status: 'superseded',
      reasons: ['KEY_SUPERSEDED_AT_ISSUANCE_ROTATED'], key: st.key };
  return { trusted: true,
    status: st.supersededAtMs != null ? 'superseded-after-issuance' : 'active',
    reasons: [st.supersededAtMs != null
      ? 'KEY_ROTATED_AFTER_ISSUANCE' : 'KEY_ACTIVE_AT_ISSUANCE'],
    key: st.key };
}

/**
 * Verify a Signed Proof Certificate against the key registry instead
 * of a static pinned-key map: registry verified against the pinned
 * admin, issuer key must have been trusted at cert.verifiedAtMs
 * (rotation/revocation windows enforced), then the certificate's own
 * digest + Ed25519 signature checked as before.
 */
export function verifyCertificateWithKeyRegistry(cert,
  { registry, trustedAdminPublicKeyHex = null, nowMs = Date.now() } = {}) {
  const verified = verifyOperatorKeyRegistry(registry,
    { trustedAdminPublicKeyHex });
  if (!verified.ok) return { result: 'INVALID', reasons: [verified.reason] };
  if (!cert?.signature?.publicKeyHex || !cert.issuerId)
    return { result: 'INVALID', reasons: ['MALFORMED_CERTIFICATE'] };
  const status = operatorKeyStatusAt(verified, {
    role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: cert.issuerId,
    keyValue: cert.signature.publicKeyHex, atMs: cert.verifiedAtMs });
  if (!status.trusted)
    return { result: 'INVALID', reasons: status.reasons,
      keyStatus: status.status };
  const inner = verifySignedCertificate(cert, {
    trustedIssuers: { [cert.issuerId]: cert.signature.publicKeyHex },
    nowMs });
  return { ...inner, reasons: [...inner.reasons, ...status.reasons],
    keyStatus: status.status };
}

/**
 * Verify a signed firewall policy against the key registry instead
 * of a static pinned-key map — the same lifecycle judgement receipt
 * issuers get (verifyCertificateWithKeyRegistry): registry verified
 * against the pinned admin, policy-signer key must have been trusted
 * at signedPolicy.issuedAtMs (not-before / rotation / revocation /
 * compromise windows), then the policy signature + expiry checked as
 * before. Fail-closed on any gap.
 */
export function verifySignedPolicyWithKeyRegistry(signedPolicy,
  { registry, trustedAdminPublicKeyHex = null, nowMs = Date.now() } = {}) {
  const verified = verifyOperatorKeyRegistry(registry,
    { trustedAdminPublicKeyHex });
  if (!verified.ok)
    return { ok: false, reason: verified.reason, policy: null };
  if (!signedPolicy?.signature?.publicKeyHex || !signedPolicy.signerId)
    return { ok: false, reason: 'MALFORMED_SIGNED_POLICY', policy: null };
  const status = operatorKeyStatusAt(verified, {
    role: KEY_ROLES.POLICY_SIGNER, subjectId: signedPolicy.signerId,
    keyValue: signedPolicy.signature.publicKeyHex,
    atMs: signedPolicy.issuedAtMs });
  if (!status.trusted)
    return { ok: false, reason: status.reasons[0], policy: null,
      keyStatus: status.status };
  const inner = verifySignedPolicy(signedPolicy, {
    trustedPolicySigners: {
      [signedPolicy.signerId]: signedPolicy.signature.publicKeyHex },
    nowMs });
  return { ...inner, keyStatus: status.status,
    keyReasons: status.reasons };
}

/**
 * Attribute an Evidence Registry anchor to the authorizer key trusted
 * at anchor time. anchor = { authorizerId, authorizerAddress,
 * anchoredAtMs } (anchoredAtMs from ledger close time when available;
 * an off-chain claimed time is weaker — see module header). The
 * contract enforces append authorization on-chain; this is the
 * verifier-side trust judgement across rotation/revocation.
 */
export function verifyAuthorizerAnchor(anchor,
  { registry, trustedAdminPublicKeyHex = null } = {}) {
  const verified = verifyOperatorKeyRegistry(registry,
    { trustedAdminPublicKeyHex });
  if (!verified.ok) return { ok: false, reasons: [verified.reason] };
  if (!anchor?.authorizerId || !anchor?.authorizerAddress)
    return { ok: false, reasons: ['MALFORMED_ANCHOR_ATTRIBUTION'] };
  const status = operatorKeyStatusAt(verified, {
    role: KEY_ROLES.EVIDENCE_AUTHORIZER, subjectId: anchor.authorizerId,
    keyValue: anchor.authorizerAddress, atMs: anchor.anchoredAtMs });
  return { ok: status.trusted, reasons: status.reasons,
    keyStatus: status.status };
}

/**
 * File-backed registry: cross-process lock + atomic replace (same
 * mechanism as the shared burn registry). The admin private key is
 * supplied per operation and never stored in the file; the file
 * carries only public keys, proofs of possession, and admin
 * signatures, and is safe to publish for verifiers.
 */
export class FileOperatorKeyRegistry {
  #file;
  constructor(file) { this.#file = file;
    // Single-host file document; multi-host: PostgresSecurityRegistries
    // operator-key-registry CAS store (version-checked updates).
    brandCapability(this, { persistent: true, durable: true,
      scope: 'single-host-file' }); }

  static create(file, { registryId, adminId, adminPrivateKey,
    createdAtMs = Date.now() } = {}) {
    const doc = createOperatorKeyRegistry(
      { registryId, adminId, adminPrivateKey, createdAtMs });
    withFileLockSync(file, () => {
      if (existsSync(file))
        throw new Error(`operator key registry already exists (refusing to overwrite history): ${file}`);
      atomicWriteJson(file, doc);
    });
    return new FileOperatorKeyRegistry(file);
  }

  #read() {
    let doc;
    try { doc = JSON.parse(readFileSync(this.#file, 'utf8')); }
    catch { throw new Error(`operator key registry unreadable (fail-closed): ${this.#file}`); }
    if (doc?.kind !== 'praesidium-operator-key-registry')
      throw new Error('operator key registry malformed (fail-closed)');
    return doc;
  }

  #mutate(fn) {
    return withFileLockSync(this.#file, () => {
      const next = fn(this.#read());
      atomicWriteJson(this.#file, next);
      return next;
    });
  }

  document() { return this.#read(); }
  register(args, opts) {
    return this.#mutate(doc => registerOperatorKey(doc, args, opts));
  }
  rotate(args, opts) {
    return this.#mutate(doc => rotateOperatorKey(doc, args, opts));
  }
  revoke(args, opts) {
    return this.#mutate(doc => revokeOperatorKey(doc, args, opts));
  }
  verify(opts) { return verifyOperatorKeyRegistry(this.#read(), opts); }
}

/**
 * Key-status checker for durable signing authorizations (Fase 4):
 * returns the `keyStatusCheck` function consumeSigningAuthorization /
 * verifySigningAuthorization (src/signing-gate.mjs) expect, backed by
 * this registry verified against the pinned admin key. Pass either a
 * registry document + trustedAdminPublicKeyHex (verified once here;
 * a registry that does not verify yields a checker that trusts
 * nothing, fail-closed) or an already-verified registry result.
 * Rebuild the checker after appending rotation/revocation events so
 * consumption sees the latest lifecycle state — a checker built from
 * a stale document cannot know about a later revocation.
 */
export function signingAuthorizerStatusCheck(verifiedOrDoc,
    { trustedAdminPublicKeyHex = null } = {}) {
  const verified = verifiedOrDoc?.keys instanceof Map
    ? verifiedOrDoc
    : verifyOperatorKeyRegistry(verifiedOrDoc, { trustedAdminPublicKeyHex });
  return ({ subjectId, keyValue = null, keyId = null, atMs } = {}) => {
    if (!verified.ok)
      return { trusted: false, status: 'registry-unverified',
        reasons: [verified.reason] };
    return operatorKeyStatusAt(verified, {
      role: KEY_ROLES.SIGNING_AUTHORIZER, subjectId, keyValue, keyId, atMs });
  };
}

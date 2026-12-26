// Authenticated operator surfaces (P0, 25 Dec 2026): Ed25519-signed
// proof certificates, approvals, and policies.
//
// Why this exists: a SHA-256 digest over a certificate body is NOT a
// signature — anyone can edit the body and recompute the digest. The
// same held for firewall approvals (plain strings anyone could type)
// and policies (unsigned objects anyone could swap). This module
// closes those gaps with real Ed25519 signatures (node:crypto):
//
//  * Signing keys live OUTSIDE the repo (operator vault / env / file
//    path supplied by the operator). Nothing here generates-and-stores
//    a production key, logs key material, or embeds a default key.
//  * Verification is independent: a verifier needs only the signed
//    document plus the trusted public key (hex) pinned out-of-band.
//    A signature that merely matches a public key embedded in the
//    document itself proves nothing, so verification FAILS CLOSED
//    unless the embedded key equals the pinned trusted key for the
//    named issuer/approver/signer.
//  * Approvals are bound to one subject fingerprint + policy digest,
//    carry a nonce + expiry, and are replay-checked by the caller via
//    a nonce registry (see ApprovalReplayRegistry; a file-backed
//    registry for cross-restart replay defence lives in
//    src/persistent-recovery.mjs).
import {
  createHash, createPrivateKey, createPublicKey, generateKeyPairSync,
  randomUUID, sign as cryptoSign, verify as cryptoVerify,
} from 'node:crypto';
import { canonicalJson } from './chain.mjs';
import { brandCapability, isBrandedAsync, isThenable, discardThenable } from './capability.mjs';

const sha256 = s => createHash('sha256').update(s, 'utf8').digest('hex');
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

/** Raw 32-byte Ed25519 public key (hex) from a KeyObject or PEM. */
export function ed25519PublicKeyHex(key) {
  const pub = key?.type === 'private' ? createPublicKey(key)
    : key?.type === 'public' ? key
    : createPublicKey(key);
  if (pub.asymmetricKeyType !== 'ed25519')
    throw new TypeError('operator key must be Ed25519');
  const jwk = pub.export({ format: 'jwk' });
  return Buffer.from(jwk.x, 'base64url').toString('hex');
}

function publicKeyObjectFromHex(hex) {
  return createPublicKey({ key: {
    kty: 'OKP', crv: 'Ed25519',
    x: Buffer.from(hex, 'hex').toString('base64url'),
  }, format: 'jwk' });
}

function privateKeyObject(privateKey) {
  if (!privateKey)
    throw new TypeError('operator private key is required (no default key exists; supply it from outside the repo)');
  const key = privateKey?.type === 'private' ? privateKey
    : createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== 'ed25519')
    throw new TypeError('operator private key must be Ed25519');
  return key;
}

/**
 * Generate an operator Ed25519 keypair. The caller owns storage: put
 * privateKeyPem in a vault/secret store OUTSIDE the repo, pin
 * publicKeyHex in verifier configuration. Never commit the PEM.
 */
export function generateOperatorKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const publicKeyHex = ed25519PublicKeyHex(publicKey);
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicKeyHex,
    keyId: operatorKeyIdOf(publicKeyHex),
  };
}

/**
 * Load an operator private key PEM from the environment
 * (PRAESIDIUM_OPERATOR_PRIVATE_KEY_PEM). Returns null when unset so
 * callers fail closed instead of signing with anything implicit.
 * The value is never logged or returned anywhere else.
 */
export function operatorPrivateKeyFromEnv(env = process.env) {
  const pem = env?.PRAESIDIUM_OPERATOR_PRIVATE_KEY_PEM;
  if (!pem) return null;
  return privateKeyObject(pem.replace(/\\n/g, '\n'));
}

/** Domain-separated signing message: domain + canonical JSON payload. */
export const operatorSigningMessage = (domain, payload) =>
  `stellar-praesidium/${domain}/v1\n` + canonicalJson(payload);

/** Sign a payload; returns the signature block embedded in documents. */
/** keyId is DERIVED from the public key, never caller-asserted:
 *  sha256(publicKeyHex).slice(0,16). A signature block whose keyId
 *  does not recompute from its publicKeyHex is tampered. */
export const operatorKeyIdOf = publicKeyHex =>
  sha256(String(publicKeyHex ?? '').toLowerCase()).slice(0, 16);

export function signOperatorPayload(domain, payload, privateKey) {
  const key = privateKeyObject(privateKey);
  const publicKeyHex = ed25519PublicKeyHex(key);
  const signatureHex = cryptoSign(
    null, Buffer.from(operatorSigningMessage(domain, payload), 'utf8'), key)
    .toString('hex');
  return { algorithm: 'Ed25519', publicKeyHex, signatureHex,
    keyId: operatorKeyIdOf(publicKeyHex) };
}

/**
 * Verify a signature block against a PINNED trusted public key.
 * Fail-closed: missing/malformed block, unpinned trust, key mismatch,
 * or bad cryptography all return ok:false with a reason.
 */
export function verifyOperatorPayload(domain, payload, signature, trustedPublicKeyHex) {
  if (!signature || typeof signature !== 'object')
    return { ok: false, reason: 'MISSING_SIGNATURE' };
  if (signature.algorithm !== 'Ed25519')
    return { ok: false, reason: 'UNSUPPORTED_SIGNATURE_ALGORITHM' };
  if (!HEX64.test(signature.publicKeyHex ?? '')
      || !HEX128.test(signature.signatureHex ?? ''))
    return { ok: false, reason: 'MALFORMED_SIGNATURE' };
  if (!trustedPublicKeyHex || !HEX64.test(trustedPublicKeyHex))
    return { ok: false, reason: 'TRUSTED_PUBLIC_KEY_NOT_CONFIGURED' };
  if (signature.publicKeyHex !== trustedPublicKeyHex.toLowerCase())
    return { ok: false, reason: 'SIGNER_KEY_NOT_TRUSTED' };
  // keyId must recompute from publicKeyHex; a tampered/foreign keyId
  // (e.g. swapped to dodge a revocation list) is refused, never
  // trusted as an identity. Absent keyId is tolerated only because
  // identity is derived from the key itself everywhere downstream.
  if (signature.keyId != null
      && signature.keyId !== operatorKeyIdOf(signature.publicKeyHex))
    return { ok: false, reason: 'KEY_ID_MISMATCH' };
  let valid = false;
  try {
    valid = cryptoVerify(null,
      Buffer.from(operatorSigningMessage(domain, payload), 'utf8'),
      publicKeyObjectFromHex(trustedPublicKeyHex),
      Buffer.from(signature.signatureHex, 'hex'));
  } catch { valid = false; }
  return valid ? { ok: true, reason: 'SIGNATURE_VERIFIED' }
    : { ok: false, reason: 'SIGNATURE_INVALID' };
}

// ---------------------------------------------------------------------
// Signed Proof Certificate (P0-1)
// ---------------------------------------------------------------------

export const CERTIFICATE_DOMAIN = 'proof-certificate';

/** Exact payload a certificate issuer signs (body + its digest). */
export const certificateSigningPayload = cert => {
  const { signature, ...body } = cert;
  return body;
};

/**
 * Issue an Ed25519-signed proof-of-payment certificate. A signer is
 * REQUIRED: an unsigned digest-only certificate is forgeable by
 * recomputing the digest, so this function refuses to mint one.
 * signer = { issuerId, privateKey } with the key held outside the repo.
 */
export function issueSignedCertificate(
  { txHash, network, ledger, reservationId, asset, amount, destination,
    status, evidenceHash, verifiedAtMs = Date.now(), expiresAtMs = null,
    certificateId = randomUUID() } = {},
  { signer } = {}) {
  if (!signer?.issuerId || !signer?.privateKey)
    throw new TypeError('issueSignedCertificate requires signer {issuerId, privateKey}; unsigned digest-only certificates are forgeable and are no longer issued');
  const body = { v: 2, certificateId, txHash, network, ledger,
    reservationId, asset, amount,
    destinationHash: sha256(destination || ''), status, evidenceHash,
    verifiedAtMs, expiresAtMs, issuerId: signer.issuerId };
  body.digest = sha256(canonicalJson(body));
  return { ...body,
    signature: signOperatorPayload(CERTIFICATE_DOMAIN, body, signer.privateKey) };
}

/**
 * Independently verify a signed certificate: digest recomputation,
 * Ed25519 signature against the pinned issuer key, and expiry.
 * trustedIssuers = { [issuerId]: publicKeyHex } pinned out-of-band.
 * Without pinned trust the result is INVALID (fail-closed) — a
 * self-embedded key proves nothing.
 */
export function verifySignedCertificate(cert,
  { trustedIssuers = null, nowMs = Date.now() } = {}) {
  if (!cert || typeof cert !== 'object')
    return { result: 'INVALID', reasons: ['MALFORMED_CERTIFICATE'] };
  if (!cert.signature)
    return { result: 'INVALID',
      reasons: ['UNSIGNED_CERTIFICATE_DIGEST_IS_NOT_A_SIGNATURE'] };
  if (!cert.digest)
    return { result: 'INVALID', reasons: ['MISSING_DIGEST'] };
  const { signature, digest, ...body } = cert;
  if (sha256(canonicalJson(body)) !== digest)
    return { result: 'INVALID', reasons: ['TAMPERED_DIGEST_MISMATCH'] };
  if (!Number.isFinite(nowMs))
    return { result: 'INVALID', reasons: ['MALFORMED_CLOCK'] };
  const trusted = trustedIssuers?.[cert.issuerId];
  if (!trusted)
    return { result: 'INVALID',
      reasons: ['TRUSTED_ISSUER_NOT_CONFIGURED'] };
  const v = verifyOperatorPayload(
    CERTIFICATE_DOMAIN, { ...body, digest }, signature, trusted);
  if (!v.ok) return { result: 'INVALID', reasons: [v.reason] };
  if (cert.expiresAtMs != null && (!Number.isFinite(cert.expiresAtMs)
      || nowMs > cert.expiresAtMs))
    return { result: 'INVALID', reasons: ['CERTIFICATE_EXPIRED'] };
  return { result: 'VERIFIED',
    reasons: ['ED25519_SIGNATURE_VERIFIED', 'DIGEST_MATCHES'],
    issuerId: cert.issuerId };
}

// ---------------------------------------------------------------------
// Authenticated Approval & Policy (P0-2)
// ---------------------------------------------------------------------

export const APPROVAL_DOMAIN = 'approval';
export const POLICY_DOMAIN = 'policy';

/** Digest binding an approval to the exact policy it was granted under. */
export const policyDigestOf = policy =>
  sha256(operatorSigningMessage(POLICY_DOMAIN, policy ?? {}));

/**
 * Issue an authenticated approval: Ed25519-signed, bound to one
 * subject fingerprint (e.g. transactionFingerprint) and one policy
 * digest, with a unique nonce and a mandatory expiry. A plain string
 * "approval" is not an approval and counts for nothing downstream.
 */
export function issueApproval(
  { approverId, subjectFingerprint, policyDigest = null,
    decision = 'APPROVE', issuedAtMs = Date.now(),
    expiresAtMs, nonce = randomUUID() } = {},
  { privateKey } = {}) {
  if (!approverId) throw new TypeError('issueApproval requires approverId');
  if (!subjectFingerprint)
    throw new TypeError('issueApproval requires subjectFingerprint (approvals are bound to one subject, never blanket)');
  if (!Number.isFinite(issuedAtMs)
      || !Number.isFinite(expiresAtMs) || expiresAtMs <= issuedAtMs)
    throw new TypeError('issueApproval requires expiresAtMs after issuedAtMs (approvals must expire)');
  const body = { v: 1, kind: 'praesidium-approval', approverId,
    subjectFingerprint, policyDigest, decision, issuedAtMs,
    expiresAtMs, nonce };
  return { ...body,
    signature: signOperatorPayload(APPROVAL_DOMAIN, body, privateKey) };
}

/**
 * Verify one approval against pinned approver keys, the expected
 * subject/policy binding, expiry, and (when supplied) a replay
 * registry. Pure check: it does NOT consume the nonce; the caller
 * records it via registry.record(approval) once the approval is
 * actually relied upon, so a rejected attempt cannot burn a nonce.
 */
export function verifyApproval(approval,
  { trustedApprovers = null, subjectFingerprint = null,
    policyDigest = null, nowMs = Date.now(), replayRegistry = null } = {}) {
  if (!approval || typeof approval !== 'object'
      || approval.kind !== 'praesidium-approval')
    return { ok: false, reason: 'NOT_AN_AUTHENTICATED_APPROVAL' };
  if (approval.decision !== 'APPROVE')
    return { ok: false, reason: 'APPROVAL_DECISION_NOT_APPROVE' };
  if (!Number.isFinite(nowMs))
    return { ok: false, reason: 'MALFORMED_CLOCK' };
  if (replayRegistry != null && isBrandedAsync(replayRegistry))
    return { ok: false, reason: 'ASYNC_REPLAY_REGISTRY_REQUIRES_ASYNC_API' };
  const trusted = trustedApprovers?.[approval.approverId];
  if (!trusted)
    return { ok: false, reason: 'TRUSTED_APPROVER_NOT_CONFIGURED' };
  const { signature, ...body } = approval;
  const v = verifyOperatorPayload(APPROVAL_DOMAIN, body, signature, trusted);
  if (!v.ok) return { ok: false, reason: v.reason };
  if (subjectFingerprint != null
      && approval.subjectFingerprint !== subjectFingerprint)
    return { ok: false, reason: 'APPROVAL_SUBJECT_MISMATCH' };
  if (policyDigest != null && approval.policyDigest !== policyDigest)
    return { ok: false, reason: 'APPROVAL_POLICY_MISMATCH' };
  if (!Number.isFinite(approval.expiresAtMs) || nowMs > approval.expiresAtMs)
    return { ok: false, reason: 'APPROVAL_EXPIRED' };
  if (Number.isFinite(approval.issuedAtMs) && approval.issuedAtMs > nowMs)
    return { ok: false, reason: 'APPROVAL_NOT_YET_VALID' };
  if (replayRegistry != null) {
    if (typeof replayRegistry.has !== 'function')
      return { ok: false, reason: 'REPLAY_REGISTRY_MALFORMED' };
    let seen;
    try { seen = replayRegistry.has(approval); }
    catch { return { ok: false, reason: 'REPLAY_REGISTRY_UNAVAILABLE' }; }
    if (isThenable(seen)) {
      discardThenable(seen);
      return { ok: false, reason: 'ASYNC_REPLAY_REGISTRY_REQUIRES_ASYNC_API' };
    }
    if (seen) return { ok: false, reason: 'APPROVAL_REPLAYED' };
  }
  return { ok: true, reason: 'APPROVAL_VERIFIED',
    approverId: approval.approverId, nonce: approval.nonce,
    keyId: operatorKeyIdOf(approval.signature.publicKeyHex) };
}

/** Async twin of verifyApproval for PostgreSQL (async) replay
 *  registries: identical checks, registry has() is awaited. The sync
 *  verifyApproval refuses async registries fail-closed instead of
 *  treating a pending Promise as a replay verdict. */
export async function verifyApprovalAsync(approval, opts = {}) {
  const { replayRegistry = null } = opts;
  if (!replayRegistry) return verifyApproval(approval, opts);
  if (typeof replayRegistry.has !== 'function')
    return { ok: false, reason: 'REPLAY_REGISTRY_MALFORMED' };
  // Run every non-registry check synchronously first (registry
  // omitted), then await the replay check: a rejected approval
  // never touches registry state.
  const v = verifyApproval(approval, { ...opts, replayRegistry: null });
  if (!v.ok) return v;
  let seen;
  try { seen = await replayRegistry.has(approval); }
  catch { return { ok: false, reason: 'REPLAY_REGISTRY_UNAVAILABLE' }; }
  if (seen) return { ok: false, reason: 'APPROVAL_REPLAYED' };
  return v;
}

/**
 * In-memory approval nonce registry (single process). For replay
 * defence across restarts use FileApprovalReplayRegistry from
 * src/persistent-recovery.mjs.
 */
export class ApprovalReplayRegistry {
  constructor(nonces = []) { this.nonces = new Set(nonces);
    brandCapability(this, { scope: 'in-process-memory' }); }
  static keyOf(approval) {
    return `${approval?.approverId ?? ''}:${approval?.nonce ?? ''}`;
  }
  has(approval) { return this.nonces.has(ApprovalReplayRegistry.keyOf(approval)); }
  record(approval) {
    const key = ApprovalReplayRegistry.keyOf(approval);
    if (this.nonces.has(key)) return false;
    this.nonces.add(key);
    return true;
  }
  export() { return [...this.nonces].sort(); }
}

/**
 * Sign a firewall policy so a swapped/edited policy is detectable.
 * Returns { v, kind, signerId, policy, issuedAtMs, expiresAtMs,
 * signature }. The policy inside is plain JSON data.
 */
export function signPolicy(policy,
  { signerId, privateKey, issuedAtMs = Date.now(), expiresAtMs = null } = {}) {
  if (!signerId) throw new TypeError('signPolicy requires signerId');
  if (!policy || typeof policy !== 'object')
    throw new TypeError('signPolicy requires a policy object');
  if (!Number.isFinite(issuedAtMs))
    throw new TypeError('signPolicy requires a finite issuedAtMs');
  if (expiresAtMs != null
      && (!Number.isFinite(expiresAtMs) || expiresAtMs <= issuedAtMs))
    throw new TypeError('signPolicy expiresAtMs must be after issuedAtMs');
  const body = { v: 1, kind: 'praesidium-signed-policy', signerId,
    policy, issuedAtMs, expiresAtMs };
  return { ...body,
    signature: signOperatorPayload(POLICY_DOMAIN, body, privateKey) };
}

/**
 * Verify a signed policy against pinned signer keys + expiry.
 * Returns { ok, policy } or { ok:false, reason, policy:null } —
 * callers must fail closed on !ok and never fall back to the
 * unverified policy body.
 */
export function verifySignedPolicy(signedPolicy,
  { trustedPolicySigners = null, nowMs = Date.now() } = {}) {
  if (!signedPolicy || typeof signedPolicy !== 'object'
      || signedPolicy.kind !== 'praesidium-signed-policy')
    return { ok: false, reason: 'NOT_A_SIGNED_POLICY', policy: null };
  if (!Number.isFinite(nowMs))
    return { ok: false, reason: 'MALFORMED_CLOCK', policy: null };
  const entry = trustedPolicySigners?.[signedPolicy.signerId];
  if (!entry)
    return { ok: false, reason: 'TRUSTED_POLICY_SIGNER_NOT_CONFIGURED',
      policy: null };
  // Key lifecycle, same entry shape and semantics as receipt issuers
  // (verifySignedReceipt): a pinned signer may be a plain public-key
  // hex string, or { publicKeyHex, validFromMs, validUntilMs,
  // revokedAtMs }. Validity window is judged at policy issuance;
  // revocation is judged at verification time, so a revoked policy
  // key stops authorizing immediately (fail-closed).
  const trusted = typeof entry === 'string' ? entry : entry.publicKeyHex;
  if (!Number.isFinite(signedPolicy.issuedAtMs))
    return { ok: false, reason: 'SIGNED_POLICY_ISSUED_AT_UNKNOWN',
      policy: null };
  if (signedPolicy.issuedAtMs > nowMs)
    return { ok: false, reason: 'SIGNED_POLICY_NOT_YET_VALID',
      policy: null };
  if (typeof entry === 'object') {
    if ([entry.revokedAtMs, entry.validFromMs, entry.validUntilMs]
        .some(v => v != null && !Number.isFinite(v)))
      return { ok: false, reason: 'POLICY_SIGNER_KEY_WINDOW_MALFORMED',
        policy: null };
    if (entry.revokedAtMs != null && nowMs >= entry.revokedAtMs)
      return { ok: false, reason: 'POLICY_SIGNER_KEY_REVOKED',
        policy: null };
    if (entry.validFromMs != null
        && signedPolicy.issuedAtMs < entry.validFromMs)
      return { ok: false, reason: 'POLICY_ISSUED_BEFORE_KEY_VALIDITY',
        policy: null };
    if (entry.validUntilMs != null
        && signedPolicy.issuedAtMs > entry.validUntilMs)
      return { ok: false, reason: 'POLICY_ISSUED_AFTER_KEY_VALIDITY',
        policy: null };
  }
  const { signature, ...body } = signedPolicy;
  const v = verifyOperatorPayload(POLICY_DOMAIN, body, signature, trusted);
  if (!v.ok) return { ok: false, reason: v.reason, policy: null };
  if (signedPolicy.expiresAtMs != null
      && (!Number.isFinite(signedPolicy.expiresAtMs)
        || signedPolicy.expiresAtMs <= signedPolicy.issuedAtMs))
    return { ok: false, reason: 'SIGNED_POLICY_EXPIRY_MALFORMED',
      policy: null };
  if (signedPolicy.expiresAtMs != null && nowMs > signedPolicy.expiresAtMs)
    return { ok: false, reason: 'SIGNED_POLICY_EXPIRED', policy: null };
  return { ok: true, reason: 'POLICY_SIGNATURE_VERIFIED',
    policy: signedPolicy.policy, signerId: signedPolicy.signerId };
}

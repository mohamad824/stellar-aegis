// Aegis Verify payment receipts — JS transport mirror of the Rust
// kernel receipt (rust/src/receipt.rs): identical canonical
// serialization (fixed field order, length-prefixed fields) and
// SHA-256 integrity, so a receipt sealed here verifies in Rust and
// vice versa. The Rust kernel remains the authoritative decision
// engine; this module only binds and verifies evidence records.
import { sha256Hex } from './sha256.mjs';
import { brandCapability } from './capability.mjs';

/** Stellar tx hashes are 64-hex; normalize case so the same ledger
 *  operation cannot claim two identities via upper/lowercase. */
export const normalizeTransactionHash = h =>
  typeof h === 'string' && /^[0-9a-fA-F]{64}$/.test(h) ? h.toLowerCase() : h;

export const RECEIPT_STATUSES = ['PROPOSED', 'EXECUTED', 'VERIFIED', 'FAILED', 'UNKNOWN'];

const encoder = new TextEncoder();
function pushField(parts, value) {
  const bytes = encoder.encode(String(value ?? ''));
  const len = new Uint8Array(8);
  new DataView(len.buffer).setBigUint64(0, BigInt(bytes.length));
  parts.push(len, bytes);
}

export function canonicalReceiptBytes(r) {
  const parts = [];
  pushField(parts, 'stellar-aegis/payment-receipt/v1');
  for (const value of [
    r.paymentId, r.sender, r.destination, r.asset, r.amount, r.memo ?? '',
    r.idempotencyKey ?? '', r.preflightVerdict, r.finalGateResult, r.status,
    r.transactionHash ?? '',
    r.operationIndex == null ? '' : String(r.operationIndex),
    r.ledger == null ? '' : String(r.ledger),
    r.ledgerVerificationResult,
  ]) pushField(parts, value);
  const actions = r.recoveryActions || [];
  pushField(parts, String(actions.length));
  for (const action of actions) pushField(parts, action);
  for (const value of [
    r.reconciliationResult, String(r.issuedAtMs),
    String(r.evidenceFetchedAtMs), String(r.evidenceFreshnessMs),
  ]) pushField(parts, value);
  const out = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
  let off = 0; for (const b of parts) { out.set(b, off); off += b.length; }
  return out;
}

export function receiptDigest(r) {
  return sha256Hex(canonicalReceiptBytes(r));
}

export function sealReceipt(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)
      || (r.recoveryActions != null
        && (!Array.isArray(r.recoveryActions)
          || r.recoveryActions.some(a => typeof a !== 'string'))))
    throw new TypeError(
      'receipt must be an object with recoveryActions as an array of strings');
  const sealed = { ...r, recoveryActions: [...(r.recoveryActions || [])],
    transactionHash: normalizeTransactionHash(r.transactionHash ?? null) };
  sealed.integrityDigest = receiptDigest(sealed);
  return sealed;
}

const stroops = value => {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(value ?? ''));
  return m ? BigInt(m[1]) * 10000000n + BigInt((m[2] || '').padEnd(7, '0') || '0') : null;
};

export function verifyReceipt(r, expectedDigest = null) {
  const fail = detail => ({ ok: false, detail });
  if (!r || typeof r !== 'object' || Array.isArray(r)
      || !r.paymentId || !r.sender || !r.destination || !r.asset) {
    return fail('receipt identity fields must be non-empty');
  }
  // Strict field types (Rust PaymentReceipt parity): type-confused
  // receipts (numeric paymentId, object memo, string timestamps,
  // string recoveryActions) must fail closed, never verify via
  // String() coercion in the canonical serialization, and never
  // throw on a non-iterable recoveryActions.
  const isStr = v => typeof v === 'string';
  const isOptStr = v => v == null || isStr(v);
  if (![r.paymentId, r.sender, r.destination, r.asset, r.amount,
      r.ledgerVerificationResult, r.reconciliationResult].every(isStr)
      || !isOptStr(r.memo) || !isOptStr(r.idempotencyKey)
      || !isOptStr(r.transactionHash)
      || (r.recoveryActions != null
        && (!Array.isArray(r.recoveryActions)
          || r.recoveryActions.some(a => !isStr(a))))
      || ![r.issuedAtMs, r.evidenceFetchedAtMs, r.evidenceFreshnessMs]
        .every(v => Number.isInteger(v) && v >= 0)) {
    return fail('receipt fields must carry their canonical types '
      + '(strings, string arrays, integer millisecond timestamps)');
  }
  if (!RECEIPT_STATUSES.includes(r.status)) return fail('unknown receipt status');
  if (stroops(r.amount) === null || stroops(r.amount) <= 0n) {
    return fail('receipt amount must be a positive Stellar amount');
  }
  // Closed vocabularies + empty-but-present optionals (Rust parity):
  // garbage verdict/gate strings and ''-vs-absent ambiguity fail closed.
  if (r.idempotencyKey === '' || r.transactionHash === '')
    return fail('receipt optional identity fields must be absent or non-empty');
  if (!['GO', 'RISKY', 'WILL FAIL'].includes(r.preflightVerdict))
    return fail('receipt preflight verdict is not a known verdict');
  if (!['READY FOR HUMAN SIGNING', 'DRAFT — DO NOT SIGN'].includes(r.finalGateResult))
    return fail('receipt final gate result is not a known gate label');
  if (r.operationIndex != null && (!Number.isInteger(r.operationIndex)
      || r.operationIndex < 0 || r.operationIndex >= 100))
    return fail('receipt operation index out of range (max 100 operations)');
  if (r.ledger != null && (!Number.isInteger(r.ledger) || r.ledger <= 0))
    return fail('receipt ledger must be positive when present');
  if (!(r.issuedAtMs >= 0) || !(r.evidenceFetchedAtMs >= 0)
    || !(r.evidenceFreshnessMs >= 0)
    || r.evidenceFetchedAtMs > r.issuedAtMs
    || r.issuedAtMs - r.evidenceFetchedAtMs > r.evidenceFreshnessMs) {
    return fail('receipt evidence is stale or timestamps are inconsistent');
  }
  if (r.status === 'VERIFIED') {
    if (!r.transactionHash || !Number.isInteger(r.operationIndex) || r.operationIndex < 0
      || !(r.ledger > 0) || r.ledgerVerificationResult !== 'proven'
      || r.finalGateResult !== 'READY FOR HUMAN SIGNING'
      || r.preflightVerdict === 'WILL FAIL') {
      return fail('VERIFIED receipt requires hash, operation index, ledger, proven ledger verification and a passed final gate');
    }
  } else if (r.status === 'EXECUTED') {
    if (!r.transactionHash || !Number.isInteger(r.operationIndex))
      return fail('EXECUTED receipt requires a transaction hash and operation index (an unbound hash cannot be replay-checked)');
    if (r.ledgerVerificationResult === 'proven') {
      return fail('EXECUTED with proven ledger evidence must be VERIFIED, not EXECUTED');
    }
  } else if (r.status === 'PROPOSED') {
    if (r.ledgerVerificationResult === 'proven' || r.transactionHash != null || r.ledger != null)
      return fail('a proposed action must never claim a transaction, ledger or proven settlement');
  } else if (r.ledgerVerificationResult === 'proven') {
    return fail('an unknown/failed action must never claim proven settlement');
  }
  if (!/^[0-9a-f]{64}$/.test(r.integrityDigest || '')
    || r.integrityDigest !== receiptDigest(r)) {
    return fail('receipt integrity digest mismatch (tampered or unsealed)');
  }
  if (expectedDigest && expectedDigest !== r.integrityDigest) {
    return fail('receipt digest does not match the expected published digest');
  }
  return { ok: true, digest: r.integrityDigest };
}

/// Replay detection: exact replay, payment-id conflict and one ledger
/// operation proving two payments are all rejected.
export class ReceiptReplayRegistry {
  constructor() {
    this.digests = new Set();
    this.byPayment = new Map();
    this.byOperation = new Map();
    this.byIdempotency = new Map();
    // Honest label: in-process memory only — not shared, not durable.
    brandCapability(this, { scope: 'in-process-memory' });
  }
  register(r) {
    const verdict = verifyReceipt(r);
    if (!verdict.ok) return verdict;
    // Check EVERY identity before mutating any (parity with the
    // PostgreSQL registerReceipt transaction): a rejected receipt
    // burns nothing. Previously byOperation was written before the
    // idempotency check, so a conflicting receipt partially claimed
    // the ledger operation and blocked the genuine receipt.
    if (this.digests.has(r.integrityDigest)) {
      return { ok: false, detail: 'replay: this exact receipt was already registered' };
    }
    const existing = this.byPayment.get(r.paymentId);
    if (existing && existing !== r.integrityDigest) {
      return { ok: false, detail: 'conflicting evidence: payment id already bound to a different receipt' };
    }
    const opKey = r.transactionHash && Number.isInteger(r.operationIndex)
      ? `${normalizeTransactionHash(r.transactionHash)}:${r.operationIndex}` : null;
    if (opKey) {
      const owner = this.byOperation.get(opKey);
      if (owner && owner !== r.paymentId) {
        return { ok: false, detail: 'duplicate settlement evidence: one ledger operation cannot prove two payments' };
      }
    }
    const idemKey = r.idempotencyKey ? `${r.sender}\n${r.idempotencyKey}` : null;
    if (idemKey) {
      const owner = this.byIdempotency.get(idemKey);
      if (owner && owner !== r.paymentId) {
        return { ok: false, detail: 'idempotency conflict: one sender+idempotency key cannot prove two payments' };
      }
    }
    this.digests.add(r.integrityDigest);
    this.byPayment.set(r.paymentId, r.integrityDigest);
    if (opKey) this.byOperation.set(opKey, r.paymentId);
    if (idemKey) this.byIdempotency.set(idemKey, r.paymentId);
    return { ok: true, digest: r.integrityDigest };
  }
}

// --- Issuer-signed receipts (final gap closure, 26 Dec 2026) -------
// A SHA-256 integrity digest alone is NOT authorship: anyone can edit
// a receipt and reseal it. signReceipt binds the canonical digest to
// an issuer Ed25519 key held outside the repo; verification requires
// the issuer public key pinned out-of-band and honours validity
// windows + revocation. Unsigned receipts remain integrity-only and
// verifySignedReceipt rejects them.
import { signOperatorPayload, verifyOperatorPayload } from './operator-auth.mjs';
export const RECEIPT_SIGNATURE_DOMAIN = 'payment-receipt';
export function signReceipt(r, { issuerId, privateKey } = {}) {
  if (!issuerId) throw new TypeError('signReceipt requires issuerId');
  const sealed = sealReceipt(r);
  const payload = { kind: 'praesidium-signed-receipt', issuerId,
    integrityDigest: sealed.integrityDigest, paymentId: sealed.paymentId,
    status: sealed.status, issuedAtMs: sealed.issuedAtMs };
  return { ...sealed, issuerId,
    signature: signOperatorPayload(RECEIPT_SIGNATURE_DOMAIN, payload, privateKey) };
}
export function verifySignedReceipt(r, { trustedIssuers = null, nowMs = Date.now() } = {}) {
  if (!Number.isFinite(nowMs))
    return { ok: false, result: 'FAIL', detail: 'MALFORMED_CLOCK' };
  const base = verifyReceipt(r);
  if (!base.ok) return { ok: false, result: 'FAIL', detail: base.detail };
  if (!r.issuerId || !r.signature)
    return { ok: false, result: 'FAIL', detail: 'unsigned receipt: integrity digest only, not authorship' };
  const entry = trustedIssuers?.[r.issuerId];
  if (!entry) return { ok: false, result: 'INCONCLUSIVE', detail: 'issuer key not pinned out-of-band' };
  const pub = typeof entry === 'string' ? entry : entry.publicKeyHex;
  if (typeof entry === 'object') {
    if ([entry.revokedAtMs, entry.validFromMs, entry.validUntilMs]
        .some(v => v != null && !Number.isFinite(v)))
      return { ok: false, result: 'FAIL', detail: 'issuer key window malformed' };
    if (entry.revokedAtMs != null && nowMs >= entry.revokedAtMs)
      return { ok: false, result: 'FAIL', detail: 'issuer key revoked' };
    if (entry.validFromMs != null && r.issuedAtMs < entry.validFromMs)
      return { ok: false, result: 'FAIL', detail: 'receipt issued before key validity window' };
    if (entry.validUntilMs != null && r.issuedAtMs > entry.validUntilMs)
      return { ok: false, result: 'FAIL', detail: 'receipt issued after key validity window' };
  }
  const payload = { kind: 'praesidium-signed-receipt', issuerId: r.issuerId,
    integrityDigest: r.integrityDigest, paymentId: r.paymentId,
    status: r.status, issuedAtMs: r.issuedAtMs };
  const v = verifyOperatorPayload(RECEIPT_SIGNATURE_DOMAIN, payload, r.signature, pub);
  return v.ok ? { ok: true, result: 'PASS', detail: 'issuer signature verified against pinned key' }
    : { ok: false, result: 'FAIL', detail: v.reason };
}

// Aegis Verify payment receipts — JS transport mirror of the Rust
// kernel receipt (rust/src/receipt.rs): identical canonical
// serialization (fixed field order, length-prefixed fields) and
// SHA-256 integrity, so a receipt sealed here verifies in Rust and
// vice versa. The Rust kernel remains the authoritative decision
// engine; this module only binds and verifies evidence records.
import { sha256Hex } from './sha256.mjs';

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
  const sealed = { ...r, recoveryActions: [...(r.recoveryActions || [])] };
  sealed.integrityDigest = receiptDigest(sealed);
  return sealed;
}

const stroops = value => {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(value ?? ''));
  return m ? BigInt(m[1]) * 10000000n + BigInt((m[2] || '').padEnd(7, '0') || '0') : null;
};

export function verifyReceipt(r, expectedDigest = null) {
  const fail = detail => ({ ok: false, detail });
  if (!r || !r.paymentId || !r.sender || !r.destination || !r.asset) {
    return fail('receipt identity fields must be non-empty');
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
  }
  register(r) {
    const verdict = verifyReceipt(r);
    if (!verdict.ok) return verdict;
    if (this.digests.has(r.integrityDigest)) {
      return { ok: false, detail: 'replay: this exact receipt was already registered' };
    }
    const existing = this.byPayment.get(r.paymentId);
    if (existing && existing !== r.integrityDigest) {
      return { ok: false, detail: 'conflicting evidence: payment id already bound to a different receipt' };
    }
    if (r.transactionHash && Number.isInteger(r.operationIndex)) {
      const key = `${r.transactionHash}:${r.operationIndex}`;
      const owner = this.byOperation.get(key);
      if (owner && owner !== r.paymentId) {
        return { ok: false, detail: 'duplicate settlement evidence: one ledger operation cannot prove two payments' };
      }
      this.byOperation.set(key, r.paymentId);
    }
    if (r.idempotencyKey) {
      const identity = `${r.sender}\n${r.idempotencyKey}`;
      const owner = this.byIdempotency.get(identity);
      if (owner && owner !== r.paymentId) {
        return { ok: false, detail: 'idempotency conflict: one sender+idempotency key cannot prove two payments' };
      }
      this.byIdempotency.set(identity, r.paymentId);
    }
    this.digests.add(r.integrityDigest);
    this.byPayment.set(r.paymentId, r.integrityDigest);
    return { ok: true, digest: r.integrityDigest };
  }
}

// Aegis Verify payment receipts — JS transport mirror of the Rust
// kernel receipt (rust/src/receipt.rs): identical canonical
// serialization (fixed field order, length-prefixed fields) and
// SHA-256 integrity, so a receipt sealed here verifies in Rust and
// vice versa. The Rust kernel remains the authoritative decision
// engine; this module only binds and verifies evidence records.
import { createHash } from 'node:crypto';

export const RECEIPT_STATUSES = ['PROPOSED', 'EXECUTED', 'VERIFIED', 'FAILED', 'UNKNOWN'];

function pushField(parts, value) {
  const bytes = Buffer.from(String(value ?? ''), 'utf8');
  const len = Buffer.alloc(8);
  len.writeBigUInt64BE(BigInt(bytes.length));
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
  return Buffer.concat(parts);
}

export function receiptDigest(r) {
  return createHash('sha256').update(canonicalReceiptBytes(r)).digest('hex');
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
  if (!(r.evidenceFreshnessMs >= 0)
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
    if (!r.transactionHash) return fail('EXECUTED receipt requires a transaction hash');
    if (r.ledgerVerificationResult === 'proven') {
      return fail('EXECUTED with proven ledger evidence must be VERIFIED, not EXECUTED');
    }
  } else if (r.ledgerVerificationResult === 'proven') {
    return fail('a proposed/unknown/failed action must never claim proven settlement');
  }
  if (!r.integrityDigest || r.integrityDigest !== receiptDigest(r)) {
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
    this.digests.add(r.integrityDigest);
    this.byPayment.set(r.paymentId, r.integrityDigest);
    return { ok: true, digest: r.integrityDigest };
  }
}

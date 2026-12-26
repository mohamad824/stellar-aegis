// Payment Intent Binding + settlement verification states.
// One signed intent authorizes exactly one payment: sender, destination,
// asset+issuer, exact amount, network, expiry, idempotency key.
import { randomUUID } from 'node:crypto';
import { signOperatorPayload, verifyOperatorPayload, operatorKeyIdOf } from './operator-auth.mjs';
import { brandCapability } from './capability.mjs';
import { fetchHorizonSettlement } from './ledger-settlement.mjs';

export const INTENT_DOMAIN = 'payment-intent';
const NETWORKS = ['testnet', 'public'];
const AMOUNT = /^(0|[1-9]\d*)(\.\d{1,7})?$/;

export function normalizeIntentFields(f = {}) {
  return {
    intentId: f.intentId ?? randomUUID(),
    sender: f.sender ?? null, destination: f.destination ?? null,
    assetCode: f.assetCode ?? 'XLM',
    assetIssuer: f.assetCode && f.assetCode !== 'XLM' ? (f.assetIssuer ?? null) : null,
    amount: f.amount != null ? String(f.amount) : null,
    network: f.network ?? 'testnet',
    expiresAt: f.expiresAt ?? null,
    idempotencyKey: f.idempotencyKey ?? null,
  };
}
const wellFormed = i =>
  i.intentId && i.sender && i.destination && i.amount && AMOUNT.test(i.amount)
  && NETWORKS.includes(i.network) && i.idempotencyKey
  && Number.isFinite(Date.parse(i.expiresAt ?? ''))
  && (i.assetCode === 'XLM' || i.assetIssuer);

export function issuePaymentIntent(fields, privateKey) {
  const intent = normalizeIntentFields(fields);
  if (!wellFormed(intent)) throw new Error('MALFORMED_PAYMENT_INTENT');
  return { intent, signature: signOperatorPayload(INTENT_DOMAIN, intent, privateKey) };
}

/** Verify signed intent against the exact payment about to execute. */
export function verifyPaymentIntent(signed, payment = {}, {
  trustedPublicKeyHex, revokedKeyIds = [], nowMs = Date.now(),
} = {}) {
  const reject = reason => ({ ok: false, reason });
  if (!signed?.intent || !wellFormed(signed.intent)) return reject('MALFORMED_PAYMENT_INTENT');
  const i = signed.intent;
  if (!Number.isFinite(nowMs)) return reject('MALFORMED_CLOCK');
  if (!Array.isArray(revokedKeyIds)) return reject('MALFORMED_REVOCATION_LIST');
  // Revocation identity is DERIVED from publicKeyHex, never the
  // caller-asserted signature.keyId: swapping keyId cannot dodge a
  // revocation, and verifyOperatorPayload refuses a mismatched keyId.
  const derivedKeyId = signed.signature?.publicKeyHex
    ? operatorKeyIdOf(signed.signature.publicKeyHex) : null;
  if (derivedKeyId && revokedKeyIds.includes(derivedKeyId))
    return reject('SIGNING_KEY_REVOKED');
  const sig = verifyOperatorPayload(INTENT_DOMAIN, i, signed.signature, trustedPublicKeyHex);
  if (!sig.ok) return reject(sig.reason);
  if (Date.parse(i.expiresAt) <= nowMs) return reject('INTENT_EXPIRED');
  const p = normalizeIntentFields({ ...payment, intentId: i.intentId,
    expiresAt: i.expiresAt, idempotencyKey: payment.idempotencyKey ?? i.idempotencyKey });
  if (p.sender !== i.sender) return reject('SENDER_SUBSTITUTION');
  if (p.destination !== i.destination) return reject('DESTINATION_SUBSTITUTION');
  if (p.assetCode !== i.assetCode || p.assetIssuer !== i.assetIssuer)
    return reject('ASSET_SUBSTITUTION');
  if (p.amount !== i.amount) return reject('AMOUNT_SUBSTITUTION');
  if (p.network !== i.network) return reject('NETWORK_MISMATCH');
  if (p.idempotencyKey !== i.idempotencyKey) return reject('IDEMPOTENCY_KEY_MISMATCH');
  return { ok: true, reason: 'INTENT_BOUND', intentId: i.intentId, keyId: derivedKeyId };
}

/** Atomic single-use consumption: concurrent same intent -> one winner. */
export class IntentReplayRegistry {
  #used = new Set();
  constructor() { brandCapability(this, { scope: 'in-process-memory' }); }
  consume(intentId) {
    if (this.#used.has(intentId)) return { ok: false, reason: 'INTENT_REPLAYED' };
    this.#used.add(intentId); // synchronous check-and-set: no await gap
    return { ok: true, reason: 'INTENT_CONSUMED' };
  }
  has = id => this.#used.has(id);
}

/**
 * Settlement verification with explicit states. VERIFIED only from
 * authoritative Horizon evidence matching the intent; FAILED when
 * evidence proves mismatch/failure; INCONCLUSIVE when unavailable.
 * INCONCLUSIVE is never upgraded.
 */
export async function verifySettlementForIntent(signed, hash, opts = {}) {
  const i = signed?.intent ?? {};
  const reservation = { reservationId: i.intentId, payout: {
    sender: i.sender, destination: i.destination, amount: i.amount,
    asset: i.assetCode === 'XLM' ? 'XLM' : `${i.assetCode}:${i.assetIssuer}`,
    memo: null } };
  try {
    const r = await fetchHorizonSettlement(reservation, hash,
      { network: i.network ?? 'testnet', ...opts });
    if (r.settled) return { state: 'VERIFIED', intentId: i.intentId, binding: r.binding };
    const inconclusive = /unavailable|timeout|not.?found|unknown|stale|incomplete/i
      .test(`${r.outcome} ${r.detail ?? ''}`);
    return { state: inconclusive ? 'INCONCLUSIVE' : 'FAILED',
      intentId: i.intentId, outcome: r.outcome, detail: r.detail ?? null };
  } catch (e) {
    return { state: 'INCONCLUSIVE', intentId: i.intentId,
      outcome: 'evidence_unavailable', detail: String(e?.message ?? e) };
  }
}

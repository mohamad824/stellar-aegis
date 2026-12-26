// Pure logic for the live end-to-end demo (live.html).
// Browser-safe: no Node imports. The page supplies Horizon reads and
// signing (Freighter or a labelled disposable testnet keypair);
// Praesidium itself still never holds keys, signs, or submits in the
// product path — the demo signer is the operator's own wallet or an
// ephemeral testnet-only key generated in the visitor's browser.

import { brandCapability } from './capability.mjs';
export class LiveIdempotencyRegistry {
  constructor() { brandCapability(this, { scope: 'in-process-memory' }); }
  #seen = new Map();
  reserve(key, fingerprint) {
    if (!key) return { ok: false, reason: 'missing_idempotency_key' };
    const prior = this.#seen.get(key);
    if (prior) {
      return { ok: false, reason: prior.fingerprint === fingerprint
        ? 'duplicate_idempotency_key' : 'idempotency_key_conflict',
        priorState: prior.state };
    }
    this.#seen.set(key, { fingerprint, state: 'RESERVED' });
    return { ok: true, state: 'RESERVED' };
  }
  settle(key, hash) {
    const r = this.#seen.get(key);
    if (!r) return { ok: false, reason: 'unknown_key' };
    r.state = 'SETTLED'; r.hash = hash;
    return { ok: true, state: 'SETTLED', hash };
  }
  // Only a proven on-ledger failure (or a gate refusal before any
  // submission) may release a key for a corrected attempt.
  releaseAfterProof(key, proof) {
    const r = this.#seen.get(key);
    if (!r) return { ok: false, reason: 'unknown_key' };
    if (!proof || !['gate_refused_not_submitted', 'ledger_failed'].includes(proof.kind)) {
      return { ok: false, reason: 'release_requires_failure_proof' };
    }
    this.#seen.delete(key);
    return { ok: true, released: true, proofKind: proof.kind };
  }
  state(key) { return this.#seen.get(key)?.state ?? null; }
}

// Validate a payment against live Horizon account JSON (the shape
// GET /accounts/{id} returns). Fail-closed: missing evidence is
// UNVERIFIED, never GO.
export function validateLivePayment({ senderAccount, destAccount, assetCode = 'XLM',
  assetIssuer = null, amount }) {
  const codes = [];
  if (!senderAccount || !destAccount) {
    return { verdict: 'UNVERIFIED', codes: ['evidence_unavailable'],
      decision: 'DO NOT SIGN — account evidence unavailable' };
  }
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) codes.push('invalid_amount');
  if (!destAccount.exists) {
    if (assetCode !== 'XLM') codes.push('op_no_destination');
  }
  const bal = (acct) => (acct.balances || []).find(b => assetCode === 'XLM'
    ? b.asset_type === 'native'
    : b.asset_code === assetCode && b.asset_issuer === assetIssuer);
  const senderBal = bal(senderAccount);
  if (!senderBal) codes.push(assetCode === 'XLM' ? 'sender_unfunded' : 'sender_missing_trustline');
  else if (Number(senderBal.balance) < amt) codes.push('op_underfunded');
  if (assetCode !== 'XLM' && destAccount.exists) {
    const destBal = bal(destAccount);
    if (!destBal) codes.push('op_no_trust');
    else {
      if (destBal.is_authorized === false) codes.push('op_not_authorized');
      if (destBal.limit != null && Number(destBal.balance) + amt > Number(destBal.limit)) {
        codes.push('op_line_full');
      }
    }
  }
  const verdict = codes.length ? 'WILL_FAIL' : 'GO';
  return { verdict, codes,
    decision: verdict === 'GO'
      ? 'READY FOR OPERATOR SIGNING (unsigned handoff)'
      : 'DO NOT SIGN — repair first (see recovery plan)' };
}

export function classifyLiveUnknown({ submitted, lookup }) {
  if (!submitted) return { state: 'NOT_SUBMITTED', safeToRetry: true };
  if (lookup === 'found_successful') return { state: 'CONFIRMED', safeToRetry: false };
  if (lookup === 'found_failed') return { state: 'FAILED', safeToRetry: false,
    note: 'reissue only after failure-class allowlist check' };
  return { state: 'UNKNOWN', safeToRetry: false,
    note: 'investigate by precomputed hash; never blind-retry' };
}

export const LIVE_DEMO_LIMITS = [
  'Testnet only: friendbot funds have no value; the page refuses any network except Stellar testnet.',
  'Disposable path: ephemeral keypairs are generated in your browser, never stored or sent anywhere except signed testnet transactions to Horizon; they die when the tab closes.',
  'Freighter path: your wallet signs; Praesidium never sees your secret key. Check the transaction in Freighter before approving.',
  'Operator-run demo, pilot 0: running this page is not a customer pilot and proves no adoption.',
];

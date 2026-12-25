// External payment-system adapter — Stellar Praesidium (SettleBack
// assurance beside an external disbursement system).
//
// Maps a generic external payment record
//   { external_id, destination, amount, asset, status, tx_hash }
// into Praesidium recovery / reconcile inputs. The external system
// (SDP or any operator backend) keeps disbursement creation, channel
// accounts, signing and submission; Praesidium only assures: policy,
// duplicate protection, UNKNOWN recovery, reconciliation, evidence.
// Nothing here holds keys, signs, or submits.
//
// Fail-closed classification of the external status string:
//   * success-like status WITH a tx_hash -> CONFIRMED (claimed): still
//     requires ledger verification before anyone marks the payout paid.
//   * success-like status WITHOUT a tx_hash -> UNKNOWN: an external
//     "paid" flag with no ledger hash proves nothing.
//   * explicit failure status -> FAILED: diagnose before any reissue.
//   * pending / submitted / processing / unknown / empty / anything
//     unrecognised -> UNKNOWN + HOLD. Ambiguity never becomes FAILED
//     (which would invite a duplicate reissue) and never CONFIRMED.
// Duplicate external_id values in one batch are refused outright: the
// external_id is the idempotency identity, so a duplicate means the
// batch itself is ambiguous.

const SECRET_RE = /^S[A-Z2-7]{55}$/;
const ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
const HASH_RE = /^[0-9a-fA-F]{64}$/;

export const EXTERNAL_SUCCESS_STATUSES = [
  'confirmed', 'settled', 'success', 'succeeded', 'paid', 'completed',
  'complete', 'done',
];
export const EXTERNAL_FAILURE_STATUSES = [
  'failed', 'failure', 'rejected', 'canceled', 'cancelled', 'returned',
  'error', 'declined',
];
// Everything else (pending, submitted, processing, in_flight, queued,
// unknown, '', vendor-specific strings) is ambiguous -> UNKNOWN.

function refuseSecret(value, where) {
  if (typeof value === 'string' && SECRET_RE.test(value.trim()))
    throw new Error(`${where}: secret key refused — keys never enter Praesidium`);
}

function normalizeAsset(asset, where) {
  refuseSecret(asset, where);
  const s = String(asset ?? '').trim();
  if (!s) throw new Error(`${where}: asset is required (XLM, CODE, or CODE:ISSUER)`);
  if (/^xlm$/i.test(s) || /^native$/i.test(s)) return 'XLM';
  const m = s.match(/^([A-Za-z0-9]{1,12})(?::([GC][A-Z2-7]{55}))?$/);
  if (!m) throw new Error(`${where}: invalid asset "${asset}" `
    + '(expected XLM, CODE, or CODE:ISSUER)');
  return m[2] ? `${m[1]}:${m[2]}` : m[1];
}

function normalizeAmount(amount, where) {
  const s = String(amount ?? '').trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(s) || Number(s) <= 0)
    throw new Error(`${where}: invalid amount "${amount}" `
      + '(expected a positive decimal with at most 7 decimal places)');
  return s;
}

export function classifyExternalStatus(status, txHash = null) {
  const s = String(status ?? '').trim().toLowerCase();
  if (EXTERNAL_SUCCESS_STATUSES.includes(s)) {
    if (txHash) return {
      state: 'CONFIRMED', decision: 'VERIFY_LEDGER_BEFORE_MARKING_PAID',
      safeToRetry: false, requiresLedgerVerification: true,
      detail: 'External system claims success and supplies a tx hash; '
        + 'Praesidium must verify that hash on the ledger (destination, '
        + 'amount, asset) before the payout is marked paid.',
    };
    return {
      state: 'UNKNOWN', decision: 'HOLD',
      safeToRetry: false, requiresLedgerVerification: true,
      detail: 'External system claims success but supplies no tx hash; '
        + 'that proves nothing on the ledger. UNKNOWN — hold, obtain the '
        + 'hash, never blind-retry.',
    };
  }
  if (EXTERNAL_FAILURE_STATUSES.includes(s)) return {
    state: 'FAILED', decision: 'DIAGNOSE_BEFORE_REISSUE',
    safeToRetry: false, requiresLedgerVerification: Boolean(txHash),
    detail: 'External system reports an explicit failure. Diagnose the '
      + 'root cause (and verify on the ledger first if a tx hash exists) '
      + 'before any reissue — never blind-retry.',
  };
  return {
    state: 'UNKNOWN', decision: 'HOLD',
    safeToRetry: false, requiresLedgerVerification: true,
    detail: `External status "${status ?? ''}" is ambiguous; fail-closed `
      + 'UNKNOWN. Investigate by tx hash when one exists; never '
      + 'blind-retry an ambiguous payout.',
  };
}

export function mapExternalPaymentRecord(record = {}, where = 'record') {
  for (const [k, v] of Object.entries(record)) refuseSecret(v, `${where}.${k}`);
  const externalIdRaw = record.external_id ?? record.externalId
    ?? record.id ?? null;
  if (externalIdRaw == null || String(externalIdRaw).trim() === '')
    throw new Error(`${where}: external_id is required (it is the `
      + 'idempotency identity Praesidium deduplicates on)');
  const externalId = String(externalIdRaw).trim();
  refuseSecret(externalId, `${where}.external_id`);

  const destination = String(record.destination ?? '').trim();
  refuseSecret(destination, `${where}.destination`);
  if (!ADDRESS_RE.test(destination))
    throw new Error(`${where}.destination: invalid Stellar address `
      + '(expected a 56-character G... or C... address)');
  const amount = normalizeAmount(record.amount, `${where}.amount`);
  const asset = normalizeAsset(record.asset, `${where}.asset`);

  const txHashRaw = record.tx_hash ?? record.txHash
    ?? record.transaction_hash ?? null;
  let txHash = null;
  if (txHashRaw != null && String(txHashRaw).trim() !== '') {
    refuseSecret(txHashRaw, `${where}.tx_hash`);
    txHash = String(txHashRaw).trim().toLowerCase();
    if (!HASH_RE.test(txHash))
      throw new Error(`${where}.tx_hash: invalid transaction hash `
        + '(expected exactly 64 hex characters)');
  }

  const classification = classifyExternalStatus(record.status, txHash);
  return {
    externalId,
    // Recovery input: investigate this payout by hash / expected terms.
    recoveryInput: {
      externalId,
      idempotencyKey: externalId,
      hash: txHash,
      expectedDestination: destination,
      expectedAmount: amount,
      expectedAsset: asset,
      state: classification.state,
      decision: classification.decision,
      safeToRetry: false,
    },
    // Reconcile input: expected vs on-chain, one-to-one by external_id.
    reconcileInput: {
      externalId,
      destination,
      amount,
      asset,
      txHash,
      externalStatus: record.status ?? null,
      state: classification.state,
    },
    classification,
    custody: 'none',
    signed: false,
    submitted: false,
    disbursementOwner: 'external system / SDP / operator signer',
  };
}

export function mapExternalPaymentRecords(records = []) {
  if (!Array.isArray(records))
    throw new Error('records must be an array of external payment records');
  const seen = new Set();
  return records.map((record, i) => {
    const mapped = mapExternalPaymentRecord(record, `record ${i + 1}`);
    if (seen.has(mapped.externalId))
      throw new Error(`duplicate external_id "${mapped.externalId}" refused: `
        + 'the batch is ambiguous about which payment that identity means');
    seen.add(mapped.externalId);
    return mapped;
  });
}

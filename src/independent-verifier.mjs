// Independent security verifier (Top-5 Elite V2, Tugas A).
//
// This module deliberately imports NOTHING from the production engines
// (no chain.mjs, evidence-receipt.mjs, verifier.mjs, guard, recovery
// machine or settlement code). Every decision below is recomputed from
// scratch from the bundle bytes: canonical JSON and SHA-256 are
// re-implemented here on top of node:crypto only, the legal state
// transition tables are restated from the protocol specification, and
// amount comparison is exact BigInt stroop arithmetic. A bug (or a
// compromised build) in the production engine therefore cannot make
// this verifier agree with a forged bundle: the two implementations
// only agree when the evidence itself is consistent.
//
// Accepted inputs (object or JSON text):
//   * stellar-aegis/independent-evidence/v1 — full bundle: hash chain
//     of events (incl. state transitions), reservations, settlements
//     with ledger operations, sealed receipts, signing authorizations,
//     a recovery snapshot and an optional prior-head anchor.
//   * stellar-aegis/evidence-bundle/v1 — existing receipt bundle.
//   * stellar-aegis/chain/v1 — existing hash-chain export.
//   * a RecoveryMachine snapshot {id, state, chain, ...}.
//   * a single sealed receipt, or {receipt}.
//
// What is checked, each from first principles:
//   hash-chain recompute (entry hash, prevHash linkage, index order,
//   declared head/count), receipt integrity digest recompute and
//   status gates (forged receipt), evidence-chain digest recompute,
//   legal state transitions with per-entity continuity, UNKNOWN ->
//   CONFIRMED only with bindable ledger proof, FAILED only with proof,
//   idempotency / duplicate reservation, settlement binding to the
//   reservation (network/hash/success/ledger/operation index/sender/
//   destination/asset/amount-to-the-stroop/memo, completeness,
//   freshness at time of use, evidence digest recompute), replay
//   (chain entry, receipt, ledger operation, settlement, authorization
//   consumption, transition), expired authorization use, rollback
//   attack (head/count regression against a prior anchor, fork), and
//   incomplete recovery claimed as complete.
//
// Honest limit, same as every internal-evidence verifier: a bundle
// rewritten end-to-end is only caught against an externally anchored
// head/count/prior-head (opts.expectedHead / priorHead, or the bundle
// anchor recorded from an earlier export). Internal consistency is
// not proof of payment; the ledger hash still has to be checked on
// Horizon/explorer. Freshness is judged at time of use inside the
// bundle (consumed/settled/exported timestamps), not against the
// verifier's wall clock, so a historical bundle stays verifiable;
// pass maxAgeMs to additionally bound bundle age.
import { createHash } from 'node:crypto';

export const INDEPENDENT_FORMAT = 'stellar-aegis/independent-evidence/v1';
const GENESIS = '0'.repeat(64);
const HASH_RE = /^[0-9a-f]{64}$/;
const PASSPHRASES = Object.freeze({
  public: 'Public Global Stellar Network ; September 2015',
  testnet: 'Test SDF Network ; September 2015',
});
const CLOCK_SKEW_MS = 60_000;
const DEFAULT_MAX_EVIDENCE_AGE_MS = 10 * 60 * 1000;

// --- own canonical JSON + SHA-256 (node:crypto) ----------------------
export function independentCanonicalJson(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite number is not canonicalizable');
    return JSON.stringify(value);
  }
  if (t === 'string' || t === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value))
    return '[' + value.map(independentCanonicalJson).join(',') + ']';
  if (t === 'object') {
    const keys = Object.keys(value).sort();
    return '{' + keys.map(k =>
      JSON.stringify(k) + ':' + independentCanonicalJson(value[k])).join(',') + '}';
  }
  throw new TypeError(`value of type ${t} is not canonicalizable`);
}
export const independentSha256Hex = data =>
  createHash('sha256').update(data).digest('hex');

function lengthPrefixedDigest(parts) {
  const chunks = [];
  for (const part of parts) {
    const bytes = Buffer.from(String(part ?? ''), 'utf8');
    const len = Buffer.alloc(8);
    len.writeBigUInt64BE(BigInt(bytes.length));
    chunks.push(len, bytes);
  }
  return independentSha256Hex(Buffer.concat(chunks));
}

// Recompute a hash-chain entry hash exactly as specified for
// stellar-aegis/chain/v1, without importing chain.mjs.
export function recomputeChainEntryHash(entry) {
  const { hash, ...rest } = entry;
  return independentSha256Hex(
    'stellar-aegis/chain/v1\n' + independentCanonicalJson(rest));
}
// Recompute a payment-receipt integrity digest from the field spec.
export function recomputeReceiptDigest(r) {
  const parts = ['stellar-aegis/payment-receipt/v1',
    r.paymentId, r.sender, r.destination, r.asset, r.amount, r.memo ?? '',
    r.idempotencyKey ?? '', r.preflightVerdict, r.finalGateResult, r.status,
    r.transactionHash ?? '',
    r.operationIndex == null ? '' : String(r.operationIndex),
    r.ledger == null ? '' : String(r.ledger),
    r.ledgerVerificationResult,
    String((r.recoveryActions || []).length),
    ...(r.recoveryActions || []),
    r.reconciliationResult, String(r.issuedAtMs),
    String(r.evidenceFetchedAtMs), String(r.evidenceFreshnessMs)];
  return lengthPrefixedDigest(parts);
}
const evidenceGenesisDigest = passphrase =>
  lengthPrefixedDigest(['stellar-aegis/evidence-chain/v1/genesis', passphrase]);
const evidenceEntryDigest = (passphrase, seq, prev, receiptDigest) =>
  lengthPrefixedDigest(['stellar-aegis/evidence-chain/v1/entry',
    passphrase, String(seq), prev, receiptDigest]);

// Exact stroop parsing (7 decimals, BigInt — never floats).
export function parseStroopsIndependent(value) {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(value ?? ''));
  return m ? BigInt(m[1]) * 10_000_000n
    + BigInt((m[2] || '').padEnd(7, '0') || '0') : null;
}
const normalizeAsset = a => (a === 'native' ? 'XLM' : a);
const networkNameOf = v => !v ? null
  : (PASSPHRASES[v] ? v
    : Object.entries(PASSPHRASES).find(([, p]) => p === v)?.[0] ?? 'custom');
const passphraseOf = v => PASSPHRASES[v] ?? v;

// --- legal transition tables, restated from the specification -------
// Submission lifecycle (one payout submission).
const SUBMISSION_TRANSITIONS = Object.freeze({
  NOT_SUBMITTED: ['SUBMITTED'],
  SUBMITTED: ['PENDING', 'CONFIRMED', 'FAILED', 'UNKNOWN'],
  PENDING: ['CONFIRMED', 'FAILED', 'UNKNOWN'],
  UNKNOWN: ['PENDING', 'CONFIRMED', 'FAILED'],
  CONFIRMED: [], FAILED: [],
});
// Recovery lifecycle (repair / reissue path; no reissue from UNKNOWN).
const RECOVERY_TRANSITIONS = Object.freeze({
  NOT_SUBMITTED: ['SUBMITTED', 'EXPIRED'],
  SUBMITTED: ['PENDING', 'CONFIRMED', 'FAILED', 'UNKNOWN'],
  PENDING: ['CONFIRMED', 'FAILED', 'UNKNOWN', 'EXPIRED'],
  UNKNOWN: ['CONFIRMED', 'FAILED', 'ESCALATED'],
  FAILED: ['DIAGNOSED', 'ESCALATED'],
  DIAGNOSED: ['REPAIR_REQUIRED', 'REISSUE_ELIGIBLE', 'ESCALATED'],
  REPAIR_REQUIRED: ['REPAIR_PROPOSED', 'ESCALATED'],
  REPAIR_PROPOSED: ['REPAIR_EXECUTED_BY_OPERATOR', 'ESCALATED', 'EXPIRED'],
  REPAIR_EXECUTED_BY_OPERATOR: ['REPAIR_VERIFIED', 'ESCALATED'],
  REPAIR_VERIFIED: ['REISSUE_ELIGIBLE'],
  REISSUE_ELIGIBLE: ['REISSUE_PROPOSED', 'EXPIRED'],
  REISSUE_PROPOSED: ['SUBMITTED', 'EXPIRED'],
  CONFIRMED: ['SETTLEMENT_VERIFIED'],
  SETTLEMENT_VERIFIED: [], ESCALATED: ['DIAGNOSED', 'EXPIRED'],
  EXPIRED: ['ESCALATED'],
});
const RECOVERY_ONLY = new Set(Object.keys(RECOVERY_TRANSITIONS)
  .filter(s => !(s in SUBMISSION_TRANSITIONS)));
const ALL_STATES = new Set([...Object.keys(SUBMISSION_TRANSITIONS),
  ...Object.keys(RECOVERY_TRANSITIONS)]);

// --- verifier ---------------------------------------------------------
export function verifyIndependentBundle(input, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const maxEvidenceAgeMs = opts.maxEvidenceAgeMs ?? DEFAULT_MAX_EVIDENCE_AGE_MS;
  const findings = [];
  // NaN clock/TTL fail closed (every staleness comparison against
  // NaN is false, which previously let stale evidence pass).
  if (!Number.isFinite(nowMs))
    findings.push({ category: 'format', code: 'MALFORMED_CLOCK',
      detail: 'finite nowMs required', path: null, kind: 'invalid' });
  if (!Number.isFinite(maxEvidenceAgeMs) || maxEvidenceAgeMs < 0)
    findings.push({ category: 'format', code: 'MALFORMED_TTL',
      detail: 'finite non-negative maxEvidenceAgeMs required',
      path: null, kind: 'invalid' });
  if (opts.maxAgeMs != null
      && (!Number.isFinite(opts.maxAgeMs) || opts.maxAgeMs < 0))
    findings.push({ category: 'format', code: 'MALFORMED_TTL',
      detail: 'finite non-negative maxAgeMs required',
      path: null, kind: 'invalid' });
  const add = (category, code, detail, path = null, kind = 'invalid') =>
    findings.push({ category, code, detail, path, kind });
  const bad = (category, code, detail, path) => add(category, code, detail, path, 'invalid');
  const missing = (category, code, detail, path) => add(category, code, detail, path, 'incomplete');
  const warn = (category, code, detail, path) => add(category, code, detail, path, 'warning');

  let doc = input;
  if (typeof input === 'string') {
    try { doc = JSON.parse(input); }
    catch {
      return finish({ findings: [{ category: 'format', code: 'INVALID_JSON',
        detail: 'input is not valid JSON', path: null, kind: 'incomplete' }],
        format: null, network: null, head: null, counts: {} });
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    missing('format', 'NOT_AN_OBJECT', 'evidence bundle is not a JSON object');
    return finish({ findings, format: null, network: null, head: null, counts: {} });
  }

  // Normalize the supported shapes into sections.
  const isEvidenceBundle = doc.format === 'stellar-aegis/evidence-bundle/v1';
  const chain = Array.isArray(doc.chain) ? doc.chain : null;
  const receiptItems = Array.isArray(doc.receipts) ? doc.receipts
    : doc.receipt ? [doc.receipt]
    : (doc.paymentId || doc.integrityDigest) ? [doc] : null;
  const reservations = Array.isArray(doc.reservations) ? doc.reservations : null;
  const settlements = Array.isArray(doc.settlements) ? doc.settlements : null;
  const authorizations = Array.isArray(doc.authorizations) ? doc.authorizations : null;
  const recoveries = Array.isArray(doc.recoveries) ? doc.recoveries
    : doc.recovery ? [doc.recovery]
    : (doc.state && chain && doc.id) ? [{ id: doc.id, state: doc.state,
        reissueCount: doc.reissueCount, updatedAtMs: doc.updatedAtMs }] : null;
  const exportedAtMs = Number.isFinite(doc.exportedAtMs) ? doc.exportedAtMs : null;
  const networkRaw = doc.network ?? null;
  const network = networkNameOf(networkRaw);
  if (opts.expectedNetwork && networkRaw
      && passphraseOf(opts.expectedNetwork) !== passphraseOf(networkRaw))
    bad('settlementBinding', 'NETWORK_MISMATCH',
      `bundle bound to ${network}, expected ${opts.expectedNetwork}`, 'network');
  if (exportedAtMs != null && exportedAtMs > nowMs + CLOCK_SKEW_MS)
    bad('format', 'EXPORTED_IN_FUTURE', 'exportedAtMs is in the future', 'exportedAtMs');
  if (opts.maxAgeMs != null && exportedAtMs != null
      && nowMs - exportedAtMs > opts.maxAgeMs)
    bad('format', 'BUNDLE_STALE',
      `bundle age ${nowMs - exportedAtMs}ms exceeds maxAgeMs ${opts.maxAgeMs}`, 'exportedAtMs');

  if (!chain && !receiptItems && !reservations && !settlements
      && !authorizations && !recoveries && !Array.isArray(doc.transitions))
    missing('format', 'NO_EVIDENCE_SECTIONS',
      'bundle contains no chain, receipts, reservations, settlements, authorizations, transitions or recovery section');

  // ---- hash chain recompute -----------------------------------------
  let chainHead = null;
  const chainTransitions = [];
  if (chain) {
    if (!chain.length)
      missing('hashChain', 'EMPTY_CHAIN', 'hash chain is present but empty', 'chain');
    const seenHashes = new Set();
    chain.forEach((e, i) => {
      const path = `chain[${i}]`;
      if (!e || typeof e !== 'object') {
        bad('hashChain', 'ENTRY_NOT_OBJECT', 'chain entry is not an object', path); return;
      }
      if (e.index !== i)
        bad('hashChain', 'INDEX_GAP_OR_REORDER',
          `entry index ${e.index} at position ${i} (missing/reordered entry)`, path);
      const wantPrev = i === 0 ? GENESIS : chain[i - 1]?.hash;
      if (e.prevHash !== wantPrev)
        bad('hashChain', 'PREV_HASH_MISMATCH',
          'prevHash does not match the previous entry hash (fork/reorder/truncate)', path);
      if (!HASH_RE.test(e.hash || ''))
        bad('hashChain', 'HASH_MALFORMED', 'entry hash is not 64-char lowercase hex', path);
      else {
        let recomputed = null;
        try { recomputed = recomputeChainEntryHash(e); } catch { /* flagged below */ }
        if (recomputed !== e.hash)
          bad('hashChain', 'HASH_MISMATCH',
            'recomputed entry hash differs from the recorded hash (modified entry)', path);
        if (seenHashes.has(e.hash))
          bad('replay', 'REPLAYED_CHAIN_ENTRY', 'same chain entry hash appears twice', path);
        seenHashes.add(e.hash);
      }
      if (i > 0 && Number.isFinite(e.atMs) && Number.isFinite(chain[i - 1].atMs)
          && e.atMs < chain[i - 1].atMs)
        bad('hashChain', 'TIMESTAMP_BACKWARDS', 'entry timestamp goes backwards', path);
      if (exportedAtMs != null && Number.isFinite(e.atMs)
          && e.atMs > exportedAtMs + CLOCK_SKEW_MS)
        bad('hashChain', 'ENTRY_AFTER_EXPORT', 'entry timestamp is after the bundle export time', path);
      const p = e.payload || {};
      if (e.type === 'transition' && p.from && p.to)
        chainTransitions.push({ id: p.id ?? p.paymentId ?? p.reservationId ?? null,
          from: p.from, to: p.to, atMs: e.atMs ?? null,
          evidence: p.evidence ?? null, source: path });
    });
    chainHead = chain.length ? chain[chain.length - 1].hash : GENESIS;
    const declaredHead = doc.chainHead ?? doc.head ?? null;
    const declaredCount = doc.chainLength ?? doc.length ?? null;
    if (declaredHead != null && declaredHead !== chainHead)
      bad('rollback', 'DECLARED_HEAD_MISMATCH',
        'declared chain head does not match the recomputed head (truncated/extended/tampered)', 'chainHead');
    if (declaredCount != null && declaredCount !== chain.length)
      bad('rollback', 'DECLARED_COUNT_MISMATCH',
        `declared chain length ${declaredCount} != actual ${chain.length}`, 'chainLength');
    // Rollback / fork against a prior anchor (opts win over bundle).
    const priorHead = opts.priorHead ?? doc.anchor?.priorHead ?? doc.priorHead ?? null;
    const priorCount = opts.priorCount ?? doc.anchor?.priorCount ?? doc.priorCount ?? null;
    if (priorCount != null && chain.length < priorCount)
      bad('rollback', 'ROLLBACK_HEAD_REGRESSION',
        `chain length ${chain.length} regressed below the prior anchored length ${priorCount} (rollback attack)`, 'chain');
    if (priorHead != null) {
      const anchored = priorCount != null
        ? chain[priorCount - 1]?.hash === priorHead
        : chain.some(e => e.hash === priorHead);
      if (!anchored)
        bad('rollback', 'ROLLBACK_OR_FORK',
          'prior anchored head is not an ancestor of this chain (rollback or fork)', 'anchor.priorHead');
    }
    if (opts.expectedHead && opts.expectedHead !== chainHead)
      bad('rollback', 'EXPECTED_HEAD_MISMATCH',
        'recomputed head != externally anchored expected head', 'chain');
    if (opts.expectedCount != null && chain.length !== opts.expectedCount)
      bad('rollback', 'EXPECTED_COUNT_MISMATCH',
        `chain length ${chain.length} != externally anchored count ${opts.expectedCount}`, 'chain');
    if (!priorHead && !opts.expectedHead)
      warn('rollback', 'HEAD_NOT_ANCHORED',
        'no prior/expected head anchor: a fully rewritten chain cannot be detected from this bundle alone', 'chain');
  }

  // ---- reservations / idempotency -----------------------------------
  const normReservation = r => {
    const p = r?.payout ?? r ?? {};
    return { reservationId: r?.reservationId ?? p.reservationId ?? null,
      sender: p.sender ?? r?.sender ?? null,
      destination: p.destination ?? null, asset: p.asset ?? null,
      amount: p.amount ?? null, memo: p.memo ?? '',
      idempotencyKey: p.idempotencyKey ?? r?.idempotencyKey ?? null,
      status: r?.status ?? 'reserved', binding: r?.binding ?? null,
      expiresAtMs: r?.expiresAtMs ?? (r?.expiresAt ? Date.parse(r.expiresAt) : null),
      settledAtMs: r?.settledAtMs ?? null, raw: r };
  };
  const resList = (reservations || []).map(normReservation);
  const resById = new Map();
  const activeStatuses = new Set(['reserved', 'settled', 'active', 'pending']);
  const idemOwners = new Map();
  resList.forEach((r, i) => {
    const path = `reservations[${i}]`;
    if (!r.reservationId || !r.sender || !r.destination || !r.asset)
      missing('idempotency', 'RESERVATION_IDENTITY_MISSING',
        'reservation is missing reservationId/sender/destination/asset', path);
    const stroops = parseStroopsIndependent(r.amount);
    if (stroops === null || stroops <= 0n)
      bad('idempotency', 'RESERVATION_AMOUNT_INVALID',
        'reservation amount is not a positive Stellar amount', path);
    if (r.idempotencyKey === '')
      bad('idempotency', 'EMPTY_IDEMPOTENCY_KEY',
        'idempotency key present but empty (ambiguous identity)', path);
    if (r.reservationId) {
      const prior = resById.get(r.reservationId);
      if (prior) {
        const samePayout = prior.sender === r.sender
          && prior.destination === r.destination
          && normalizeAsset(prior.asset) === normalizeAsset(r.asset)
          && parseStroopsIndependent(prior.amount) === stroops
          && (prior.memo ?? '') === (r.memo ?? '');
        bad('replay', samePayout ? 'DUPLICATE_RESERVATION_RECORD'
            : 'RESERVATION_ID_CONFLICT',
          samePayout ? 'same reservation recorded twice (replay)'
            : 'one reservationId bound to two different payouts', path);
      } else resById.set(r.reservationId, r);
    }
    if (r.idempotencyKey && activeStatuses.has(r.status)) {
      const key = `${r.sender}\n${r.idempotencyKey}`;
      const owner = idemOwners.get(key);
      if (owner && owner !== r.reservationId)
        bad('idempotency', 'DUPLICATE_RESERVATION',
          `sender+idempotencyKey already reserved by ${owner}; a second active reservation would risk double-pay`, path);
      else idemOwners.set(key, r.reservationId);
    }
    if (r.status === 'settled' && r.expiresAtMs != null
        && r.settledAtMs != null && r.settledAtMs > r.expiresAtMs)
      bad('idempotency', 'SETTLED_AFTER_RESERVATION_EXPIRY',
        'reservation settled after its lease expired', path);
  });

  // ---- settlements / binding ----------------------------------------
  const opKeyOwners = new Map();   // network:hash:index -> reservationId
  const settlementByReservation = new Map();
  const seenSettlements = new Set();
  (settlements || []).forEach((s, i) => {
    const path = `settlements[${i}]`;
    const res = s?.reservationId ? resById.get(s.reservationId) : null;
    if (reservations && s?.reservationId && !res)
      bad('settlementBinding', 'SETTLEMENT_UNKNOWN_RESERVATION',
        `settlement references unknown reservation ${s.reservationId}`, path);
    if (!s?.reservationId)
      missing('settlementBinding', 'SETTLEMENT_UNBOUND',
        'settlement carries no reservationId binding', path);
    const hash = typeof s?.hash === 'string' ? s.hash.toLowerCase() : '';
    if (!HASH_RE.test(hash))
      bad('settlementBinding', 'SETTLEMENT_HASH_MALFORMED',
        'settlement hash is not 64-char lowercase hex', path);
    if (s?.successful !== true)
      bad('settlementBinding', 'SETTLEMENT_NOT_SUCCESSFUL',
        'only a successful ledger transaction can settle a reservation', path);
    if (!Number.isInteger(s?.ledger) || s.ledger <= 0)
      bad('settlementBinding', 'SETTLEMENT_LEDGER_INVALID',
        'settlement ledger must be a positive integer', path);
    if (!Number.isInteger(s?.operationIndex) || s.operationIndex < 0)
      missing('settlementBinding', 'SETTLEMENT_OPERATION_UNBOUND',
        'settlement has no bound operation index (ambiguous evidence)', path);
    const sNetwork = networkNameOf(s?.network ?? networkRaw);
    if (network && s?.network && sNetwork !== network)
      bad('settlementBinding', 'SETTLEMENT_NETWORK_MISMATCH',
        `settlement evidence is from ${sNetwork}, bundle is ${network}`, path);
    if (res?.binding?.transactionHash
        && res.binding.transactionHash.toLowerCase() !== hash)
      bad('settlementBinding', 'SETTLEMENT_HASH_BINDING_MISMATCH',
        'settlement hash differs from the hash bound to the reservation', path);
    if (res?.binding?.operationIndex != null
        && s?.operationIndex !== res.binding.operationIndex)
      bad('settlementBinding', 'SETTLEMENT_INDEX_BINDING_MISMATCH',
        'settlement operation index differs from the bound index', path);
    if (res?.binding?.network && sNetwork && res.binding.network !== sNetwork)
      bad('settlementBinding', 'SETTLEMENT_NETWORK_BINDING_MISMATCH',
        'settlement network differs from the network bound to the reservation', path);
    // Operation-level binding against the reservation payout.
    const payout = res || s?.payout || null;
    if (s?.operationsComplete !== true || !Array.isArray(s?.operations))
      missing('settlementBinding', 'SETTLEMENT_OPERATIONS_INCOMPLETE',
        'operation list is not proven complete; partial evidence never settles', path);
    else if (payout && Number.isInteger(s.operationIndex)) {
      const op = s.operations[s.operationIndex];
      if (!op)
        bad('settlementBinding', 'SETTLEMENT_OPERATION_MISSING',
          'bound operation index is outside the operation list', path);
      else {
        const opAsset = op.asset_type === 'native' ? 'XLM'
          : (op.asset_code && op.asset_issuer)
            ? `${op.asset_code}:${op.asset_issuer}`
            : normalizeAsset(op.asset);
        const checks = [
          ['type', op.type === 'payment'],
          ['sender', (op.source ?? op.source_account ?? s.sourceAccount) === payout.sender],
          ['destination', (op.to ?? op.destination) === payout.destination],
          ['asset', opAsset === normalizeAsset(payout.asset)],
          ['amount', parseStroopsIndependent(op.amount)
            === parseStroopsIndependent(payout.amount)],
        ];
        for (const [field, okField] of checks)
          if (!okField)
            bad('settlementBinding', 'SETTLEMENT_OPERATION_MISMATCH',
              `bound operation ${field} does not match the reservation payout`, path);
      }
      const wantMemo = payout.memo ?? '';
      const memoType = s.memoType ?? (s.memo ? 'text' : 'none');
      if (wantMemo ? (memoType !== 'text' || (s.memo ?? '') !== wantMemo)
          : !(memoType === 'none' && !(s.memo ?? '')))
        bad('settlementBinding', 'SETTLEMENT_MEMO_MISMATCH',
          'settlement memo (or memo type) does not match the reservation memo', path);
    }
    // Freshness at time of use: fetched -> settled/exported.
    const usedAtMs = s?.settledAtMs ?? exportedAtMs;
    if (!Number.isFinite(s?.fetchedAtMs))
      missing('settlementBinding', 'SETTLEMENT_FETCH_TIME_MISSING',
        'settlement evidence carries no fetchedAtMs', path);
    else if (usedAtMs != null) {
      if (s.fetchedAtMs > usedAtMs + CLOCK_SKEW_MS)
        bad('settlementBinding', 'SETTLEMENT_EVIDENCE_FROM_FUTURE',
          'evidence fetch time is after its time of use', path);
      else if (usedAtMs - s.fetchedAtMs > maxEvidenceAgeMs)
        bad('settlementBinding', 'SETTLEMENT_EVIDENCE_STALE',
          `evidence was ${usedAtMs - s.fetchedAtMs}ms old at time of use (max ${maxEvidenceAgeMs}ms)`, path);
    }
    // Evidence digest recompute when present.
    if (s?.evidenceDigest != null && payout) {
      const binding = { reservationId: s.reservationId ?? null,
        idempotencyKey: payout.idempotencyKey ?? null,
        planDigest: res?.binding?.planDigest ?? s.binding?.planDigest ?? null,
        envelopeDigest: res?.binding?.envelopeDigest ?? s.binding?.envelopeDigest ?? null,
        receiptDigest: res?.binding?.receiptDigest ?? s.binding?.receiptDigest ?? null };
      const core = { network: sNetwork, hash, ledger: s.ledger,
        operationIndex: s.operationIndex, sender: payout.sender,
        destination: payout.destination,
        asset: normalizeAsset(payout.asset),
        amountStroops: String(parseStroopsIndependent(payout.amount) ?? ''),
        memo: payout.memo ?? '', createdAt: s.createdAt ?? null,
        fetchedAtMs: s.fetchedAtMs };
      const recomputed = independentSha256Hex(
        'stellar-aegis/settlement-evidence/v1\n'
        + independentCanonicalJson({ binding, core }));
      if (recomputed !== s.evidenceDigest)
        bad('settlementBinding', 'SETTLEMENT_DIGEST_MISMATCH',
          'recomputed settlement evidence digest differs (modified settlement)', path);
    }
    // Replay / duplicate settlement evidence.
    if (HASH_RE.test(hash) && Number.isInteger(s?.operationIndex)) {
      const key = `${sNetwork}:${hash}:${s.operationIndex}`;
      const owner = opKeyOwners.get(key);
      if (owner && owner !== s.reservationId)
        bad('replay', 'OPERATION_PROVES_TWO_PAYMENTS',
          `one ledger operation already settles ${owner}; it cannot also settle ${s.reservationId}`, path);
      else opKeyOwners.set(key, s.reservationId);
      const identity = `${s.reservationId}:${key}`;
      if (seenSettlements.has(identity))
        bad('replay', 'REPLAYED_SETTLEMENT',
          'same settlement evidence recorded twice for one reservation', path);
      seenSettlements.add(identity);
      const prior = settlementByReservation.get(s.reservationId);
      if (prior && prior !== key)
        bad('replay', 'CONFLICTING_SETTLEMENT',
          'reservation settled by two different ledger operations', path);
      settlementByReservation.set(s.reservationId, key);
    }
  });

  // ---- receipts: forged-receipt gates + digest recompute ------------
  const receipts = [];
  if (receiptItems) {
    if (!receiptItems.length)
      missing('receiptIntegrity', 'NO_RECEIPTS', 'receipt section is present but empty', 'receipts');
    if (isEvidenceBundle) {
      if (!Number.isInteger(doc.receiptCount)
          || doc.receiptCount !== receiptItems.length)
        bad('rollback', 'RECEIPT_COUNT_MISMATCH',
          `receiptCount ${doc.receiptCount} != actual ${receiptItems.length} (missing/extra entries)`, 'receiptCount');
      if (opts.expectedCount != null && !chain
          && receiptItems.length !== opts.expectedCount)
        bad('rollback', 'EXPECTED_COUNT_MISMATCH',
          `receipt count ${receiptItems.length} != anchored count ${opts.expectedCount}`, 'receipts');
    }
    const passphrase = passphraseOf(networkRaw);
    let prev = networkRaw ? evidenceGenesisDigest(passphrase) : null;
    const seenDigests = new Set(), byPayment = new Map(), byIdem = new Map();
    receiptItems.forEach((item, i) => {
      const entryShaped = item && typeof item === 'object' && 'receipt' in item;
      const r = entryShaped ? item.receipt : item;
      const path = `receipts[${i}]`;
      if (entryShaped && networkRaw) {
        if (item.seq !== i)
          bad('hashChain', 'RECEIPT_SEQ_GAP', `receipt seq ${item.seq} at position ${i}`, path);
        if (item.prevDigest !== prev)
          bad('hashChain', 'RECEIPT_PREV_DIGEST_MISMATCH',
            'receipt prevDigest does not match the previous chain digest', path);
        const want = evidenceEntryDigest(passphrase, i, prev, r?.integrityDigest || '');
        if (item.chainDigest !== want)
          bad('hashChain', 'RECEIPT_CHAIN_DIGEST_MISMATCH',
            'recomputed evidence-chain digest differs (modified entry)', path);
        prev = item.chainDigest;
      }
      if (!r || typeof r !== 'object') {
        bad('receiptIntegrity', 'RECEIPT_NOT_OBJECT', 'receipt is not an object', path); return;
      }
      receipts.push(r);
      const fail = (code, detail) => bad('receiptIntegrity', code, detail, path);
      if (!r.paymentId || !r.sender || !r.destination || !r.asset)
        fail('RECEIPT_IDENTITY_MISSING', 'receipt identity fields must be non-empty');
      if (!['PROPOSED', 'EXECUTED', 'VERIFIED', 'FAILED', 'UNKNOWN'].includes(r.status))
        fail('RECEIPT_STATUS_UNKNOWN', `unknown receipt status ${r.status}`);
      const stroops = parseStroopsIndependent(r.amount);
      if (stroops === null || stroops <= 0n)
        fail('RECEIPT_AMOUNT_INVALID', 'receipt amount must be a positive Stellar amount');
      if (r.idempotencyKey === '' || r.transactionHash === '')
        fail('RECEIPT_OPTIONAL_AMBIGUOUS',
          'optional identity fields must be absent or non-empty');
      if (!['GO', 'RISKY', 'WILL FAIL'].includes(r.preflightVerdict))
        fail('RECEIPT_VERDICT_UNKNOWN', 'preflight verdict is not a known verdict');
      if (!['READY FOR HUMAN SIGNING', 'DRAFT — DO NOT SIGN'].includes(r.finalGateResult))
        fail('RECEIPT_GATE_UNKNOWN', 'final gate result is not a known gate label');
      if (r.operationIndex != null && (!Number.isInteger(r.operationIndex)
          || r.operationIndex < 0 || r.operationIndex >= 100))
        fail('RECEIPT_OPERATION_INDEX_RANGE', 'operation index out of range');
      if (r.ledger != null && (!Number.isInteger(r.ledger) || r.ledger <= 0))
        fail('RECEIPT_LEDGER_INVALID', 'receipt ledger must be positive when present');
      if (r.transactionHash != null && !HASH_RE.test(r.transactionHash))
        fail('RECEIPT_HASH_MALFORMED', 'transactionHash is not 64-char lowercase hex');
      if (!(r.issuedAtMs >= 0) || !(r.evidenceFetchedAtMs >= 0)
          || !(r.evidenceFreshnessMs >= 0)
          || r.evidenceFetchedAtMs > r.issuedAtMs
          || r.issuedAtMs - r.evidenceFetchedAtMs > r.evidenceFreshnessMs)
        fail('RECEIPT_EVIDENCE_STALE',
          'receipt evidence is stale or timestamps are inconsistent');
      if (exportedAtMs != null && Number.isFinite(r.issuedAtMs)
          && r.issuedAtMs > exportedAtMs + CLOCK_SKEW_MS)
        fail('RECEIPT_ISSUED_AFTER_EXPORT', 'receipt issued after the bundle export time');
      if (r.status === 'VERIFIED') {
        if (!r.transactionHash || !Number.isInteger(r.operationIndex)
            || !(r.ledger > 0) || r.ledgerVerificationResult !== 'proven'
            || r.finalGateResult !== 'READY FOR HUMAN SIGNING'
            || r.preflightVerdict === 'WILL FAIL')
          fail('VERIFIED_RECEIPT_UNPROVEN',
            'VERIFIED receipt requires hash, operation index, ledger, proven ledger verification and a passed final gate');
      } else if (r.status === 'EXECUTED') {
        if (!r.transactionHash || !Number.isInteger(r.operationIndex))
          fail('EXECUTED_RECEIPT_UNBOUND',
            'EXECUTED receipt requires a transaction hash and operation index');
        if (r.ledgerVerificationResult === 'proven')
          fail('EXECUTED_BUT_PROVEN', 'EXECUTED with proven evidence must be VERIFIED');
      } else if (r.status === 'PROPOSED') {
        if (r.ledgerVerificationResult === 'proven'
            || r.transactionHash != null || r.ledger != null)
          fail('PROPOSED_CLAIMS_SETTLEMENT',
            'a proposed action must never claim a transaction, ledger or proven settlement');
      } else if (r.ledgerVerificationResult === 'proven') {
        fail('UNKNOWN_OR_FAILED_CLAIMS_PROVEN',
          'an unknown/failed action must never claim proven settlement');
      }
      if (!HASH_RE.test(r.integrityDigest || '')
          || r.integrityDigest !== recomputeReceiptDigest(r))
        fail('RECEIPT_DIGEST_MISMATCH',
          'recomputed receipt integrity digest differs (forged or modified receipt)');
      // Replay / conflicts across receipts.
      if (seenDigests.has(r.integrityDigest))
        bad('replay', 'REPLAYED_RECEIPT', 'exact receipt appears twice', path);
      seenDigests.add(r.integrityDigest);
      const priorDigest = byPayment.get(r.paymentId);
      if (priorDigest && priorDigest !== r.integrityDigest)
        bad('replay', 'PAYMENT_ID_CONFLICT',
          'payment id already bound to a different receipt', path);
      byPayment.set(r.paymentId, r.integrityDigest);
      if (r.transactionHash && Number.isInteger(r.operationIndex)) {
        const key = `${network}:${r.transactionHash}:${r.operationIndex}`;
        const owner = opKeyOwners.get(key);
        if (owner && owner !== r.paymentId && !resById.has(r.paymentId))
          bad('replay', 'OPERATION_PROVES_TWO_PAYMENTS',
            'one ledger operation cannot prove two payments', path);
        else if (!owner) opKeyOwners.set(key, r.paymentId);
      }
      if (r.idempotencyKey) {
        const key = `${r.sender}\n${r.idempotencyKey}`;
        const owner = byIdem.get(key);
        if (owner && owner !== r.paymentId)
          bad('idempotency', 'IDEMPOTENCY_CONFLICT',
            'one sender+idempotency key cannot prove two payments', path);
        byIdem.set(key, r.paymentId);
        const resOwner = idemOwners.get(key);
        if (resOwner && resOwner !== r.paymentId)
          bad('idempotency', 'RECEIPT_RESERVATION_IDEMPOTENCY_MISMATCH',
            'receipt idempotency key is reserved by a different reservation', path);
      }
      // Cross-binding receipt <-> reservation / settlement.
      const res = resById.get(r.paymentId);
      if (res) {
        const mismatches = [];
        if (res.sender !== r.sender) mismatches.push('sender');
        if (res.destination !== r.destination) mismatches.push('destination');
        if (normalizeAsset(res.asset) !== normalizeAsset(r.asset)) mismatches.push('asset');
        if (parseStroopsIndependent(res.amount) !== stroops) mismatches.push('amount');
        if ((res.memo ?? '') !== (r.memo ?? '')) mismatches.push('memo');
        if (mismatches.length)
          bad('settlementBinding', 'RECEIPT_RESERVATION_MISMATCH',
            `receipt ${mismatches.join('/')} does not match its reservation`, path);
      }
      if (r.status === 'VERIFIED' && settlements) {
        const key = `${network}:${r.transactionHash}:${r.operationIndex}`;
        if (settlementByReservation.get(r.paymentId) !== key)
          bad('settlementBinding', 'VERIFIED_RECEIPT_WITHOUT_SETTLEMENT',
            'VERIFIED receipt has no matching settlement record in the bundle', path);
      }
    });
    if (isEvidenceBundle && networkRaw) {
      if (doc.headDigest !== prev)
        bad('rollback', 'HEAD_DIGEST_MISMATCH',
          'declared headDigest does not match the recomputed evidence-chain head', 'headDigest');
      if (opts.expectedHead && opts.expectedHead !== prev)
        bad('rollback', 'EXPECTED_HEAD_MISMATCH',
          'evidence-chain head != externally anchored expected head', 'headDigest');
      if (!opts.expectedHead)
        warn('rollback', 'HEAD_NOT_ANCHORED',
          'no expected head anchor: a fully rewritten bundle cannot be detected from itself alone', 'headDigest');
      chainHead = prev;
    }
  }

  // ---- authorizations: expiry + one-time consumption ----------------
  const authConsumptions = new Map();
  (authorizations || []).forEach((a, i) => {
    const path = `authorizations[${i}]`;
    if (!a?.id) missing('authorizationExpiry', 'AUTHORIZATION_ID_MISSING',
      'authorization carries no id', path);
    if (!Number.isFinite(a?.issuedAtMs) || !Number.isFinite(a?.expiresAtMs))
      missing('authorizationExpiry', 'AUTHORIZATION_WINDOW_MISSING',
        'authorization must carry issuedAtMs and expiresAtMs', path);
    else {
      if (a.expiresAtMs <= a.issuedAtMs)
        bad('authorizationExpiry', 'AUTHORIZATION_WINDOW_INVALID',
          'authorization expires at or before it was issued', path);
      const usedAtMs = a.consumedAtMs ?? a.usedAtMs ?? null;
      if (usedAtMs != null && usedAtMs > a.expiresAtMs)
        bad('authorizationExpiry', 'EXPIRED_AUTHORIZATION_USED',
          `authorization consumed ${usedAtMs - a.expiresAtMs}ms after it expired`, path);
      if (usedAtMs != null && usedAtMs < a.issuedAtMs)
        bad('authorizationExpiry', 'AUTHORIZATION_USED_BEFORE_ISSUE',
          'authorization consumed before it was issued', path);
      if (usedAtMs == null && ['ACTIVE', 'VALID', 'ISSUED'].includes(a.status)
          && nowMs > a.expiresAtMs)
        bad('authorizationExpiry', 'EXPIRED_AUTHORIZATION_CLAIMED_ACTIVE',
          'authorization is expired but still claimed active', path);
    }
    if (a?.envelopeDigest != null && !HASH_RE.test(a.envelopeDigest))
      bad('authorizationExpiry', 'AUTHORIZATION_ENVELOPE_DIGEST_MALFORMED',
        'envelopeDigest is not 64-char lowercase hex', path);
    if (a?.network && network && networkNameOf(a.network) !== network)
      bad('authorizationExpiry', 'AUTHORIZATION_NETWORK_MISMATCH',
        'authorization network differs from the bundle network', path);
    if (a?.id && (a.consumedAtMs != null || a.usedAtMs != null
        || a.status === 'CONSUMED')) {
      const count = (authConsumptions.get(a.id) || 0) + 1;
      authConsumptions.set(a.id, count);
      if (count > 1)
        bad('replay', 'AUTHORIZATION_CONSUMED_TWICE',
          'one-time signing authorization consumed more than once', path);
    }
    if (Number.isInteger(a?.consumedCount) && a.consumedCount > 1)
      bad('replay', 'AUTHORIZATION_CONSUMED_TWICE',
        'one-time signing authorization consumed more than once', path);
  });

  // ---- state transitions ---------------------------------------------
  const declaredTransitions = Array.isArray(doc.transitions)
    ? doc.transitions.map((t, i) => ({ id: t.id ?? t.paymentId
        ?? t.reservationId ?? null, from: t.from, to: t.to,
        atMs: t.atMs ?? null, evidence: t.evidence ?? null,
        source: `transitions[${i}]` })) : [];
  // Identical transition recorded in both the chain and the declared
  // list is one event; a duplicate within one source is a replay.
  const transitionKey = t => independentCanonicalJson(
    { id: t.id, from: t.from, to: t.to, atMs: t.atMs });
  const seenInSource = new Map();
  const transitions = [];
  for (const t of [...chainTransitions, ...declaredTransitions]) {
    const sourceKind = t.source.startsWith('chain') ? 'chain' : 'declared';
    const key = transitionKey(t);
    const sources = seenInSource.get(key) || new Set();
    if (sources.has(sourceKind))
      bad('replay', 'REPLAYED_TRANSITION',
        `transition ${t.from} -> ${t.to} for ${t.id} recorded twice`, t.source);
    sources.add(sourceKind); seenInSource.set(key, sources);
    if (sourceKind === 'chain' || !sources.has('chain')) transitions.push(t);
  }
  const provenFor = id => {
    if (id && settlementByReservation.has(id)) return true;
    return receipts.some(r => r.paymentId === id && r.status === 'VERIFIED'
      && r.ledgerVerificationResult === 'proven');
  };
  const byEntity = new Map();
  for (const t of transitions) {
    if (!byEntity.has(t.id)) byEntity.set(t.id, []);
    byEntity.get(t.id).push(t);
  }
  for (const [id, list] of byEntity) {
    let current = null, lastAtMs = null, reissueProposals = 0;
    list.forEach((t, i) => {
      const path = t.source;
      if (!ALL_STATES.has(t.from) || !ALL_STATES.has(t.to)) {
        bad('stateTransitions', 'UNKNOWN_STATE',
          `transition ${t.from} -> ${t.to} names an unknown state`, path); return;
      }
      if (current === null && t.from !== 'NOT_SUBMITTED')
        bad('stateTransitions', 'HISTORY_STARTS_MID_LIFECYCLE',
          `first recorded transition starts at ${t.from}, not NOT_SUBMITTED (truncated history)`, path);
      if (current !== null && t.from !== current)
        bad('stateTransitions', 'TRANSITION_DISCONTINUITY',
          `transition claims from=${t.from} but the previous state was ${current}`, path);
      if (lastAtMs != null && t.atMs != null && t.atMs < lastAtMs)
        bad('stateTransitions', 'TRANSITION_TIMESTAMP_BACKWARDS',
          'transition timestamp goes backwards', path);
      if (t.atMs != null) lastAtMs = t.atMs;
      const table = (RECOVERY_ONLY.has(t.from) || RECOVERY_ONLY.has(t.to))
        ? RECOVERY_TRANSITIONS : SUBMISSION_TRANSITIONS;
      // CONFIRMED -> SETTLEMENT_VERIFIED exists only in the recovery
      // lifecycle; a submission entity reaching it is a recovery entity.
      const legal = t.from === t.to
        ? !['CONFIRMED', 'FAILED'].includes(t.to)
        : (table[t.from] || []).includes(t.to)
          || (t.from === 'CONFIRMED' && t.to === 'SETTLEMENT_VERIFIED');
      if (!legal)
        bad('stateTransitions', 'ILLEGAL_TRANSITION',
          `illegal transition ${t.from} -> ${t.to}`, path);
      const ev = t.evidence || {};
      const bindableProof = ev.ledgerProven === true && HASH_RE.test(ev.hash || '')
        && Number.isInteger(ev.ledger) && ev.ledger > 0
        && Number.isInteger(ev.operationIndex);
      if (t.to === 'CONFIRMED' && !bindableProof && !provenFor(id))
        bad('unknownGate',
          t.from === 'UNKNOWN' ? 'UNKNOWN_TO_CONFIRMED_WITHOUT_PROOF'
            : 'CONFIRMED_WITHOUT_PROOF',
          'CONFIRMED requires bindable ledger proof (hash+ledger+operationIndex) or a matching settlement/VERIFIED receipt in the bundle; a bare ledgerProven claim is not proof', path);
      if (t.to === 'FAILED') {
        const failedProof = (ev.successful === false && HASH_RE.test(ev.hash || '')
            && Number.isInteger(ev.ledger))
          || (ev.lookup === 'not_found' && Number.isFinite(ev.maxTimeSec)
            && t.atMs != null && t.atMs > ev.maxTimeSec * 1000);
        if (!failedProof)
          bad('unknownGate', 'FAILED_WITHOUT_PROOF',
            'FAILED requires ledger proof (unsuccessful inclusion, or not-found after timebound expiry); uncertain is never FAILED', path);
      }
      if (t.to === 'SETTLEMENT_VERIFIED'
          && !(HASH_RE.test(ev.hash || '') && Number.isInteger(ev.operationIndex)
            && Number.isInteger(ev.ledger)) && !provenFor(id))
        bad('settlementBinding', 'SETTLEMENT_VERIFIED_UNBOUND',
          'SETTLEMENT_VERIFIED requires hash+ledger+operationIndex binding', path);
      if (t.to === 'REISSUE_ELIGIBLE' && ev.freshEvidence !== true)
        bad('recoveryCompleteness', 'REISSUE_WITHOUT_FRESH_EVIDENCE',
          'reissue eligibility requires fresh trustline/balance/auth evidence re-read from the ledger', path);
      if (t.to === 'REPAIR_VERIFIED' && ev.freshEvidence !== true
          && ev.ledgerProven !== true)
        bad('recoveryCompleteness', 'REPAIR_VERIFIED_WITHOUT_EVIDENCE',
          'repair verification requires fresh ledger evidence; operator execution is not verification', path);
      if (t.to === 'REISSUE_PROPOSED') {
        reissueProposals++;
        if (reissueProposals > 1)
          bad('replay', 'DUPLICATE_REISSUE',
            'reissue proposed more than once for one payout', path);
      }
      current = t.to;
    });
  }

  // ---- recovery completeness ------------------------------------------
  (recoveries || []).forEach((rec, i) => {
    const path = `recovery[${i}]`;
    const history = byEntity.get(rec.id) || [];
    const finalState = history.length ? history[history.length - 1].to : null;
    if (rec.state && !ALL_STATES.has(rec.state))
      bad('recoveryCompleteness', 'RECOVERY_STATE_UNKNOWN',
        `unknown recovery state ${rec.state}`, path);
    if (history.length && rec.state && finalState !== rec.state)
      bad('recoveryCompleteness', 'RECOVERY_STATE_MISMATCH',
        `recovery snapshot claims ${rec.state} but the transition history ends at ${finalState}`, path);
    if (!history.length && rec.state && rec.state !== 'NOT_SUBMITTED')
      missing('recoveryCompleteness', 'RECOVERY_HISTORY_MISSING',
        `recovery is at ${rec.state} but the bundle carries no transition history to verify it`, path);
    const claimedComplete = rec.complete === true
      || rec.claimedComplete === true || doc.recoveryComplete === true;
    if (claimedComplete && rec.state !== 'SETTLEMENT_VERIFIED')
      bad('recoveryCompleteness', 'INCOMPLETE_RECOVERY_CLAIMED_COMPLETE',
        `recovery claimed complete at ${rec.state}; only SETTLEMENT_VERIFIED is a completed recovery`, path);
    if (opts.requireRecoveryComplete && rec.state !== 'SETTLEMENT_VERIFIED')
      missing('recoveryCompleteness', 'RECOVERY_INCOMPLETE',
        `recovery ends at ${rec.state}, not SETTLEMENT_VERIFIED`, path);
    if (Number.isInteger(rec.reissueCount) && rec.reissueCount > 1)
      bad('replay', 'DUPLICATE_REISSUE',
        `reissueCount ${rec.reissueCount} exceeds the one-reissue limit`, path);
    if (history.length && Number.isInteger(rec.reissueCount)) {
      const proposals = history.filter(t => t.to === 'REISSUE_PROPOSED').length;
      if (proposals !== rec.reissueCount)
        bad('recoveryCompleteness', 'REISSUE_COUNT_MISMATCH',
          `reissueCount ${rec.reissueCount} != ${proposals} REISSUE_PROPOSED transition(s) in history`, path);
    }
  });

  return finish({ findings, format: doc.format ?? null, network,
    head: chainHead,
    counts: { chainEntries: chain?.length ?? 0,
      receipts: receipts.length, reservations: resList.length,
      settlements: settlements?.length ?? 0,
      authorizations: authorizations?.length ?? 0,
      transitions: transitions.length,
      recoveries: recoveries?.length ?? 0 } });
}

function finish({ findings, format, network, head, counts }) {
  const errors = findings.filter(f => f.kind === 'invalid');
  const incomplete = findings.filter(f => f.kind === 'incomplete');
  const warnings = findings.filter(f => f.kind === 'warning');
  const categories = ['hashChain', 'stateTransitions', 'idempotency',
    'settlementBinding', 'unknownGate', 'replay', 'receiptIntegrity',
    'authorizationExpiry', 'rollback', 'recoveryCompleteness'];
  const checks = Object.fromEntries(categories.map(c =>
    [c, !findings.some(f => f.category === c && f.kind !== 'warning')]));
  const status = errors.length ? 'INVALID'
    : incomplete.length ? 'INCOMPLETE' : 'VALID';
  return { status, ok: status === 'VALID', format, network, head, counts,
    checks, findings, errors, incomplete, warnings,
    disclaimer: 'Independent recomputation of internal evidence only — '
      + 'NOT proof of payment. Verify each ledger hash on Horizon/explorer, '
      + 'and anchor the head externally to catch a fully rewritten bundle.' };
}

// --- deterministic example bundles (generated from code) --------------
// Fixed timestamps and synthetic identities: the examples verify the
// same way forever because freshness is judged at time of use.
const T0 = 1_798_000_000_000;
const SENDER = 'G' + 'A'.repeat(55);
const DESTINATION = 'G' + 'B'.repeat(55);
const TX_HASH = independentSha256Hex('aegis-independent-example/tx');
const FAILED_TX_HASH = independentSha256Hex('aegis-independent-example/failed-tx');

function appendExampleEntry(chain, type, payload, atMs) {
  const entry = { index: chain.length,
    prevHash: chain.length ? chain[chain.length - 1].hash : GENESIS,
    type, payload, atMs, expiresAtMs: null };
  entry.hash = recomputeChainEntryHash(entry);
  return [...chain, entry];
}
function sealExampleReceipt(r) {
  return { ...r, integrityDigest: recomputeReceiptDigest(r) };
}

export function buildExampleBundles() {
  const reservation = { reservationId: 'res-example-1', status: 'settled',
    sender: SENDER, destination: DESTINATION, asset: 'XLM',
    amount: '5.0000000', memo: 'aegis-example',
    idempotencyKey: 'example-key-1',
    binding: { network: 'testnet', transactionHash: TX_HASH, operationIndex: 0 },
    expiresAtMs: T0 + 86_400_000, settledAtMs: T0 + 120_000 };
  const settlement = { reservationId: 'res-example-1', network: 'testnet',
    hash: TX_HASH, ledger: 6_418_737, operationIndex: 0, successful: true,
    sourceAccount: SENDER, memo: 'aegis-example', memoType: 'text',
    createdAt: new Date(T0 + 110_000).toISOString(),
    fetchedAtMs: T0 + 115_000, settledAtMs: T0 + 120_000,
    operationsComplete: true,
    operations: [{ type: 'payment', source: SENDER, to: DESTINATION,
      asset_type: 'native', amount: '5.0000000' }] };
  settlement.evidenceDigest = independentSha256Hex(
    'stellar-aegis/settlement-evidence/v1\n' + independentCanonicalJson({
      binding: { reservationId: 'res-example-1',
        idempotencyKey: 'example-key-1', planDigest: null,
        envelopeDigest: null, receiptDigest: null },
      core: { network: 'testnet', hash: TX_HASH, ledger: 6_418_737,
        operationIndex: 0, sender: SENDER, destination: DESTINATION,
        asset: 'XLM', amountStroops: '50000000', memo: 'aegis-example',
        createdAt: settlement.createdAt, fetchedAtMs: T0 + 115_000 } }));
  const receipt = sealExampleReceipt({ paymentId: 'res-example-1',
    sender: SENDER, destination: DESTINATION, asset: 'XLM',
    amount: '5.0000000', memo: 'aegis-example',
    idempotencyKey: 'example-key-1', preflightVerdict: 'GO',
    finalGateResult: 'READY FOR HUMAN SIGNING', status: 'VERIFIED',
    transactionHash: TX_HASH, operationIndex: 0, ledger: 6_418_737,
    ledgerVerificationResult: 'proven', recoveryActions: [],
    reconciliationResult: 'matched', issuedAtMs: T0 + 121_000,
    evidenceFetchedAtMs: T0 + 115_000, evidenceFreshnessMs: 600_000 });
  const authorization = { id: 'auth-example-1', status: 'CONSUMED',
    issuedAtMs: T0 + 1_000, expiresAtMs: T0 + 301_000,
    consumedAtMs: T0 + 2_000, network: 'testnet',
    envelopeDigest: independentSha256Hex('aegis-independent-example/envelope') };

  const proof = { ledgerProven: true, hash: TX_HASH, ledger: 6_418_737,
    operationIndex: 0 };
  const recoveryPath = [
    ['NOT_SUBMITTED', 'SUBMITTED', {}],
    ['SUBMITTED', 'PENDING', {}],
    ['PENDING', 'UNKNOWN', {}],
    ['UNKNOWN', 'FAILED', { successful: false, hash: FAILED_TX_HASH, ledger: 6_418_700 }],
    ['FAILED', 'DIAGNOSED', {}],
    ['DIAGNOSED', 'REPAIR_REQUIRED', {}],
    ['REPAIR_REQUIRED', 'REPAIR_PROPOSED', {}],
    ['REPAIR_PROPOSED', 'REPAIR_EXECUTED_BY_OPERATOR', {}],
    ['REPAIR_EXECUTED_BY_OPERATOR', 'REPAIR_VERIFIED', { freshEvidence: true }],
    ['REPAIR_VERIFIED', 'REISSUE_ELIGIBLE', { freshEvidence: true }],
    ['REISSUE_ELIGIBLE', 'REISSUE_PROPOSED', {}],
    ['REISSUE_PROPOSED', 'SUBMITTED', {}],
    ['SUBMITTED', 'CONFIRMED', proof],
    ['CONFIRMED', 'SETTLEMENT_VERIFIED', proof],
  ];
  const buildChain = (path = recoveryPath) => {
    let chain = [];
    chain = appendExampleEntry(chain, 'reservation_created',
      { reservationId: 'res-example-1', idempotencyKey: 'example-key-1' }, T0);
    chain = appendExampleEntry(chain, 'authorization_consumed',
      { authorizationId: 'auth-example-1' }, T0 + 2_000);
    path.forEach(([from, to, evidence], i) => {
      chain = appendExampleEntry(chain, 'transition',
        { id: 'rec-example-1', from, to, evidence }, T0 + 10_000 + i * 5_000);
    });
    return chain;
  };
  const chain = buildChain();
  const valid = { format: INDEPENDENT_FORMAT, network: 'testnet',
    exportedAtMs: T0 + 200_000,
    note: 'Synthetic example generated by buildExampleBundles(); '
      + 'identities and hashes are illustrative, not a real payment.',
    chain, chainLength: chain.length,
    chainHead: chain[chain.length - 1].hash,
    anchor: { priorHead: chain[2].hash, priorCount: 3 },
    reservations: [reservation], settlements: [settlement],
    receipts: [receipt], authorizations: [authorization],
    recovery: { id: 'rec-example-1', state: 'SETTLEMENT_VERIFIED',
      complete: true, reissueCount: 1, updatedAtMs: T0 + 80_000 } };
  const clone = v => JSON.parse(JSON.stringify(v));

  const forgedReceipt = clone(valid);
  forgedReceipt.receipts[0].recoveryActions = ['forged-action'];

  const modifiedChain = clone(valid);
  modifiedChain.chain[1].payload.authorizationId = 'auth-attacker';

  const rollback = clone(valid);
  rollback.chain = rollback.chain.slice(0, 2);
  rollback.chainLength = 2;
  rollback.chainHead = rollback.chain[1].hash;
  rollback.anchor = { priorHead: valid.chainHead, priorCount: valid.chainLength };

  const unknownConfirmed = clone(valid);
  const unknownPath = [['NOT_SUBMITTED', 'SUBMITTED', {}],
    ['SUBMITTED', 'UNKNOWN', {}], ['UNKNOWN', 'CONFIRMED', {}]];
  unknownConfirmed.chain = buildChain(unknownPath);
  unknownConfirmed.chainLength = unknownConfirmed.chain.length;
  unknownConfirmed.chainHead =
    unknownConfirmed.chain[unknownConfirmed.chain.length - 1].hash;
  unknownConfirmed.anchor = { priorHead: unknownConfirmed.chain[2].hash, priorCount: 3 };
  unknownConfirmed.settlements = [];
  unknownConfirmed.receipts = [sealExampleReceipt({ ...receipt,
    status: 'UNKNOWN', transactionHash: undefined, operationIndex: undefined,
    ledger: undefined, ledgerVerificationResult: 'unproven',
    integrityDigest: undefined })];
  delete unknownConfirmed.receipts[0].transactionHash;
  delete unknownConfirmed.receipts[0].operationIndex;
  delete unknownConfirmed.receipts[0].ledger;
  unknownConfirmed.receipts[0].integrityDigest =
    recomputeReceiptDigest(unknownConfirmed.receipts[0]);
  unknownConfirmed.reservations[0].status = 'reserved';
  delete unknownConfirmed.reservations[0].settledAtMs;
  unknownConfirmed.recovery = { id: 'rec-example-1', state: 'CONFIRMED',
    complete: false, reissueCount: 0, updatedAtMs: T0 + 30_000 };

  const duplicateAndExpiredAuth = clone(valid);
  duplicateAndExpiredAuth.reservations.push({ ...clone(reservation),
    reservationId: 'res-example-2', status: 'reserved' });
  delete duplicateAndExpiredAuth.reservations[1].settledAtMs;
  duplicateAndExpiredAuth.authorizations[0].consumedAtMs = T0 + 400_000;

  const incompleteRecovery = clone(valid);
  const partialPath = recoveryPath.slice(0, 7); // ends REPAIR_PROPOSED
  incompleteRecovery.chain = buildChain(partialPath);
  incompleteRecovery.chainLength = incompleteRecovery.chain.length;
  incompleteRecovery.chainHead =
    incompleteRecovery.chain[incompleteRecovery.chain.length - 1].hash;
  incompleteRecovery.anchor =
    { priorHead: incompleteRecovery.chain[2].hash, priorCount: 3 };
  incompleteRecovery.recovery = { id: 'rec-example-1',
    state: 'REPAIR_PROPOSED', complete: true, reissueCount: 0,
    updatedAtMs: T0 + 50_000 };

  return { 'valid-bundle': valid,
    'invalid-forged-receipt': forgedReceipt,
    'invalid-modified-chain-hash': modifiedChain,
    'invalid-rollback-head': rollback,
    'invalid-unknown-to-confirmed': unknownConfirmed,
    'invalid-duplicate-reservation-expired-auth': duplicateAndExpiredAuth,
    'invalid-incomplete-recovery': incompleteRecovery };
}

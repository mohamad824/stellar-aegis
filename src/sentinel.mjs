// Feature A — Sentinel: deterministic anomaly / duplicate / conflict /
// replay detection over payment-like events, before signing or payout.
//
// Design contract (same fail-closed stance as the rest of Aegis):
//   * Pure and deterministic: no network, no platform imports, no
//     Date.now() — the caller supplies `nowMs`, and identical input +
//     policy always produce a byte-identical verdict and evidence
//     digest, in Node and in the browser.
//   * Three decisions only: ALLOW (nothing found), HOLD (a known-bad
//     pattern was proven from the evidence), UNKNOWN (the evidence is
//     missing/invalid/stale, so safety cannot be assessed). HOLD and
//     UNKNOWN both block; neither is ever silently upgraded to ALLOW.
//     When both occur, HOLD wins (a proven problem outranks an
//     unassessable one) and the UNKNOWN findings are still reported.
//   * Explainable: every finding carries the rule code, the event
//     indexes/ids involved, a human message, and the concrete observed
//     values vs. the threshold that fired. Evidence is digest-bound so
//     a verdict can be anchored in the Proof Network (proof-network.mjs)
//     and re-verified offline.
//   * No secrets: a secret seed (S...) presented as an address is a
//     critical HOLD and is redacted from evidence; memo text is never
//     echoed, only its hash.
//
// Event shape (aliases accepted, first present wins):
//   { id|paymentId|reservationId, sender|source|from,
//     destination|to|recipient, asset|assetLabel | assetCode+assetIssuer,
//     amount (decimal string, <=7 dp), memo, idempotencyKey,
//     transactionHash|txHash, operationIndex, ledger,
//     sequence|sourceSequence, nonce, status, network|networkPassphrase,
//     atMs|timestampMs|issuedAtMs|createdAtMs | timestamp (ISO string),
//     evidenceDigest|integrityDigest|digest }
//
// Lifecycle note: the same payment id may legitimately progress
// PROPOSED -> EXECUTED -> VERIFIED and gain a transaction hash. That is
// not a conflict. Changing the immutable economic fields (sender,
// destination, asset, amount, memo, idempotency key) under one id is.
import { sha256Hex } from './sha256.mjs';
import { canonicalJson } from './chain.mjs';
import { addressKind, validateAssetLabel, KNOWN_NETWORK_PASSPHRASES } from './validate.mjs';
import { verifyReceipt } from './evidence-receipt.mjs';

export const SENTINEL_DECISIONS = Object.freeze(['ALLOW', 'HOLD', 'UNKNOWN']);
export const SENTINEL_FORMAT = 'stellar-aegis/sentinel-evidence/v1';

// Rule catalogue: code -> category / decision / severity / description.
// Findings reference these so a reviewer can audit exactly what fired.
export const SENTINEL_RULES = Object.freeze([
  ['EMPTY_INPUT', 'input', 'UNKNOWN', 'medium', 'No events supplied; there is nothing to assess.'],
  ['INVALID_INPUT', 'input', 'UNKNOWN', 'medium', 'Input is not an array of event objects.'],
  ['INPUT_TOO_LARGE', 'input', 'UNKNOWN', 'high', 'Input exceeds policy.maxEvents; the tail was not assessed, so the batch cannot be allowed.'],
  ['INVALID_POLICY', 'input', 'UNKNOWN', 'high', 'Policy values are malformed; refusing to assess under an unknown policy.'],
  ['HISTORY_FULL', 'input', 'UNKNOWN', 'high', 'Sentinel history reached its cap; rotate/export before observing more.'],
  ['MISSING_FIELD', 'evidence', 'UNKNOWN', 'medium', 'A required field is absent, so duplicate/replay checks cannot cover this event.'],
  ['STALE_EVIDENCE', 'evidence', 'UNKNOWN', 'medium', 'Event timestamp is older than policy.maxEvidenceAgeMs relative to nowMs.'],
  ['FUTURE_TIMESTAMP', 'evidence', 'UNKNOWN', 'medium', 'Event timestamp is beyond nowMs + policy.futureSkewMs; clock or evidence is unreliable.'],
  ['UNKNOWN_STATUS', 'evidence', 'UNKNOWN', 'medium', 'Status is not in the known vocabulary (PROPOSED/EXECUTED/VERIFIED/FAILED/UNKNOWN).'],
  ['INCOMPLETE_SETTLEMENT_EVIDENCE', 'evidence', 'UNKNOWN', 'high', 'VERIFIED claimed without transaction hash and ledger to check it against.'],
  ['UNBOUND_TRANSACTION_HASH', 'evidence', 'UNKNOWN', 'medium', 'One transaction hash is claimed by several payments with no operation index to tell them apart.'],
  ['INVALID_AMOUNT', 'anomaly', 'HOLD', 'high', 'Amount is present but not a positive Stellar amount with at most 7 decimal places.'],
  ['INVALID_ADDRESS', 'anomaly', 'HOLD', 'high', 'Sender/destination is not a valid Stellar address (StrKey checksum), or is a secret seed.'],
  ['INVALID_ASSET', 'anomaly', 'HOLD', 'high', 'Asset label is malformed or an issued asset lacks a valid issuer.'],
  ['ASSET_ISSUER_MISMATCH', 'anomaly', 'HOLD', 'critical', 'Asset code is issued by an account other than the policy-known issuer (look-alike asset).'],
  ['INVALID_TX_HASH', 'anomaly', 'HOLD', 'high', 'Transaction hash is present but not 64 lowercase hex characters.'],
  ['INVALID_LEDGER_REF', 'anomaly', 'HOLD', 'medium', 'Operation index / ledger is present but out of range.'],
  ['SELF_PAYMENT', 'anomaly', 'HOLD', 'medium', 'Sender and destination are the same account.'],
  ['BLOCKED_DESTINATION', 'anomaly', 'HOLD', 'critical', 'Destination is on the policy blocklist.'],
  ['DESTINATION_NOT_ALLOWED', 'anomaly', 'HOLD', 'high', 'Destination is not on the policy allowlist.'],
  ['AMOUNT_OUTLIER', 'anomaly', 'HOLD', 'high', 'Amount is at least policy.amountOutlierFactor x the median amount for the same asset in this set.'],
  ['VELOCITY_COUNT', 'anomaly', 'HOLD', 'high', 'Sender exceeds policy.maxEventsPerSenderInWindow inside policy.velocityWindowMs.'],
  ['VELOCITY_AMOUNT', 'anomaly', 'HOLD', 'high', 'Sender amount sum exceeds policy.maxAmountStroopsPerSenderInWindow inside the velocity window.'],
  ['DESTINATION_CHURN', 'anomaly', 'HOLD', 'medium', 'Sender pays more distinct destinations than policy allows inside the velocity window.'],
  ['STRUCTURING', 'anomaly', 'HOLD', 'high', 'Repeated amounts just below policy.structuringThresholdStroops inside the velocity window.'],
  ['DUPLICATE_EXACT', 'duplicate', 'HOLD', 'critical', 'The exact same payment (id + economic fields + status/evidence) appears more than once: a replay.'],
  ['DUPLICATE_NEAR', 'duplicate', 'HOLD', 'high', 'Different ids, same sender/destination/asset/amount/memo inside policy.duplicateWindowMs.'],
  ['DUPLICATE_IDEMPOTENCY', 'duplicate', 'HOLD', 'high', 'Same sender + idempotency key reused for a second payment id with identical economics.'],
  ['DUPLICATE_SETTLEMENT', 'duplicate', 'HOLD', 'critical', 'One ledger operation (transaction hash + operation index) is claimed as proof for two payments.'],
  ['CONFLICT_PAYMENT_ID', 'conflict', 'HOLD', 'critical', 'One payment id is bound to two different sets of economic fields, or its status regresses.'],
  ['CONFLICT_IDEMPOTENCY', 'conflict', 'HOLD', 'critical', 'One sender + idempotency key is bound to payments with different economics.'],
  ['CONFLICT_NETWORK', 'conflict', 'HOLD', 'critical', 'Events span multiple networks, or disagree with policy.expectedNetwork.'],
  ['CONFLICT_SEQUENCE_TIME', 'conflict', 'HOLD', 'medium', 'Sender sequence increases while timestamps go backwards beyond the allowed skew.'],
  ['STATUS_EVIDENCE_CONFLICT', 'conflict', 'HOLD', 'high', 'Status contradicts its evidence (e.g. PROPOSED already claiming a transaction).'],
  ['REPLAY_EVIDENCE_DIGEST', 'replay', 'HOLD', 'critical', 'One evidence/integrity digest is presented for two different payments.'],
  ['REPLAY_SEQUENCE', 'replay', 'HOLD', 'critical', 'One sender sequence number is reused for a different payment.'],
  ['REPLAY_NONCE', 'replay', 'HOLD', 'critical', 'One sender nonce is reused for a different payment.'],
  ['FINDINGS_TRUNCATED', 'input', 'UNKNOWN', 'medium', 'Finding list hit the reporting cap; counts in evidence remain complete.'],
].map(([code, category, decision, severity, description]) =>
  Object.freeze({ code, category, decision, severity, description })));
const RULE = new Map(SENTINEL_RULES.map(r => [r.code, r]));
const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };
const STATUSES = ['PROPOSED', 'EXECUTED', 'VERIFIED', 'FAILED', 'UNKNOWN'];
const STATUS_RANK = { PROPOSED: 0, EXECUTED: 1, VERIFIED: 2 };
const MAX_FINDINGS = 500;
const MAX_INDEXES_PER_FINDING = 50;

export const DEFAULT_SENTINEL_POLICY = Object.freeze({
  maxEvents: 10000,
  duplicateWindowMs: 10 * 60_000,          // near-duplicate window; 0/null disables
  velocityWindowMs: 60_000,
  maxEventsPerSenderInWindow: 100,         // conservative: mass payouts are legitimate
  maxAmountStroopsPerSenderInWindow: null, // string|number|BigInt stroops; null disables
  maxDistinctDestinationsPerSenderInWindow: null, // null disables (payout batches churn legitimately)
  amountOutlierFactor: 20,
  amountOutlierMinSample: 8,
  structuringThresholdStroops: null,       // null disables structuring detection
  structuringMinCount: 3,
  structuringBandBps: 9000,                // amounts in [90%, 100%) of threshold count
  maxEvidenceAgeMs: 15 * 60_000,           // only applied when nowMs is supplied; null disables
  futureSkewMs: 60_000,
  validateAddresses: true,
  requireIdempotencyKey: false,
  requireTimestamp: true,
  expectedNetwork: null,                   // 'public'|'testnet'|'futurenet'|passphrase
  knownIssuers: Object.freeze({}),         // assetCode -> issuer account
  blockedDestinations: Object.freeze([]),
  allowedDestinations: null,               // array enables allowlist mode
});

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const pick = (e, names) => {
  for (const n of names) if (e[n] !== undefined && e[n] !== null && e[n] !== '') return e[n];
  return null;
};
const asId = v => (typeof v === 'string' && v.length > 0 ? v
  : (typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : null));

// Decimal string -> stroops (BigInt), or null when malformed. Numbers are
// accepted only when their shortest representation is an exact Stellar
// amount; callers should pass strings (floats cannot represent stroops).
export function amountToStroops(value) {
  if (typeof value === 'bigint') return value > 0n ? value * 10_000_000n : null;
  const s = typeof value === 'number'
    ? (Number.isFinite(value) ? String(value) : '')
    : (typeof value === 'string' ? value.trim() : '');
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(s);
  if (!m) return null;
  const stroops = BigInt(m[1]) * 10_000_000n + BigInt((m[2] || '').padEnd(7, '0') || '0');
  return stroops > 0n ? stroops : null;
}
const stroopsPolicy = v => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return v > 0n ? v : undefined;
  if (typeof v === 'string' && /^\d+$/.test(v)) { const b = BigInt(v); return b > 0n ? b : undefined; }
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return BigInt(v);
  return undefined; // malformed
};

function resolvePolicy(policy) {
  if (policy === undefined || policy === null) policy = {};
  if (!isObj(policy)) return { errors: ['policy must be an object'] };
  const p = { ...DEFAULT_SENTINEL_POLICY, ...policy };
  const errors = [];
  const intAtLeast = (name, min, { nullable = false } = {}) => {
    if (nullable && (p[name] === null || p[name] === undefined)) { p[name] = null; return; }
    if (!Number.isSafeInteger(p[name]) || p[name] < min)
      errors.push(`policy.${name} must be an integer >= ${min}${nullable ? ' or null' : ''}`);
  };
  intAtLeast('maxEvents', 1);
  intAtLeast('duplicateWindowMs', 0, { nullable: true });
  intAtLeast('velocityWindowMs', 1);
  intAtLeast('maxEventsPerSenderInWindow', 1, { nullable: true });
  intAtLeast('maxDistinctDestinationsPerSenderInWindow', 1, { nullable: true });
  intAtLeast('amountOutlierMinSample', 2);
  intAtLeast('structuringMinCount', 2);
  intAtLeast('maxEvidenceAgeMs', 0, { nullable: true });
  intAtLeast('futureSkewMs', 0);
  if (!(typeof p.amountOutlierFactor === 'number' && Number.isFinite(p.amountOutlierFactor)
      && p.amountOutlierFactor > 1))
    errors.push('policy.amountOutlierFactor must be a number > 1');
  if (!Number.isSafeInteger(p.structuringBandBps) || p.structuringBandBps < 1
      || p.structuringBandBps > 9999)
    errors.push('policy.structuringBandBps must be an integer in 1..9999');
  for (const name of ['maxAmountStroopsPerSenderInWindow', 'structuringThresholdStroops']) {
    const v = stroopsPolicy(p[name]);
    if (v === undefined) errors.push(`policy.${name} must be positive stroops (string|number|BigInt) or null`);
    else p[name] = v;
  }
  for (const name of ['validateAddresses', 'requireIdempotencyKey', 'requireTimestamp'])
    if (typeof p[name] !== 'boolean') errors.push(`policy.${name} must be a boolean`);
  if (!isObj(p.knownIssuers)
      || !Object.entries(p.knownIssuers).every(([k, v]) => k && typeof v === 'string' && v))
    errors.push('policy.knownIssuers must map asset codes to issuer strings');
  if (!Array.isArray(p.blockedDestinations)
      || !p.blockedDestinations.every(v => typeof v === 'string' && v))
    errors.push('policy.blockedDestinations must be an array of address strings');
  if (p.allowedDestinations !== null
      && (!Array.isArray(p.allowedDestinations)
        || !p.allowedDestinations.every(v => typeof v === 'string' && v)))
    errors.push('policy.allowedDestinations must be null or an array of address strings');
  if (p.expectedNetwork !== null && typeof p.expectedNetwork !== 'string')
    errors.push('policy.expectedNetwork must be a network name/passphrase string or null');
  return errors.length ? { errors } : { policy: p };
}

// Serializable view of the effective policy (BigInts -> strings, sets sorted)
// so evidence can be digested, exported, and reproduced exactly.
function policyView(p) {
  return {
    maxEvents: p.maxEvents, duplicateWindowMs: p.duplicateWindowMs,
    velocityWindowMs: p.velocityWindowMs,
    maxEventsPerSenderInWindow: p.maxEventsPerSenderInWindow,
    maxAmountStroopsPerSenderInWindow: p.maxAmountStroopsPerSenderInWindow?.toString() ?? null,
    maxDistinctDestinationsPerSenderInWindow: p.maxDistinctDestinationsPerSenderInWindow,
    amountOutlierFactor: p.amountOutlierFactor,
    amountOutlierMinSample: p.amountOutlierMinSample,
    structuringThresholdStroops: p.structuringThresholdStroops?.toString() ?? null,
    structuringMinCount: p.structuringMinCount, structuringBandBps: p.structuringBandBps,
    maxEvidenceAgeMs: p.maxEvidenceAgeMs, futureSkewMs: p.futureSkewMs,
    validateAddresses: p.validateAddresses,
    requireIdempotencyKey: p.requireIdempotencyKey,
    requireTimestamp: p.requireTimestamp, expectedNetwork: p.expectedNetwork,
    knownIssuers: { ...p.knownIssuers },
    blockedDestinations: [...p.blockedDestinations].sort(),
    allowedDestinations: p.allowedDestinations ? [...p.allowedDestinations].sort() : null,
  };
}

function normalizeNetwork(e) {
  const raw = pick(e, ['network', 'networkPassphrase', 'passphrase']);
  if (raw === null) return null;
  if (typeof raw !== 'string') return '__invalid__';
  const known = Object.entries(KNOWN_NETWORK_PASSPHRASES).find(([, v]) => v === raw);
  return known ? known[0] : raw; // names stay names; passphrases map to names
}
const expectedNetworkName = v => (v === null ? null
  : (Object.entries(KNOWN_NETWORK_PASSPHRASES).find(([, p]) => p === v)?.[0] ?? v));

// Normalize one event. Returns the canonical record plus per-field issues;
// never throws on hostile input.
export function normalizeSentinelEvent(event, index = 0) {
  const issues = []; // {code, field, detail}
  if (!isObj(event)) {
    return { index, valid: false, issues: [{ code: 'INVALID_INPUT', field: null,
      detail: 'event is not an object' }], record: null };
  }
  const id = asId(pick(event, ['id', 'paymentId', 'reservationId']));
  const senderRaw = pick(event, ['sender', 'source', 'from']);
  const destRaw = pick(event, ['destination', 'to', 'recipient']);
  const sender = typeof senderRaw === 'string' && senderRaw ? senderRaw : null;
  const destination = typeof destRaw === 'string' && destRaw ? destRaw : null;
  let asset = pick(event, ['asset', 'assetLabel']);
  if (asset === null && event.assetCode) {
    asset = event.assetIssuer ? `${event.assetCode}:${event.assetIssuer}` : String(event.assetCode);
  } else if (isObj(asset)) {
    asset = asset.issuer ? `${asset.code}:${asset.issuer}` : String(asset.code ?? '');
  } else if (asset !== null) asset = String(asset);
  const amountRaw = pick(event, ['amount']);
  const stroops = amountRaw === null ? null : amountToStroops(amountRaw);
  const memo = event.memo === undefined || event.memo === null ? '' : String(event.memo);
  const idempotencyKey = asId(pick(event, ['idempotencyKey', 'idempotency_key']));
  const txHashRaw = pick(event, ['transactionHash', 'txHash']);
  const transactionHash = typeof txHashRaw === 'string' ? txHashRaw.toLowerCase() : txHashRaw;
  const operationIndex = pick(event, ['operationIndex']);
  const ledger = pick(event, ['ledger']);
  const sequence = pick(event, ['sequence', 'sourceSequence']);
  const nonce = asId(pick(event, ['nonce']));
  const statusRaw = pick(event, ['status']);
  const status = typeof statusRaw === 'string' ? statusRaw.toUpperCase() : null;
  let atMs = pick(event, ['atMs', 'timestampMs', 'issuedAtMs', 'createdAtMs']);
  if (atMs === null && typeof event.timestamp === 'string') {
    const parsed = Date.parse(event.timestamp);
    atMs = Number.isFinite(parsed) ? parsed : '__invalid__';
  }
  const evidenceDigestRaw = pick(event, ['evidenceDigest', 'integrityDigest', 'digest']);
  const record = {
    index, id, sender, destination, asset,
    amountStroops: stroops?.toString() ?? null,
    memoHash: sha256Hex('stellar-aegis/sentinel/memo/v1\n' + memo),
    memoPresent: memo.length > 0,
    idempotencyKey,
    transactionHash: typeof transactionHash === 'string' ? transactionHash : null,
    operationIndex: operationIndex === null ? null : operationIndex,
    ledger: ledger === null ? null : ledger,
    sequence: sequence === null ? null : String(sequence),
    nonce, status, network: normalizeNetwork(event),
    atMs: typeof atMs === 'number' && Number.isFinite(atMs) ? Math.trunc(atMs) : null,
    atMsInvalid: atMs === '__invalid__' || (atMs !== null && typeof atMs !== 'number'),
    evidenceDigest: typeof evidenceDigestRaw === 'string'
      ? evidenceDigestRaw.toLowerCase() : null,
  };
  // Immutable economics: what a payment id / idempotency key is bound to.
  record.economics = {
    sender, destination, asset, amountStroops: record.amountStroops,
    memoHash: record.memoHash, idempotencyKey,
  };
  record.economicsDigest = sha256Hex('stellar-aegis/sentinel/economics/v1\n'
    + canonicalJson(record.economics));
  // Full fingerprint (economics + lifecycle/evidence state, excluding the
  // observation time): re-presenting this exact record is a replay even
  // if it arrives later.
  record.fingerprint = sha256Hex('stellar-aegis/sentinel/event/v1\n' + canonicalJson({
    id, economicsDigest: record.economicsDigest, status,
    transactionHash: record.transactionHash, operationIndex: record.operationIndex,
    ledger: record.ledger, sequence: record.sequence, nonce,
    network: record.network, evidenceDigest: record.evidenceDigest,
  }));
  if (amountRaw !== null && stroops === null)
    issues.push({ code: 'INVALID_AMOUNT', field: 'amount',
      detail: `amount ${JSON.stringify(String(amountRaw).slice(0, 40))} is not a positive Stellar amount (<=7 dp)` });
  if (txHashRaw !== null && !/^[0-9a-f]{64}$/.test(record.transactionHash || ''))
    issues.push({ code: 'INVALID_TX_HASH', field: 'transactionHash',
      detail: 'transaction hash must be 64 hex characters' });
  if (operationIndex !== null && (!Number.isInteger(operationIndex)
      || operationIndex < 0 || operationIndex >= 100))
    issues.push({ code: 'INVALID_LEDGER_REF', field: 'operationIndex',
      detail: `operationIndex ${JSON.stringify(operationIndex)} out of range 0..99` });
  if (ledger !== null && (!Number.isInteger(ledger) || ledger <= 0))
    issues.push({ code: 'INVALID_LEDGER_REF', field: 'ledger',
      detail: `ledger ${JSON.stringify(ledger)} must be a positive integer` });
  if (statusRaw !== null && !STATUSES.includes(status))
    issues.push({ code: 'UNKNOWN_STATUS', field: 'status',
      detail: `status ${JSON.stringify(String(statusRaw).slice(0, 40))} is not a known status` });
  if (record.atMsInvalid)
    issues.push({ code: 'MISSING_FIELD', field: 'atMs', detail: 'timestamp is present but unparseable' });
  return { index, valid: true, issues, record };
}

// Redact anything secret-seed-shaped, checksum or not: a mistyped seed is
// still key material and must never land in evidence or logs.
const isSecretLike = a => typeof a === 'string'
  && (addressKind(a) === 'secret' || /^S[A-Z2-7]{55}$/.test(a));
const redactAddress = a => (isSecretLike(a) ? '[redacted secret seed]' : a);

/**
 * Evaluate a set of payment-like events.
 * @param {Array} events
 * @param {object} [options] policy overrides plus `nowMs` (reference time
 *   for stale/future checks; omit to skip time-vs-now checks — the verdict
 *   is then purely a function of the events and policy).
 * @returns {{decision, ok, findings, evidence, summary}}
 */
export function evaluateSentinel(events, options = {}) {
  const { nowMs = null, ...policyInput } = isObj(options) ? options : { __bad: true };
  const resolved = resolvePolicy(policyInput.__bad ? '__bad__' : policyInput);
  const findings = [];
  const add = (code, eventIndexes, message, evidence = {}) => {
    const rule = RULE.get(code);
    const idx = [...new Set(eventIndexes)].sort((a, b) => a - b);
    findings.push({
      code, category: rule.category, decision: rule.decision, severity: rule.severity,
      eventIndexes: idx.slice(0, MAX_INDEXES_PER_FINDING),
      eventIndexCount: idx.length,
      message, evidence,
    });
  };
  const finish = (records, extra = {}) => {
    findings.sort((a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
      || a.code.localeCompare(b.code)
      || (a.eventIndexes[0] ?? -1) - (b.eventIndexes[0] ?? -1)
      || a.message.localeCompare(b.message));
    let reported = findings;
    if (findings.length > MAX_FINDINGS) {
      reported = findings.slice(0, MAX_FINDINGS);
      const rule = RULE.get('FINDINGS_TRUNCATED');
      reported.push({ code: rule.code, category: rule.category, decision: rule.decision,
        severity: rule.severity, eventIndexes: [], eventIndexCount: 0,
        message: `${findings.length - MAX_FINDINGS} further findings omitted from the report; counts below are complete.`,
        evidence: { totalFindings: findings.length, reportedFindings: MAX_FINDINGS } });
    }
    const countsByCode = {}, countsBySeverity = {}, countsByDecision = {};
    for (const f of findings) {
      countsByCode[f.code] = (countsByCode[f.code] || 0) + 1;
      countsBySeverity[f.severity] = (countsBySeverity[f.severity] || 0) + 1;
      countsByDecision[f.decision] = (countsByDecision[f.decision] || 0) + 1;
    }
    const decision = countsByDecision.HOLD ? 'HOLD'
      : countsByDecision.UNKNOWN ? 'UNKNOWN' : 'ALLOW';
    const view = resolved.policy ? policyView(resolved.policy) : null;
    const evidence = {
      format: SENTINEL_FORMAT,
      inputDigest: sha256Hex('stellar-aegis/sentinel/input/v1\n' + canonicalJson(
        records.map(r => ({ fingerprint: r.fingerprint, atMs: r.atMs })))),
      policyDigest: view
        ? sha256Hex('stellar-aegis/sentinel/policy/v1\n' + canonicalJson(view)) : null,
      policy: view,
      referenceTimeMs: nowMs,
      eventCount: extra.eventCount ?? records.length,
      evaluatedCount: records.length,
      truncated: Boolean(extra.truncated),
      fingerprints: records.map(r => r.fingerprint),
      countsByCode, countsBySeverity, countsByDecision,
      totalFindings: findings.length,
    };
    evidence.verdictDigest = sha256Hex('stellar-aegis/sentinel/verdict/v1\n' + canonicalJson({
      decision, inputDigest: evidence.inputDigest, policyDigest: evidence.policyDigest,
      referenceTimeMs: nowMs, countsByCode,
      findings: findings.map(f => ({ code: f.code, eventIndexes: f.eventIndexes,
        eventIndexCount: f.eventIndexCount })),
    }));
    return {
      decision, ok: decision === 'ALLOW', findings: reported, evidence,
      summary: {
        decision, eventCount: evidence.eventCount,
        evaluatedCount: evidence.evaluatedCount,
        findingCount: findings.length, countsByCode,
        verdictDigest: evidence.verdictDigest,
      },
    };
  };

  if (resolved.errors) {
    add('INVALID_POLICY', [], `Refusing to assess: ${resolved.errors.join('; ')}`,
      { errors: resolved.errors });
    return finish([], { eventCount: Array.isArray(events) ? events.length : 0 });
  }
  const p = resolved.policy;
  if (nowMs !== null && (!Number.isSafeInteger(nowMs) || nowMs < 0)) {
    add('INVALID_POLICY', [], 'Refusing to assess: nowMs must be a non-negative integer or omitted',
      { nowMs: String(nowMs) });
    return finish([], { eventCount: Array.isArray(events) ? events.length : 0 });
  }
  if (!Array.isArray(events)) {
    add('INVALID_INPUT', [], 'Events must be an array; nothing was assessed.', {});
    return finish([], { eventCount: 0 });
  }
  if (events.length === 0) {
    add('EMPTY_INPUT', [], 'No events supplied; an empty set is never ALLOW.', {});
    return finish([], { eventCount: 0 });
  }
  const truncated = events.length > p.maxEvents;
  if (truncated)
    add('INPUT_TOO_LARGE', [], `${events.length} events exceed policy.maxEvents=${p.maxEvents}; only the first ${p.maxEvents} were assessed, so the batch cannot be allowed.`,
      { eventCount: events.length, maxEvents: p.maxEvents });

  const normalized = events.slice(0, p.maxEvents).map((e, i) => normalizeSentinelEvent(e, i));
  const records = normalized.filter(n => n.record).map(n => n.record);
  for (const n of normalized) {
    if (!n.record) add('INVALID_INPUT', [n.index], `Event ${n.index} is not an object.`, {});
    for (const issue of n.issues)
      add(issue.code, [n.index], `Event ${n.index}: ${issue.detail}`,
        { field: issue.field, eventId: n.record?.id ?? null });
  }

  // ---- per-event evidence checks (grouped where the fix is the same) ----
  const missing = new Map(); // field -> indexes
  const miss = (field, r) => {
    if (!missing.has(field)) missing.set(field, []);
    missing.get(field).push(r.index);
  };
  const blocked = new Set(p.blockedDestinations);
  const allowed = p.allowedDestinations ? new Set(p.allowedDestinations) : null;
  const wantNetwork = expectedNetworkName(p.expectedNetwork);
  for (const r of records) {
    if (!r.id) miss('id', r);
    if (!r.sender) miss('sender', r);
    if (!r.destination) miss('destination', r);
    if (!r.asset) miss('asset', r);
    if (r.amountStroops === null && !normalized[r.index].issues.some(i => i.code === 'INVALID_AMOUNT'))
      miss('amount', r);
    if (p.requireTimestamp && r.atMs === null && !r.atMsInvalid) miss('atMs', r);
    if (p.requireIdempotencyKey && !r.idempotencyKey) miss('idempotencyKey', r);
    if (wantNetwork && !r.network) miss('network', r);

    if (p.validateAddresses) {
      for (const [field, addr] of [['sender', r.sender], ['destination', r.destination]]) {
        if (!addr) continue;
        const kind = addressKind(addr);
        if (isSecretLike(addr))
          add('INVALID_ADDRESS', [r.index],
            `Event ${r.index}: ${field} is a secret seed (S...); keys never enter Aegis. Rotate it if it was shared.`,
            { field, address: '[redacted secret seed]', eventId: r.id });
        else if (!kind || kind === 'contract')
          add('INVALID_ADDRESS', [r.index],
            `Event ${r.index}: ${field} ${JSON.stringify(addr.slice(0, 16))}… is not a valid Stellar account/muxed address.`,
            { field, address: addr, eventId: r.id });
      }
    }
    if (r.asset) {
      const v = validateAssetLabel(r.asset);
      if (!v.ok)
        add('INVALID_ASSET', [r.index], `Event ${r.index}: ${v.errors[0]}`,
          { asset: r.asset, eventId: r.id });
      else if (p.knownIssuers[v.code] && v.issuer !== p.knownIssuers[v.code])
        add('ASSET_ISSUER_MISMATCH', [r.index],
          `Event ${r.index}: asset ${v.code} is issued by ${v.issuer ?? '(native)'}, not the known issuer ${p.knownIssuers[v.code]} — a look-alike asset.`,
          { asset: r.asset, knownIssuer: p.knownIssuers[v.code], eventId: r.id });
    }
    if (r.sender && r.destination && r.sender === r.destination)
      add('SELF_PAYMENT', [r.index], `Event ${r.index}: sender pays itself (${r.sender}).`,
        { address: r.sender, eventId: r.id });
    if (r.destination && blocked.has(r.destination))
      add('BLOCKED_DESTINATION', [r.index],
        `Event ${r.index}: destination ${r.destination} is blocklisted by policy.`,
        { destination: r.destination, eventId: r.id });
    if (r.destination && allowed && !allowed.has(r.destination))
      add('DESTINATION_NOT_ALLOWED', [r.index],
        `Event ${r.index}: destination ${r.destination} is not on the policy allowlist.`,
        { destination: r.destination, eventId: r.id });
    if (wantNetwork && r.network && r.network !== wantNetwork)
      add('CONFLICT_NETWORK', [r.index],
        `Event ${r.index}: network ${JSON.stringify(r.network)} != expected ${JSON.stringify(wantNetwork)}.`,
        { network: r.network, expectedNetwork: wantNetwork, eventId: r.id });
    if (r.status === 'VERIFIED' && (!r.transactionHash || r.ledger === null))
      add('INCOMPLETE_SETTLEMENT_EVIDENCE', [r.index],
        `Event ${r.index}: VERIFIED without ${!r.transactionHash ? 'a transaction hash' : 'a ledger'}; settlement cannot be checked.`,
        { status: r.status, hasTransactionHash: Boolean(r.transactionHash),
          ledger: r.ledger, eventId: r.id });
    if (r.status === 'PROPOSED' && (r.transactionHash || r.ledger !== null))
      add('STATUS_EVIDENCE_CONFLICT', [r.index],
        `Event ${r.index}: PROPOSED already claims a transaction/ledger; a proposal must not claim settlement.`,
        { status: r.status, transactionHash: r.transactionHash, ledger: r.ledger, eventId: r.id });
    if ((r.status === 'FAILED' || r.status === 'UNKNOWN') && r.ledger !== null
        && r.transactionHash && r.operationIndex !== null && r.status === 'UNKNOWN')
      add('STATUS_EVIDENCE_CONFLICT', [r.index],
        `Event ${r.index}: UNKNOWN status carries a fully bound ledger operation; reconcile it instead of guessing.`,
        { status: r.status, transactionHash: r.transactionHash,
          operationIndex: r.operationIndex, ledger: r.ledger, eventId: r.id });
    if (nowMs !== null && r.atMs !== null) {
      if (r.atMs > nowMs + p.futureSkewMs)
        add('FUTURE_TIMESTAMP', [r.index],
          `Event ${r.index}: timestamp is ${r.atMs - nowMs}ms ahead of nowMs (allowed skew ${p.futureSkewMs}ms).`,
          { atMs: r.atMs, nowMs, futureSkewMs: p.futureSkewMs, eventId: r.id });
      else if (p.maxEvidenceAgeMs !== null && nowMs - r.atMs > p.maxEvidenceAgeMs)
        add('STALE_EVIDENCE', [r.index],
          `Event ${r.index}: evidence is ${nowMs - r.atMs}ms old, beyond policy.maxEvidenceAgeMs=${p.maxEvidenceAgeMs}.`,
          { atMs: r.atMs, nowMs, maxEvidenceAgeMs: p.maxEvidenceAgeMs, eventId: r.id });
    }
  }
  for (const [field, indexes] of [...missing.entries()].sort((a, b) => a[0].localeCompare(b[0])))
    add('MISSING_FIELD', indexes,
      `${indexes.length} event(s) lack ${field}; checks depending on it cannot cover them.`,
      { field, eventIds: indexes.slice(0, MAX_INDEXES_PER_FINDING)
          .map(i => records.find(r => r.index === i)?.id ?? null) });

  // ---- relational checks: group by each identity an attacker can reuse --
  const groupBy = keyFn => {
    const groups = new Map();
    for (const r of records) {
      const key = keyFn(r);
      if (key === null) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    return [...groups.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  };
  const distinct = (rs, fn) => [...new Set(rs.map(fn))];

  // Exact replay: identical fingerprint presented again.
  for (const [fp, rs] of groupBy(r => r.fingerprint)) {
    if (rs.length < 2) continue;
    add('DUPLICATE_EXACT', rs.map(r => r.index),
      `Payment ${JSON.stringify(rs[0].id)} appears ${rs.length} times with identical economics and evidence (indexes ${rs.map(r => r.index).join(', ')}): a replay, not a lifecycle update.`,
      { fingerprint: fp, eventId: rs[0].id, occurrences: rs.length });
  }
  // One payment id, changing economics or regressing status.
  for (const [id, rs] of groupBy(r => r.id)) {
    if (rs.length < 2) continue;
    const econ = distinct(rs, r => r.economicsDigest);
    if (econ.length > 1)
      add('CONFLICT_PAYMENT_ID', rs.map(r => r.index),
        `Payment id ${JSON.stringify(id)} is bound to ${econ.length} different sets of economic fields (sender/destination/asset/amount/memo/idempotency key).`,
        { eventId: id, economicsDigests: econ,
          amountsStroops: distinct(rs, r => r.amountStroops),
          destinations: distinct(rs, r => redactAddress(r.destination)) });
    const ranked = rs.filter(r => r.status in STATUS_RANK);
    for (let i = 1; i < ranked.length; i++) {
      if (STATUS_RANK[ranked[i].status] < STATUS_RANK[ranked[i - 1].status]) {
        add('CONFLICT_PAYMENT_ID', [ranked[i - 1].index, ranked[i].index],
          `Payment id ${JSON.stringify(id)} regresses ${ranked[i - 1].status} -> ${ranked[i].status}; settled evidence must not un-settle.`,
          { eventId: id, from: ranked[i - 1].status, to: ranked[i].status });
        break;
      }
    }
    const txs = distinct(rs.filter(r => r.transactionHash), r => r.transactionHash);
    if (txs.length > 1)
      add('CONFLICT_PAYMENT_ID', rs.map(r => r.index),
        `Payment id ${JSON.stringify(id)} claims ${txs.length} different transaction hashes.`,
        { eventId: id, transactionHashes: txs });
  }
  // Idempotency key reuse (per sender).
  for (const [, rs] of groupBy(r => (r.sender && r.idempotencyKey
      ? `${r.sender}\n${r.idempotencyKey}` : null))) {
    const ids = distinct(rs.filter(r => r.id), r => r.id);
    if (ids.length < 2) continue;
    const econ = distinct(rs, r => r.economicsDigest);
    const code = econ.length > 1 ? 'CONFLICT_IDEMPOTENCY' : 'DUPLICATE_IDEMPOTENCY';
    add(code, rs.map(r => r.index),
      `Sender ${rs[0].sender} reuses idempotency key ${JSON.stringify(rs[0].idempotencyKey)} for payment ids ${ids.map(i => JSON.stringify(i)).join(', ')}${econ.length > 1 ? ' with different economics' : ''}; a retry must reuse the payment id, not mint a second payment.`,
      { sender: rs[0].sender, idempotencyKey: rs[0].idempotencyKey, eventIds: ids });
  }
  // One ledger operation proving two payments; unbound shared hash.
  for (const [, rs] of groupBy(r => (r.transactionHash && Number.isInteger(r.operationIndex)
      ? `${r.transactionHash}:${r.operationIndex}` : null))) {
    const ids = distinct(rs.filter(r => r.id), r => r.id);
    if (ids.length < 2) continue;
    add('DUPLICATE_SETTLEMENT', rs.map(r => r.index),
      `Ledger operation ${rs[0].transactionHash.slice(0, 12)}…#${rs[0].operationIndex} is claimed as proof for payments ${ids.map(i => JSON.stringify(i)).join(', ')}; one operation cannot settle two payments.`,
      { transactionHash: rs[0].transactionHash, operationIndex: rs[0].operationIndex,
        eventIds: ids });
  }
  for (const [, rs] of groupBy(r => r.transactionHash)) {
    const ids = distinct(rs.filter(r => r.id), r => r.id);
    if (ids.length < 2 || rs.every(r => Number.isInteger(r.operationIndex))) continue;
    add('UNBOUND_TRANSACTION_HASH', rs.map(r => r.index),
      `Transaction ${rs[0].transactionHash.slice(0, 12)}… is claimed by payments ${ids.map(i => JSON.stringify(i)).join(', ')} without operation indexes to distinguish them.`,
      { transactionHash: rs[0].transactionHash, eventIds: ids });
  }
  // Evidence digest / sequence / nonce replay across different payments.
  const replayCheck = (code, keyFn, label, evidenceFn) => {
    for (const [, rs] of groupBy(keyFn)) {
      const ids = distinct(rs.filter(r => r.id), r => r.id);
      const fps = distinct(rs, r => r.fingerprint);
      if (ids.length < 2 && fps.length < 2) continue;
      if (ids.length < 2) continue; // same payment progressing is not replay
      add(code, rs.map(r => r.index),
        `${label} is presented for different payments ${ids.map(i => JSON.stringify(i)).join(', ')}.`,
        { ...evidenceFn(rs[0]), eventIds: ids });
    }
  };
  replayCheck('REPLAY_EVIDENCE_DIGEST', r => r.evidenceDigest,
    'One evidence digest', r => ({ evidenceDigest: r.evidenceDigest }));
  replayCheck('REPLAY_SEQUENCE',
    r => (r.sender && r.sequence !== null ? `${r.sender}\n${r.sequence}` : null),
    'One sender sequence number', r => ({ sender: r.sender, sequence: r.sequence }));
  replayCheck('REPLAY_NONCE',
    r => (r.sender && r.nonce ? `${r.sender}\n${r.nonce}` : null),
    'One sender nonce', r => ({ sender: r.sender, nonce: r.nonce }));

  // Mixed networks inside one set (expected-network mismatch handled above).
  const networks = distinct(records.filter(r => r.network), r => r.network);
  if (networks.length > 1)
    add('CONFLICT_NETWORK', records.filter(r => r.network).map(r => r.index),
      `Events span ${networks.length} networks (${networks.join(', ')}); evidence from one network proves nothing on another.`,
      { networks });

  // Near duplicates: same economics, different ids, close in time.
  if (p.duplicateWindowMs) {
    for (const [, rs] of groupBy(r => (r.sender && r.destination && r.asset
        && r.amountStroops ? canonicalJson({
          sender: r.sender, destination: r.destination, asset: r.asset,
          amountStroops: r.amountStroops, memoHash: r.memoHash }) : null))) {
      const timed = rs.filter(r => r.atMs !== null)
        .sort((a, b) => a.atMs - b.atMs || a.index - b.index);
      for (let i = 1; i < timed.length; i++) {
        const prev = timed[i - 1], cur = timed[i];
        if (prev.id && prev.id === cur.id) continue;          // lifecycle
        if (prev.idempotencyKey && prev.idempotencyKey === cur.idempotencyKey
            && prev.sender === cur.sender) continue;          // already reported
        if (cur.atMs - prev.atMs <= p.duplicateWindowMs)
          add('DUPLICATE_NEAR', [prev.index, cur.index],
            `Payments ${JSON.stringify(prev.id)} and ${JSON.stringify(cur.id)} pay the same amount (${cur.amountStroops} stroops of ${cur.asset}) from ${cur.sender} to ${cur.destination} with the same memo, ${cur.atMs - prev.atMs}ms apart (window ${p.duplicateWindowMs}ms).`,
            { sender: cur.sender, destination: cur.destination, asset: cur.asset,
              amountStroops: cur.amountStroops, deltaMs: cur.atMs - prev.atMs,
              duplicateWindowMs: p.duplicateWindowMs, eventIds: [prev.id, cur.id] });
      }
    }
  }

  // Amount outliers per asset (robust median; deterministic lower median).
  for (const [asset, rs] of groupBy(r => (r.asset && r.amountStroops ? r.asset : null))) {
    if (rs.length < p.amountOutlierMinSample) continue;
    const amounts = rs.map(r => BigInt(r.amountStroops)).sort((a, b) => (a < b ? -1 : 1));
    const median = amounts[(amounts.length - 1) >> 1];
    if (median <= 0n) continue;
    // factor may be fractional: compare amount * 1000 >= median * factor*1000
    const factorMilli = BigInt(Math.round(p.amountOutlierFactor * 1000));
    for (const r of rs) {
      const amount = BigInt(r.amountStroops);
      if (amount * 1000n >= median * factorMilli && amount > median)
        add('AMOUNT_OUTLIER', [r.index],
          `Event ${r.index}: amount ${amount} stroops of ${asset} is >= ${p.amountOutlierFactor}x the median ${median} stroops across ${rs.length} ${asset} events.`,
          { asset, amountStroops: amount.toString(), medianStroops: median.toString(),
            factor: p.amountOutlierFactor, sampleSize: rs.length, eventId: r.id });
    }
  }

  // Sliding-window velocity / churn / structuring, per sender.
  const bySender = groupBy(r => (r.sender && r.atMs !== null ? r.sender : null));
  for (const [sender, rs] of bySender) {
    const timed = [...rs].sort((a, b) => a.atMs - b.atMs || a.index - b.index);
    let left = 0, windowAmount = 0n;
    const destCounts = new Map();
    let structuringInWindow = 0;
    const threshold = p.structuringThresholdStroops;
    const bandLow = threshold ? (threshold * BigInt(p.structuringBandBps)) / 10000n : null;
    const isStructuring = r => threshold && r.amountStroops
      && BigInt(r.amountStroops) >= bandLow && BigInt(r.amountStroops) < threshold;
    let reported = { count: false, amount: false, churn: false, structuring: false };
    for (let right = 0; right < timed.length; right++) {
      const cur = timed[right];
      if (cur.amountStroops) windowAmount += BigInt(cur.amountStroops);
      if (cur.destination) destCounts.set(cur.destination,
        (destCounts.get(cur.destination) || 0) + 1);
      if (isStructuring(cur)) structuringInWindow++;
      while (cur.atMs - timed[left].atMs > p.velocityWindowMs) {
        const out = timed[left++];
        if (out.amountStroops) windowAmount -= BigInt(out.amountStroops);
        if (out.destination) {
          const n = destCounts.get(out.destination) - 1;
          if (n <= 0) destCounts.delete(out.destination); else destCounts.set(out.destination, n);
        }
        if (isStructuring(out)) structuringInWindow--;
      }
      const window = timed.slice(left, right + 1);
      const windowEvidence = {
        sender, windowStartMs: timed[left].atMs, windowEndMs: cur.atMs,
        velocityWindowMs: p.velocityWindowMs,
      };
      if (!reported.count && p.maxEventsPerSenderInWindow !== null
          && window.length > p.maxEventsPerSenderInWindow) {
        reported.count = true;
        add('VELOCITY_COUNT', window.map(r => r.index),
          `Sender ${sender} has ${window.length} events inside ${p.velocityWindowMs}ms (limit ${p.maxEventsPerSenderInWindow}).`,
          { ...windowEvidence, observedCount: window.length,
            limit: p.maxEventsPerSenderInWindow });
      }
      if (!reported.amount && p.maxAmountStroopsPerSenderInWindow !== null
          && windowAmount > p.maxAmountStroopsPerSenderInWindow) {
        reported.amount = true;
        add('VELOCITY_AMOUNT', window.map(r => r.index),
          `Sender ${sender} moves ${windowAmount} stroops inside ${p.velocityWindowMs}ms (limit ${p.maxAmountStroopsPerSenderInWindow}).`,
          { ...windowEvidence, observedStroops: windowAmount.toString(),
            limitStroops: p.maxAmountStroopsPerSenderInWindow.toString() });
      }
      if (!reported.churn && p.maxDistinctDestinationsPerSenderInWindow !== null
          && destCounts.size > p.maxDistinctDestinationsPerSenderInWindow) {
        reported.churn = true;
        add('DESTINATION_CHURN', window.map(r => r.index),
          `Sender ${sender} pays ${destCounts.size} distinct destinations inside ${p.velocityWindowMs}ms (limit ${p.maxDistinctDestinationsPerSenderInWindow}).`,
          { ...windowEvidence, observedDistinctDestinations: destCounts.size,
            limit: p.maxDistinctDestinationsPerSenderInWindow });
      }
      if (!reported.structuring && threshold
          && structuringInWindow >= p.structuringMinCount) {
        reported.structuring = true;
        const hits = window.filter(isStructuring);
        add('STRUCTURING', hits.map(r => r.index),
          `Sender ${sender} makes ${structuringInWindow} payments in [${bandLow}, ${threshold}) stroops inside ${p.velocityWindowMs}ms — just below the ${threshold}-stroop threshold.`,
          { ...windowEvidence, thresholdStroops: threshold.toString(),
            bandLowStroops: bandLow.toString(), observedCount: structuringInWindow,
            amountsStroops: hits.map(r => r.amountStroops) });
      }
    }
    // Sequence/time inversion for this sender.
    const sequenced = rs.filter(r => r.sequence !== null && /^\d+$/.test(r.sequence))
      .sort((a, b) => (BigInt(a.sequence) < BigInt(b.sequence) ? -1
        : BigInt(a.sequence) > BigInt(b.sequence) ? 1 : a.index - b.index));
    for (let i = 1; i < sequenced.length; i++) {
      if (sequenced[i].atMs < sequenced[i - 1].atMs - p.futureSkewMs) {
        add('CONFLICT_SEQUENCE_TIME', [sequenced[i - 1].index, sequenced[i].index],
          `Sender ${sender}: sequence ${sequenced[i].sequence} is timestamped ${sequenced[i - 1].atMs - sequenced[i].atMs}ms before sequence ${sequenced[i - 1].sequence}.`,
          { sender, sequences: [sequenced[i - 1].sequence, sequenced[i].sequence],
            atMs: [sequenced[i - 1].atMs, sequenced[i].atMs], futureSkewMs: p.futureSkewMs });
        break;
      }
    }
  }

  return finish(records, { eventCount: events.length, truncated });
}

// Human-readable explanation: decision first, then one block per finding
// with the evidence values that fired it. Deterministic for a given result.
export function explainSentinel(result) {
  if (!isObj(result) || !SENTINEL_DECISIONS.includes(result.decision))
    return 'UNKNOWN — not a Sentinel result.';
  const lines = [
    `Sentinel decision: ${result.decision} `
    + `(${result.evidence?.evaluatedCount ?? '?'} events, `
    + `${result.evidence?.totalFindings ?? result.findings?.length ?? 0} findings, `
    + `verdict ${result.evidence?.verdictDigest ?? 'n/a'})`,
  ];
  if (result.decision === 'ALLOW')
    lines.push('No anomaly, duplicate, conflict, or replay pattern matched the policy.');
  for (const f of result.findings || []) {
    lines.push(`- [${f.severity}/${f.decision}] ${f.code} `
      + `(events ${f.eventIndexes.join(', ') || '—'}): ${f.message}`);
    lines.push(`  rule: ${RULE.get(f.code)?.description ?? ''}`);
    lines.push(`  evidence: ${canonicalJson(f.evidence)}`);
  }
  if (result.decision !== 'ALLOW')
    lines.push('Action: do not sign/pay on this evidence. HOLD = proven pattern to resolve; '
      + 'UNKNOWN = obtain complete, fresh evidence and re-evaluate.');
  return lines.join('\n');
}

// A compact, proof-network-ready record of a verdict (payload for
// buildProofBatch): binds decision + input/policy digests + finding codes.
export function sentinelEvidenceRecord(result, { subjectId = null } = {}) {
  if (!isObj(result) || !result.evidence) return null;
  return {
    format: SENTINEL_FORMAT,
    subjectId,
    decision: result.decision,
    verdictDigest: result.evidence.verdictDigest,
    inputDigest: result.evidence.inputDigest,
    policyDigest: result.evidence.policyDigest,
    referenceTimeMs: result.evidence.referenceTimeMs,
    eventCount: result.evidence.eventCount,
    evaluatedCount: result.evidence.evaluatedCount,
    countsByCode: result.evidence.countsByCode,
    findingCodes: (result.findings || []).map(f => f.code),
  };
}

/**
 * Stateful Sentinel: observe events one at a time against everything seen
 * before (replay/duplicate/conflict across time, not just inside a batch).
 * The verdict returned is for the newly observed event; history is always
 * appended (a held event still counts as seen) unless the history cap is
 * reached, which fails closed with UNKNOWN/HISTORY_FULL.
 */
export class Sentinel {
  constructor(policy = {}) {
    const resolved = resolvePolicy(policy);
    this.policy = resolved.policy || null;
    this.policyErrors = resolved.errors || null;
    this.history = [];
  }
  get size() { return this.history.length; }
  observe(event, { nowMs = null } = {}) {
    if (!this.policy) {
      const rule = RULE.get('INVALID_POLICY');
      return { decision: 'UNKNOWN', ok: false,
        findings: [{ code: rule.code, category: rule.category, decision: rule.decision,
          severity: rule.severity, eventIndexes: [this.history.length], eventIndexCount: 1,
          message: `Refusing to assess: ${this.policyErrors.join('; ')}`,
          evidence: { errors: this.policyErrors } }],
        evidence: null, summary: { decision: 'UNKNOWN', findingCount: 1 },
        eventIndex: this.history.length, recorded: false };
    }
    if (this.history.length >= this.policy.maxEvents) {
      const r = evaluateSentinel(this.history.slice(-1), { ...policyView(this.policy), nowMs });
      const rule = RULE.get('HISTORY_FULL');
      const finding = { code: rule.code, category: rule.category, decision: rule.decision,
        severity: rule.severity, eventIndexes: [this.history.length], eventIndexCount: 1,
        message: `Sentinel history is full (${this.history.length}/${this.policy.maxEvents}); export/rotate before observing more. The event was not recorded.`,
        evidence: { historySize: this.history.length, maxEvents: this.policy.maxEvents } };
      return { decision: 'UNKNOWN', ok: false, findings: [finding],
        evidence: r.evidence, summary: { ...r.summary, decision: 'UNKNOWN' },
        eventIndex: this.history.length, recorded: false };
    }
    const eventIndex = this.history.length;
    const result = evaluateSentinel([...this.history, event],
      { ...policyView(this.policy), nowMs });
    this.history.push(event);
    // Verdict for the new event: findings that involve it. (Batch-level
    // findings about older events were reported when those were observed.)
    const mine = result.findings.filter(f => f.eventIndexes.includes(eventIndex)
      || f.code === 'INPUT_TOO_LARGE' || f.code === 'INVALID_POLICY');
    const decision = mine.some(f => f.decision === 'HOLD') ? 'HOLD'
      : mine.some(f => f.decision === 'UNKNOWN') ? 'UNKNOWN' : 'ALLOW';
    return { ...result, decision, ok: decision === 'ALLOW', findings: mine,
      batchDecision: result.decision, eventIndex, recorded: true };
  }
  // Export history + policy with an integrity digest (tamper-evident, not
  // authenticated: anchor the digest externally if it must be trusted).
  snapshot() {
    const body = { format: 'stellar-aegis/sentinel-snapshot/v1',
      policy: this.policy ? policyView(this.policy) : null, history: this.history };
    try {
      // History must be JSON values (amounts as strings); BigInt/function/
      // circular events fail closed here instead of crashing the caller.
      JSON.stringify(body, (k, v) => {
        if (typeof v === 'bigint' || typeof v === 'function' || typeof v === 'symbol')
          throw new TypeError(`history contains a non-JSON ${typeof v} at key ${JSON.stringify(k)}`);
        return v;
      });
      return JSON.stringify({ ...body,
        digest: sha256Hex('stellar-aegis/sentinel/snapshot/v1\n' + canonicalJson(body)) }, null, 2);
    } catch (err) {
      return JSON.stringify({ format: 'stellar-aegis/sentinel-snapshot/v1',
        ok: false, errors: [`snapshot failed: ${err.message}`] }, null, 2);
    }
  }
  static restore(json) {
    let doc; try { doc = typeof json === 'string' ? JSON.parse(json) : json; }
    catch { return { ok: false, errors: ['snapshot is not valid JSON'] }; }
    if (!isObj(doc) || doc.format !== 'stellar-aegis/sentinel-snapshot/v1'
        || !Array.isArray(doc.history))
      return { ok: false, errors: Array.isArray(doc?.errors) && doc.errors.length
        ? doc.errors : ['snapshot format not recognized'] };
    const { digest, ...body } = doc;
    const want = sha256Hex('stellar-aegis/sentinel/snapshot/v1\n' + canonicalJson(body));
    if (digest !== want)
      return { ok: false, errors: ['snapshot digest mismatch (tampered or truncated)'] };
    const sentinel = new Sentinel(doc.policy || {});
    if (!sentinel.policy) return { ok: false, errors: sentinel.policyErrors };
    if (doc.history.length > sentinel.policy.maxEvents)
      return { ok: false, errors: ['snapshot history exceeds policy.maxEvents'] };
    sentinel.history = [...doc.history];
    return { ok: true, sentinel };
  }
}

// =====================================================================
// Sentinel 2.0 (additive; the v1 API above is unchanged).
//
// evaluateSentinel2 runs the full v1 evaluation first, then layers five
// explainable risk-signal families on top:
//   1. velocity anomaly window  — short-window rate vs. the sender's own
//      preceding baseline rate (not just an absolute cap);
//   2. unusual settlement pattern — bot-like regular-interval identical
//      settlements, fan-in bursts, settlement before proposal;
//   3. suspicious authorization — expired / not-yet-valid / reused /
//      mis-bound (signer, destination, amount, asset) authorizations,
//      wildcard scope, authorization issued after settlement;
//   4. receipt tampering signal — a presented receipt whose digest does
//      not recompute, or whose economics/status contradict the event;
//   5. unusual recovery behavior — reissue after settlement, blind
//      reissue of an UNKNOWN outcome, recovery storms, recovery with no
//      ledger check.
// Every signal is explainable: observed values vs. the threshold that
// fired, the event indexes/ids involved, and a plain-language reason.
// Decision stays three-valued and fail-closed: HOLD (proven pattern)
// outranks UNKNOWN (unassessable), and neither is ever ALLOW. A risk
// score (0..100) aggregates severity for triage; it never upgrades a
// decision. Detection history is an append-only, digest-chained log so
// past verdicts cannot be silently rewritten or dropped (truncation is
// only detectable against an externally kept head/count — stated, not
// hidden). Pure and deterministic: no network, no Date.now().
//
// Extra event fields read by 2.0 (all optional unless policy requires):
//   authorization: { id, signer, destination, amount, asset, scope,
//                    issuedAtMs, expiresAtMs, nonce }
//     (flat aliases: authorizationId, authorizedBy, authorizationExpiresAtMs)
//   receipt: a sealed evidence-receipt object, or a partial
//     { paymentId, destination, amount, asset, status, integrityDigest }
//   settledAtMs: when settlement was observed (latency/pattern checks)
//   recovery: { attempts: [{ atMs, action, ledgerCheckedAtMs, outcome }] }
//     (flat aliases: recoveryAttempts, recoveryAttemptCount, reissueCount,
//      lastRecoveryAtMs, recoveryLedgerCheckedAtMs)
// =====================================================================

export const SENTINEL2_FORMAT = 'stellar-aegis/sentinel-evidence/v2';
export const SENTINEL2_HISTORY_FORMAT = 'stellar-aegis/sentinel-detection-history/v2';

export const SENTINEL2_RULES = Object.freeze([
  ['VELOCITY_ANOMALY', 'velocity', 'HOLD', 'high', 'Short-window event rate is far above the sender\'s own preceding baseline rate.'],
  ['VELOCITY_AMOUNT_ANOMALY', 'velocity', 'HOLD', 'high', 'Short-window amount rate is far above the sender\'s own preceding baseline amount rate.'],
  ['SETTLEMENT_PATTERN_REGULAR', 'settlement', 'HOLD', 'medium', 'Settlements arrive at near-identical intervals with identical amounts (automation/bot-like pattern).'],
  ['SETTLEMENT_FAN_IN_BURST', 'settlement', 'HOLD', 'high', 'Many distinct senders settle the identical amount to one destination inside a short window.'],
  ['SETTLEMENT_BEFORE_PROPOSAL', 'settlement', 'HOLD', 'high', 'Settlement timestamp precedes the proposal timestamp beyond clock skew.'],
  ['AUTHORIZATION_EXPIRED', 'authorization', 'HOLD', 'high', 'Authorization expired before the event it supposedly covers.'],
  ['AUTHORIZATION_NOT_YET_VALID', 'authorization', 'HOLD', 'high', 'Authorization was issued after the event it supposedly covers.'],
  ['AUTHORIZATION_REUSED', 'authorization', 'HOLD', 'critical', 'One authorization id/nonce is presented for different payments.'],
  ['AUTHORIZATION_MISMATCH', 'authorization', 'HOLD', 'critical', 'Authorization is bound to a different signer/destination/amount/asset than the payment.'],
  ['AUTHORIZATION_WILDCARD_SCOPE', 'authorization', 'HOLD', 'high', 'Authorization scope is wildcard/unbounded instead of one payment.'],
  ['AUTHORIZATION_AFTER_SETTLEMENT', 'authorization', 'HOLD', 'high', 'Authorization was issued after settlement was already observed.'],
  ['AUTHORIZATION_MISSING', 'authorization', 'UNKNOWN', 'high', 'Policy requires an authorization and none was presented; authorization cannot be assessed.'],
  ['AUTHORIZATION_MALFORMED', 'authorization', 'UNKNOWN', 'medium', 'Authorization is present but malformed, so it cannot be assessed.'],
  ['RECEIPT_TAMPERING_SIGNAL', 'receipt', 'HOLD', 'critical', 'Presented receipt digest does not recompute, or receipt economics/status contradict the event.'],
  ['RECEIPT_MISSING', 'receipt', 'UNKNOWN', 'medium', 'Policy requires a receipt for settled events and none was presented.'],
  ['RECEIPT_MALFORMED', 'receipt', 'UNKNOWN', 'medium', 'Receipt is present but malformed, so it cannot be assessed.'],
  ['RECOVERY_REISSUE_AFTER_SETTLEMENT', 'recovery', 'HOLD', 'critical', 'A reissue/recovery attempt targets a payment already settled/VERIFIED: double-pay shape.'],
  ['RECOVERY_BLIND_REISSUE', 'recovery', 'HOLD', 'critical', 'Reissue attempted while outcome is UNKNOWN with no fresh ledger check: blind reissue.'],
  ['RECOVERY_STORM', 'recovery', 'HOLD', 'high', 'Recovery attempts for one payment exceed the policy count inside the recovery window.'],
  ['RECOVERY_WITHOUT_LEDGER_CHECK', 'recovery', 'UNKNOWN', 'high', 'Recovery attempted with no ledger-evidence check recorded; safety cannot be assessed.'],
  ['RECOVERY_MALFORMED', 'recovery', 'UNKNOWN', 'medium', 'Recovery record is present but malformed, so it cannot be assessed.'],
  ['SENTINEL2_INVALID_POLICY', 'input', 'UNKNOWN', 'high', 'Sentinel 2.0 policy values are malformed; refusing to assess under an unknown policy.'],
].map(([code, category, decision, severity, description]) =>
  Object.freeze({ code, category, decision, severity, description })));
const RULE2 = new Map(SENTINEL2_RULES.map(r => [r.code, r]));
const SEVERITY_SCORE = { critical: 40, high: 25, medium: 10, low: 5 };

export const DEFAULT_SENTINEL2_POLICY = Object.freeze({
  // Velocity anomaly: observed in anomaly window vs baseline expectation.
  velocityAnomalyWindowMs: 60_000,
  velocityBaselineWindowMs: 3_600_000,
  velocityAnomalyFactor: 3,          // observed >= factor x expected
  velocityAnomalyMinCount: 5,        // ...and at least this many events
  velocityAnomalyMinBaselineCount: 3,// baseline must exist to call it anomaly
  // Dispersed-payroll shape exemption for the two velocity rules: a
  // burst that is spread over many recipients, mostly recipients the
  // baseline already paid, with no single payment or window total far
  // beyond baseline scale, is normal payroll after a quiet baseline,
  // not a drain. A concentrated burst, a large-amount burst, or a
  // fan-out to mostly new recipients never qualifies. Residual risk,
  // stated plainly: a compromised key mimicking this exact shape
  // inside these caps is not velocity-HELD; the caps bound what such
  // a window can move relative to baseline (per payment and total).
  // Set velocityPayrollExemption:false to hold every burst again.
  velocityPayrollExemption: true,
  velocityPayrollMinDistinctDestinations: 4,
  velocityPayrollMaxDestinationShareBps: 4000,   // no recipient > 40% of window
  velocityPayrollMinKnownDestinationShareBps: 5000, // >= 50% to baseline recipients
  velocityPayrollMaxPaymentFactor: 3,   // vs largest baseline single payment
  velocityPayrollMaxWindowTotalFactor: 6, // vs whole baseline-window total
  // Settlement pattern.
  settlementPatternMinCount: 4,
  settlementRegularityMaxCvBps: 500, // interval stddev/mean <= 5%
  fanInWindowMs: 60_000,
  fanInMinSenders: 4,
  // Authorization / receipt requirements (off by default: additive).
  requireAuthorization: false,
  requireReceiptForSettled: false,
  authorizationClockSkewMs: 60_000,
  // Recovery behavior.
  recoveryWindowMs: 600_000,
  maxRecoveryAttemptsInWindow: 3,
  maxLedgerCheckAgeMs: 300_000,      // ledger check freshness for reissue
});

function resolvePolicy2(input) {
  if (input === undefined || input === null) input = {};
  if (!isObj(input)) return { errors: ['sentinel2 policy must be an object'] };
  const p = { ...DEFAULT_SENTINEL2_POLICY, ...input };
  const errors = [];
  const intAtLeast = (name, min) => {
    if (!Number.isSafeInteger(p[name]) || p[name] < min)
      errors.push(`policy.${name} must be an integer >= ${min}`);
  };
  intAtLeast('velocityAnomalyWindowMs', 1);
  intAtLeast('velocityBaselineWindowMs', 1);
  intAtLeast('velocityAnomalyMinCount', 2);
  intAtLeast('velocityAnomalyMinBaselineCount', 1);
  intAtLeast('settlementPatternMinCount', 3);
  intAtLeast('fanInWindowMs', 1);
  intAtLeast('fanInMinSenders', 2);
  intAtLeast('authorizationClockSkewMs', 0);
  intAtLeast('recoveryWindowMs', 1);
  intAtLeast('maxRecoveryAttemptsInWindow', 1);
  intAtLeast('maxLedgerCheckAgeMs', 0);
  if (!(typeof p.velocityAnomalyFactor === 'number'
      && Number.isFinite(p.velocityAnomalyFactor) && p.velocityAnomalyFactor > 1))
    errors.push('policy.velocityAnomalyFactor must be a number > 1');
  intAtLeast('velocityPayrollMinDistinctDestinations', 2);
  for (const name of ['velocityPayrollMaxDestinationShareBps',
      'velocityPayrollMinKnownDestinationShareBps'])
    if (!Number.isSafeInteger(p[name]) || p[name] < 0 || p[name] > 10000)
      errors.push(`policy.${name} must be an integer in 0..10000`);
  for (const name of ['velocityPayrollMaxPaymentFactor',
      'velocityPayrollMaxWindowTotalFactor'])
    if (!(typeof p[name] === 'number' && Number.isFinite(p[name]) && p[name] > 0))
      errors.push(`policy.${name} must be a number > 0`);
  if (typeof p.velocityPayrollExemption !== 'boolean')
    errors.push('policy.velocityPayrollExemption must be a boolean');
  if (!Number.isSafeInteger(p.settlementRegularityMaxCvBps)
      || p.settlementRegularityMaxCvBps < 0 || p.settlementRegularityMaxCvBps > 10000)
    errors.push('policy.settlementRegularityMaxCvBps must be an integer in 0..10000');
  for (const name of ['requireAuthorization', 'requireReceiptForSettled'])
    if (typeof p[name] !== 'boolean') errors.push(`policy.${name} must be a boolean`);
  if (p.velocityBaselineWindowMs <= p.velocityAnomalyWindowMs)
    errors.push('policy.velocityBaselineWindowMs must exceed velocityAnomalyWindowMs (a baseline cannot be shorter than the window it judges)');
  return errors.length ? { errors } : { policy: p };
}

const numOrNull = v => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null);
const strOrNull = v => (typeof v === 'string' && v ? v : null);

// Extract the 2.0 view of one raw event. Never throws on hostile input;
// malformed sub-records are reported, not coerced.
function sentinel2View(event, index) {
  const view = { index, raw: isObj(event) ? event : {}, record: null,
    authorization: null, authorizationMalformed: null,
    receipt: null, receiptMalformed: null,
    recoveryAttempts: [], recoveryMalformed: null, settledAtMs: null };
  if (!isObj(event)) return view;
  view.record = normalizeSentinelEvent(event, index).record;
  view.settledAtMs = numOrNull(pick(event, ['settledAtMs', 'settlementAtMs', 'observedSettledAtMs']));

  const authRaw = event.authorization;
  if (authRaw !== undefined && authRaw !== null) {
    if (!isObj(authRaw)) view.authorizationMalformed = 'authorization is not an object';
    else view.authorization = {
      id: asId(pick(authRaw, ['id', 'authorizationId'])),
      signer: strOrNull(pick(authRaw, ['signer', 'authorizedBy', 'approver'])),
      destination: strOrNull(pick(authRaw, ['destination', 'to', 'recipient'])),
      asset: strOrNull(pick(authRaw, ['asset', 'assetLabel'])),
      amountStroops: authRaw.amount === undefined || authRaw.amount === null
        ? null : amountToStroops(authRaw.amount)?.toString() ?? '__invalid__',
      scope: strOrNull(pick(authRaw, ['scope'])),
      nonce: asId(pick(authRaw, ['nonce'])),
      issuedAtMs: numOrNull(pick(authRaw, ['issuedAtMs', 'authorizedAtMs', 'atMs'])),
      expiresAtMs: numOrNull(pick(authRaw, ['expiresAtMs', 'expiryMs', 'validUntilMs'])),
    };
  } else if (pick(event, ['authorizationId', 'authorizedBy', 'authorizationExpiresAtMs']) !== null) {
    view.authorization = {
      id: asId(pick(event, ['authorizationId'])),
      signer: strOrNull(pick(event, ['authorizedBy'])),
      destination: null, asset: null, amountStroops: null, scope: null, nonce: null,
      issuedAtMs: numOrNull(pick(event, ['authorizationIssuedAtMs'])),
      expiresAtMs: numOrNull(pick(event, ['authorizationExpiresAtMs'])),
    };
  }

  const receiptRaw = event.receipt;
  if (receiptRaw !== undefined && receiptRaw !== null) {
    if (!isObj(receiptRaw)) view.receiptMalformed = 'receipt is not an object';
    else view.receipt = receiptRaw;
  }

  const recRaw = isObj(event.recovery) ? event.recovery : null;
  const attemptsRaw = recRaw?.attempts ?? event.recoveryAttempts;
  if (attemptsRaw !== undefined && attemptsRaw !== null) {
    if (!Array.isArray(attemptsRaw)) view.recoveryMalformed = 'recovery attempts are not an array';
    else {
      for (const a of attemptsRaw) {
        if (!isObj(a)) { view.recoveryMalformed = 'a recovery attempt is not an object'; continue; }
        view.recoveryAttempts.push({
          atMs: numOrNull(pick(a, ['atMs', 'attemptedAtMs', 'timestampMs'])),
          action: strOrNull(pick(a, ['action', 'type']))?.toUpperCase() ?? null,
          ledgerCheckedAtMs: numOrNull(pick(a, ['ledgerCheckedAtMs', 'ledgerEvidenceAtMs'])),
          outcome: strOrNull(pick(a, ['outcome', 'result']))?.toUpperCase() ?? null,
        });
      }
    }
  }
  const flatCount = pick(event, ['recoveryAttemptCount', 'reissueCount']);
  if (flatCount !== null && view.recoveryAttempts.length === 0) {
    if (!Number.isSafeInteger(flatCount) || flatCount < 0)
      view.recoveryMalformed = 'recoveryAttemptCount/reissueCount must be a non-negative integer';
    else if (flatCount > 0) {
      // A bare count carries no timing/ledger evidence: synthesize that
      // many undated attempts so count-based rules still see them, and
      // the missing ledger check stays visible instead of assumed.
      const atMs = numOrNull(pick(event, ['lastRecoveryAtMs']));
      const ledgerCheckedAtMs = numOrNull(pick(event, ['recoveryLedgerCheckedAtMs']));
      for (let i = 0; i < flatCount; i++)
        view.recoveryAttempts.push({ atMs, action: 'REISSUE', ledgerCheckedAtMs, outcome: null });
    }
  }
  return view;
}

/**
 * Sentinel 2.0 evaluation: v1 verdict + explainable 2.0 risk signals.
 * @param {Array} events same event shape as evaluateSentinel, plus the
 *   optional authorization/receipt/recovery fields documented above.
 * @param {object} [options] { nowMs, basePolicy (v1 overrides),
 *   ...sentinel2PolicyOverrides }
 * @returns {{decision, ok, riskScore, riskLevel, findings, signals,
 *   base, evidence, summary}} `findings` = v1 findings + 2.0 signals,
 *   each signal carrying explanation + observed-vs-threshold evidence.
 */
export function evaluateSentinel2(events, options = {}) {
  const opts = isObj(options) ? options : {};
  const { nowMs = null, basePolicy = {}, ...policy2Input } = opts;
  const resolved2 = resolvePolicy2(policy2Input);
  const base = evaluateSentinel(events, { ...(isObj(basePolicy) ? basePolicy : {}), nowMs });
  const signals = [];
  const add = (code, views, explanation, evidence = {}) => {
    const rule = RULE2.get(code);
    const idx = [...new Set(views.map(v => v.index))].sort((a, b) => a - b);
    signals.push({
      code, category: rule.category, decision: rule.decision, severity: rule.severity,
      riskContribution: SEVERITY_SCORE[rule.severity],
      eventIndexes: idx.slice(0, MAX_INDEXES_PER_FINDING),
      eventIndexCount: idx.length,
      eventIds: idx.slice(0, MAX_INDEXES_PER_FINDING)
        .map(i => views.find(v => v.index === i)?.record?.id ?? null),
      message: explanation, explanation,
      rule: rule.description, evidence,
    });
  };

  const finish = () => {
    const findings = [...base.findings, ...signals].sort((a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
      || a.code.localeCompare(b.code)
      || (a.eventIndexes[0] ?? -1) - (b.eventIndexes[0] ?? -1)
      || a.message.localeCompare(b.message));
    const decision = findings.some(f => f.decision === 'HOLD') ? 'HOLD'
      : findings.some(f => f.decision === 'UNKNOWN') ? 'UNKNOWN' : 'ALLOW';
    const riskScore = Math.min(100, findings.reduce(
      (s, f) => s + (f.riskContribution ?? SEVERITY_SCORE[f.severity] ?? 0), 0));
    const riskLevel = riskScore >= 70 ? 'CRITICAL' : riskScore >= 40 ? 'HIGH'
      : riskScore >= 15 ? 'MEDIUM' : riskScore > 0 ? 'LOW' : 'NONE';
    const countsByCode = {};
    for (const f of findings) countsByCode[f.code] = (countsByCode[f.code] || 0) + 1;
    const policy2View = resolved2.policy ? { ...resolved2.policy } : null;
    const evidence = {
      format: SENTINEL2_FORMAT,
      baseVerdictDigest: base.evidence?.verdictDigest ?? null,
      baseDecision: base.decision,
      policy: policy2View,
      policyDigest: policy2View
        ? sha256Hex('stellar-aegis/sentinel2/policy/v1\n' + canonicalJson(policy2View)) : null,
      referenceTimeMs: nowMs,
      eventCount: Array.isArray(events) ? events.length : 0,
      signalCount: signals.length,
      countsByCode, riskScore, riskLevel,
    };
    evidence.verdictDigest = sha256Hex('stellar-aegis/sentinel2/verdict/v1\n'
      + canonicalJson({ decision, baseVerdictDigest: evidence.baseVerdictDigest,
        policyDigest: evidence.policyDigest, referenceTimeMs: nowMs,
        signals: signals.map(s => ({ code: s.code, eventIndexes: s.eventIndexes,
          eventIndexCount: s.eventIndexCount })) }));
    return {
      decision, ok: decision === 'ALLOW', riskScore, riskLevel,
      findings, signals, base, evidence,
      summary: { decision, riskScore, riskLevel,
        eventCount: evidence.eventCount, findingCount: findings.length,
        signalCount: signals.length, countsByCode,
        verdictDigest: evidence.verdictDigest },
    };
  };

  if (resolved2.errors) {
    // Fail closed: a malformed 2.0 policy means 2.0 signals were not
    // assessed, so the combined verdict can never be ALLOW.
    signals.push({ code: 'SENTINEL2_INVALID_POLICY', category: 'input',
      decision: 'UNKNOWN', severity: 'high', riskContribution: SEVERITY_SCORE.high,
      eventIndexes: [], eventIndexCount: 0, eventIds: [],
      message: `Refusing Sentinel 2.0 assessment: ${resolved2.errors.join('; ')}`,
      explanation: 'The 2.0 policy is malformed, so velocity/authorization/receipt/recovery signals were not assessed.',
      rule: RULE2.get('SENTINEL2_INVALID_POLICY').description,
      evidence: { errors: resolved2.errors } });
    return finish();
  }
  const p = resolved2.policy;
  if (!Array.isArray(events) || events.length === 0) return finish(); // base already UNKNOWN
  const views = events.map((e, i) => sentinel2View(e, i));
  const records = views.filter(v => v.record);
  const bySender = new Map();
  for (const v of records) {
    if (!v.record.sender || v.record.atMs === null) continue;
    if (!bySender.has(v.record.sender)) bySender.set(v.record.sender, []);
    bySender.get(v.record.sender).push(v);
  }
  for (const list of bySender.values())
    list.sort((a, b) => a.record.atMs - b.record.atMs || a.index - b.index);

  // ---- 1. Velocity anomaly window (rate vs own baseline) ----
  // Dispersed-payroll shape of one candidate window vs its baseline.
  // Timing/rate alone cannot tell payroll from a compromised-key
  // burst; recipient dispersion, known recipients, and amount scale
  // vs baseline can tell the corpus shapes apart. Every condition
  // must hold, on complete evidence (one asset, every destination
  // and amount present); anything missing or mixed fails closed and
  // the velocity rules fire as before. Stats are returned either way
  // so a HOLD explains why the window was not payroll-shaped.
  const payrollShape = (inWindow, baseline) => {
    const destCounts = new Map();
    let knownCount = 0, windowTotal = 0n, windowMaxPayment = 0n;
    let baselineTotal = 0n, baselineMaxPayment = 0n, complete = true;
    const baselineDestinations = new Set(
      baseline.map(v => v.record.destination).filter(Boolean));
    const assets = new Set();
    for (const v of baseline) {
      assets.add(v.record.asset);
      if (!v.record.amountStroops) { complete = false; continue; }
      const amount = BigInt(v.record.amountStroops);
      baselineTotal += amount;
      if (amount > baselineMaxPayment) baselineMaxPayment = amount;
    }
    for (const v of inWindow) {
      assets.add(v.record.asset);
      if (!v.record.destination || !v.record.amountStroops) {
        complete = false; continue;
      }
      destCounts.set(v.record.destination,
        (destCounts.get(v.record.destination) || 0) + 1);
      if (baselineDestinations.has(v.record.destination)) knownCount++;
      const amount = BigInt(v.record.amountStroops);
      windowTotal += amount;
      if (amount > windowMaxPayment) windowMaxPayment = amount;
    }
    const distinctDestinations = destCounts.size;
    const maxDestinationCount = distinctDestinations
      ? Math.max(...destCounts.values()) : 0;
    const shareBps = n => (inWindow.length
      ? Math.round((n * 10000) / inWindow.length) : 0);
    const stats = {
      distinctDestinations,
      maxDestinationShareBps: shareBps(maxDestinationCount),
      knownDestinationShareBps: shareBps(knownCount),
      windowMaxPaymentStroops: windowMaxPayment.toString(),
      baselineMaxPaymentStroops: baselineMaxPayment.toString(),
      windowTotalStroops: windowTotal.toString(),
      baselineTotalStroops: baselineTotal.toString(),
    };
    const factorOk = (value, factor, cap) =>
      value * 1000n <= BigInt(Math.round(factor * 1000)) * cap;
    const exempt = p.velocityPayrollExemption && complete
      && assets.size === 1 && !assets.has(null)
      && baselineTotal > 0n && baselineMaxPayment > 0n
      && distinctDestinations >= p.velocityPayrollMinDistinctDestinations
      && maxDestinationCount * 10000
        <= p.velocityPayrollMaxDestinationShareBps * inWindow.length
      && knownCount * 10000
        >= p.velocityPayrollMinKnownDestinationShareBps * inWindow.length
      && factorOk(windowMaxPayment, p.velocityPayrollMaxPaymentFactor,
        baselineMaxPayment)
      && factorOk(windowTotal, p.velocityPayrollMaxWindowTotalFactor,
        baselineTotal);
    return { exempt, stats };
  };
  for (const [sender, list] of [...bySender.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    let reportedCount = false, reportedAmount = false;
    for (let right = 0; right < list.length; right++) {
      const endMs = list[right].record.atMs;
      const windowStart = endMs - p.velocityAnomalyWindowMs;
      const baselineStart = windowStart - p.velocityBaselineWindowMs;
      const inWindow = list.filter(v => v.record.atMs > windowStart && v.record.atMs <= endMs);
      const baseline = list.filter(v => v.record.atMs > baselineStart && v.record.atMs <= windowStart);
      if (baseline.length < p.velocityAnomalyMinBaselineCount) continue;
      const scale = p.velocityAnomalyWindowMs / p.velocityBaselineWindowMs;
      const expectedCount = baseline.length * scale;
      // Payroll-shaped windows are exempt from both velocity rules;
      // scanning continues, so a later non-payroll window still HOLDs.
      const shape = payrollShape(inWindow, baseline);
      if (!shape.exempt && !reportedCount && inWindow.length >= p.velocityAnomalyMinCount
          && inWindow.length >= p.velocityAnomalyFactor * Math.max(expectedCount, 1)) {
        reportedCount = true;
        add('VELOCITY_ANOMALY', inWindow,
          `Sender ${sender} made ${inWindow.length} payments in ${p.velocityAnomalyWindowMs}ms, `
          + `${(inWindow.length / Math.max(expectedCount, 1)).toFixed(1)}x the rate expected from its own baseline `
          + `(${baseline.length} payments in the preceding ${p.velocityBaselineWindowMs}ms, expected ~${expectedCount.toFixed(2)} per window; `
          + `threshold ${p.velocityAnomalyFactor}x and >= ${p.velocityAnomalyMinCount} payments).`,
          { sender, observedCount: inWindow.length, baselineCount: baseline.length,
            expectedCount: Number(expectedCount.toFixed(4)),
            observedMultiple: Number((inWindow.length / Math.max(expectedCount, 1)).toFixed(4)),
            factorThreshold: p.velocityAnomalyFactor,
            minCount: p.velocityAnomalyMinCount,
            windowStartMs: windowStart, windowEndMs: endMs,
            velocityAnomalyWindowMs: p.velocityAnomalyWindowMs,
            velocityBaselineWindowMs: p.velocityBaselineWindowMs,
            payrollShape: shape.stats });
      }
      const sum = vs => vs.reduce((s, v) => s + (v.record.amountStroops
        ? BigInt(v.record.amountStroops) : 0n), 0n);
      const windowStroops = sum(inWindow), baselineStroops = sum(baseline);
      // Compare in BigInt: window >= factor * baseline * windowMs/baselineMs
      // <=> window * baselineMs * 1000 >= factorMilli * baseline * windowMs.
      const factorMilli = BigInt(Math.round(p.velocityAnomalyFactor * 1000));
      if (!shape.exempt && !reportedAmount && inWindow.length >= p.velocityAnomalyMinCount
          && baselineStroops > 0n
          && windowStroops * BigInt(p.velocityBaselineWindowMs) * 1000n
            >= factorMilli * baselineStroops * BigInt(p.velocityAnomalyWindowMs)
          && windowStroops > baselineStroops / BigInt(Math.max(1, Math.round(1 / scale)))) {
        reportedAmount = true;
        const expectedStroops = Number(baselineStroops) * scale;
        add('VELOCITY_AMOUNT_ANOMALY', inWindow,
          `Sender ${sender} moved ${windowStroops} stroops in ${p.velocityAnomalyWindowMs}ms vs a baseline expectation of `
          + `~${Math.round(expectedStroops)} stroops per window (${baselineStroops} stroops in the preceding ${p.velocityBaselineWindowMs}ms; `
          + `threshold ${p.velocityAnomalyFactor}x).`,
          { sender, observedStroops: windowStroops.toString(),
            baselineStroops: baselineStroops.toString(),
            expectedStroops: Math.round(expectedStroops).toString(),
            factorThreshold: p.velocityAnomalyFactor,
            windowStartMs: windowStart, windowEndMs: endMs,
            velocityAnomalyWindowMs: p.velocityAnomalyWindowMs,
            velocityBaselineWindowMs: p.velocityBaselineWindowMs,
            payrollShape: shape.stats });
      }
      if (reportedCount && reportedAmount) break;
    }
  }

  // ---- 2. Unusual settlement pattern ----
  const settled = records.filter(v => ['EXECUTED', 'VERIFIED'].includes(v.record.status)
    && v.record.atMs !== null);
  for (const v of settled) {
    if (v.settledAtMs !== null && v.settledAtMs < v.record.atMs - p.authorizationClockSkewMs)
      add('SETTLEMENT_BEFORE_PROPOSAL', [v],
        `Event ${v.index} (${JSON.stringify(v.record.id)}) claims settlement at ${v.settledAtMs}, `
        + `${v.record.atMs - v.settledAtMs}ms before its proposal timestamp ${v.record.atMs} (allowed skew ${p.authorizationClockSkewMs}ms).`,
        { eventId: v.record.id, atMs: v.record.atMs, settledAtMs: v.settledAtMs,
          deltaMs: v.record.atMs - v.settledAtMs, clockSkewMs: p.authorizationClockSkewMs });
  }
  // Regular-interval identical settlements per
  // sender+DESTINATION+asset+amount. Destination is part of the key on
  // purpose: identical-amount payroll to many different recipients at
  // regular intervals is normal operator behavior (the outcomes
  // benchmark caught it as a false HOLD); the bot-like shape is the
  // same sender paying the same destination the same amount on a
  // metronome.
  const patternGroups = new Map();
  for (const v of settled) {
    if (!v.record.sender || !v.record.destination || !v.record.amountStroops) continue;
    const key = canonicalJson([v.record.sender, v.record.destination,
      v.record.asset, v.record.amountStroops]);
    if (!patternGroups.has(key)) patternGroups.set(key, []);
    patternGroups.get(key).push(v);
  }
  for (const list of patternGroups.values()) {
    if (list.length < p.settlementPatternMinCount) continue;
    const timed = [...list].sort((a, b) =>
      (a.settledAtMs ?? a.record.atMs) - (b.settledAtMs ?? b.record.atMs) || a.index - b.index);
    const times = timed.map(v => v.settledAtMs ?? v.record.atMs);
    const intervals = times.slice(1).map((t, i) => t - times[i]);
    if (intervals.some(d => d <= 0)) continue;
    const mean = intervals.reduce((s, d) => s + d, 0) / intervals.length;
    const variance = intervals.reduce((s, d) => s + (d - mean) ** 2, 0) / intervals.length;
    const cvBps = Math.round((Math.sqrt(variance) / mean) * 10000);
    if (cvBps <= p.settlementRegularityMaxCvBps)
      add('SETTLEMENT_PATTERN_REGULAR', timed,
        `Sender ${timed[0].record.sender} settled ${timed.length} identical payments of ${timed[0].record.amountStroops} stroops `
        + `(${timed[0].record.asset}) to the same destination ${timed[0].record.destination} at near-identical intervals (mean ${Math.round(mean)}ms, variation ${cvBps}bps <= ${p.settlementRegularityMaxCvBps}bps threshold): `
        + 'a metronome regularity to one recipient that human payment flow does not produce.',
        { sender: timed[0].record.sender, destination: timed[0].record.destination,
          asset: timed[0].record.asset,
          amountStroops: timed[0].record.amountStroops, observedCount: timed.length,
          minCount: p.settlementPatternMinCount, intervalsMs: intervals,
          meanIntervalMs: Math.round(mean), intervalCvBps: cvBps,
          maxCvBps: p.settlementRegularityMaxCvBps });
  }
  // Fan-in burst: many senders, same destination+asset+amount, short window.
  const fanInGroups = new Map();
  for (const v of settled) {
    if (!v.record.destination || !v.record.amountStroops) continue;
    const key = canonicalJson([v.record.destination, v.record.asset, v.record.amountStroops]);
    if (!fanInGroups.has(key)) fanInGroups.set(key, []);
    fanInGroups.get(key).push(v);
  }
  for (const list of fanInGroups.values()) {
    const timed = [...list].sort((a, b) => a.record.atMs - b.record.atMs || a.index - b.index);
    // Report the maximal window, not the first to cross the threshold:
    // evidence should show the full extent of the burst.
    let best = null;
    for (let right = 0; right < timed.length; right++) {
      const window = timed.filter(v => v.record.atMs > timed[right].record.atMs - p.fanInWindowMs
        && v.record.atMs <= timed[right].record.atMs);
      const senders = [...new Set(window.map(v => v.record.sender).filter(Boolean))];
      if (!best || senders.length > best.senders.length) best = { window, senders };
    }
    if (best && best.senders.length >= p.fanInMinSenders) {
      const { window, senders } = best;
      {
        add('SETTLEMENT_FAN_IN_BURST', window,
          `${senders.length} distinct senders settled the identical amount (${window[0].record.amountStroops} stroops of ${window[0].record.asset}) `
          + `to ${window[0].record.destination} inside ${p.fanInWindowMs}ms (threshold ${p.fanInMinSenders} senders).`,
          { destination: window[0].record.destination, asset: window[0].record.asset,
            amountStroops: window[0].record.amountStroops,
            observedSenders: senders.length, minSenders: p.fanInMinSenders,
            senders: senders.slice(0, MAX_INDEXES_PER_FINDING),
            fanInWindowMs: p.fanInWindowMs });
      }
    }
  }

  // ---- 3. Suspicious authorization ----
  const authUse = new Map(); // id/nonce -> views
  for (const v of records) {
    const r = v.record;
    if (v.authorizationMalformed) {
      add('AUTHORIZATION_MALFORMED', [v],
        `Event ${v.index}: ${v.authorizationMalformed}; authorization cannot be assessed.`,
        { eventId: r.id, detail: v.authorizationMalformed });
      continue;
    }
    const a = v.authorization;
    if (!a) {
      if (p.requireAuthorization)
        add('AUTHORIZATION_MISSING', [v],
          `Event ${v.index} (${JSON.stringify(r.id)}) presents no authorization, but policy requires one.`,
          { eventId: r.id, requireAuthorization: true });
      continue;
    }
    if (a.amountStroops === '__invalid__')
      add('AUTHORIZATION_MALFORMED', [v],
        `Event ${v.index}: authorization amount is not a positive Stellar amount; it cannot be assessed.`,
        { eventId: r.id, field: 'authorization.amount' });
    if (a.scope && /^(?:\*|all|any|unlimited|wildcard)$/i.test(a.scope.trim()))
      add('AUTHORIZATION_WILDCARD_SCOPE', [v],
        `Event ${v.index}: authorization scope ${JSON.stringify(a.scope)} is wildcard/unbounded, not bound to this one payment.`,
        { eventId: r.id, scope: a.scope, authorizationId: a.id });
    const mismatches = [];
    if (a.signer && r.sender && a.signer !== r.sender)
      mismatches.push({ field: 'signer', authorized: redactAddress(a.signer), payment: r.sender });
    if (a.destination && r.destination && a.destination !== r.destination)
      mismatches.push({ field: 'destination', authorized: a.destination, payment: r.destination });
    if (a.asset && r.asset && a.asset !== r.asset)
      mismatches.push({ field: 'asset', authorized: a.asset, payment: r.asset });
    if (a.amountStroops && a.amountStroops !== '__invalid__' && r.amountStroops
        && a.amountStroops !== r.amountStroops)
      mismatches.push({ field: 'amountStroops', authorized: a.amountStroops, payment: r.amountStroops });
    if (mismatches.length)
      add('AUTHORIZATION_MISMATCH', [v],
        `Event ${v.index}: authorization does not match this payment (${mismatches.map(m => m.field).join(', ')} differ); `
        + 'an authorization for something else proves nothing here.',
        { eventId: r.id, authorizationId: a.id, mismatches });
    if (r.atMs !== null && a.expiresAtMs !== null
        && a.expiresAtMs < r.atMs - p.authorizationClockSkewMs)
      add('AUTHORIZATION_EXPIRED', [v],
        `Event ${v.index}: authorization expired at ${a.expiresAtMs}, ${r.atMs - a.expiresAtMs}ms before the event at ${r.atMs} (allowed skew ${p.authorizationClockSkewMs}ms).`,
        { eventId: r.id, authorizationId: a.id, expiresAtMs: a.expiresAtMs,
          atMs: r.atMs, expiredByMs: r.atMs - a.expiresAtMs,
          clockSkewMs: p.authorizationClockSkewMs });
    if (r.atMs !== null && a.issuedAtMs !== null
        && a.issuedAtMs > r.atMs + p.authorizationClockSkewMs
        && !(v.settledAtMs !== null && a.issuedAtMs > v.settledAtMs))
      add('AUTHORIZATION_NOT_YET_VALID', [v],
        `Event ${v.index}: authorization was issued at ${a.issuedAtMs}, ${a.issuedAtMs - r.atMs}ms after the event at ${r.atMs} (allowed skew ${p.authorizationClockSkewMs}ms).`,
        { eventId: r.id, authorizationId: a.id, issuedAtMs: a.issuedAtMs,
          atMs: r.atMs, issuedAfterMs: a.issuedAtMs - r.atMs,
          clockSkewMs: p.authorizationClockSkewMs });
    if (v.settledAtMs !== null && a.issuedAtMs !== null
        && a.issuedAtMs > v.settledAtMs + p.authorizationClockSkewMs)
      add('AUTHORIZATION_AFTER_SETTLEMENT', [v],
        `Event ${v.index}: authorization issued at ${a.issuedAtMs}, after settlement was observed at ${v.settledAtMs}; approval after the fact is not authorization.`,
        { eventId: r.id, authorizationId: a.id, issuedAtMs: a.issuedAtMs,
          settledAtMs: v.settledAtMs, clockSkewMs: p.authorizationClockSkewMs });
    for (const [kind, value] of [['id', a.id], ['nonce', a.nonce]]) {
      if (!value) continue;
      const key = `${kind}\n${value}`;
      if (!authUse.has(key)) authUse.set(key, []);
      authUse.get(key).push(v);
    }
  }
  for (const [key, list] of [...authUse.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const ids = [...new Set(list.map(v => v.record.id).filter(Boolean))];
    if (ids.length < 2) continue;
    const [kind, value] = key.split('\n');
    add('AUTHORIZATION_REUSED', list,
      `Authorization ${kind} ${JSON.stringify(value)} is presented for ${ids.length} different payments (${ids.map(i => JSON.stringify(i)).join(', ')}); one authorization covers one payment.`,
      { authorizationKind: kind, authorizationValue: value, eventIds: ids });
  }

  // ---- 4. Receipt tampering signal ----
  for (const v of records) {
    const r = v.record;
    const isSettled = ['EXECUTED', 'VERIFIED'].includes(r.status);
    if (v.receiptMalformed) {
      add('RECEIPT_MALFORMED', [v],
        `Event ${v.index}: ${v.receiptMalformed}; the receipt cannot be assessed.`,
        { eventId: r.id, detail: v.receiptMalformed });
      continue;
    }
    if (!v.receipt) {
      if (p.requireReceiptForSettled && isSettled)
        add('RECEIPT_MISSING', [v],
          `Event ${v.index} (${JSON.stringify(r.id)}) claims ${r.status} with no receipt, but policy requires one for settled events.`,
          { eventId: r.id, status: r.status, requireReceiptForSettled: true });
      continue;
    }
    const receipt = v.receipt;
    const contradictions = [];
    const receiptAmount = receipt.amount === undefined || receipt.amount === null
      ? null : amountToStroops(receipt.amount)?.toString() ?? '__invalid__';
    if (receipt.paymentId && r.id && receipt.paymentId !== r.id)
      contradictions.push({ field: 'paymentId', receipt: receipt.paymentId, event: r.id });
    if (receipt.sender && r.sender && receipt.sender !== r.sender)
      contradictions.push({ field: 'sender', receipt: redactAddress(receipt.sender), event: r.sender });
    if (receipt.destination && r.destination && receipt.destination !== r.destination)
      contradictions.push({ field: 'destination', receipt: receipt.destination, event: r.destination });
    if (receipt.asset && r.asset && receipt.asset !== r.asset)
      contradictions.push({ field: 'asset', receipt: receipt.asset, event: r.asset });
    if (receiptAmount && receiptAmount !== '__invalid__' && r.amountStroops
        && receiptAmount !== r.amountStroops)
      contradictions.push({ field: 'amountStroops', receipt: receiptAmount, event: r.amountStroops });
    if (receiptAmount === '__invalid__')
      contradictions.push({ field: 'amount', receipt: String(receipt.amount).slice(0, 40), event: r.amountStroops });
    if (receipt.status && r.status && String(receipt.status).toUpperCase() !== r.status)
      contradictions.push({ field: 'status', receipt: String(receipt.status).toUpperCase(), event: r.status });
    if (receipt.transactionHash && r.transactionHash
        && String(receipt.transactionHash).toLowerCase() !== r.transactionHash)
      contradictions.push({ field: 'transactionHash',
        receipt: String(receipt.transactionHash).toLowerCase(), event: r.transactionHash });
    // A full sealed receipt must recompute under the receipt verifier.
    // (Digest seal, honestly: this proves the receipt was not altered
    // after sealing, not who sealed it.)
    let digestDetail = null;
    const looksSealed = typeof receipt.integrityDigest === 'string'
      && receipt.paymentId && receipt.sender && receipt.destination && receipt.asset
      && receipt.amount !== undefined && receipt.status && receipt.issuedAtMs !== undefined;
    if (looksSealed) {
      const verdict = verifyReceipt(receipt);
      if (!verdict.ok) digestDetail = verdict.detail;
    } else if (receipt.integrityDigest !== undefined
        && !/^[0-9a-f]{64}$/.test(String(receipt.integrityDigest).toLowerCase())) {
      digestDetail = 'receipt integrityDigest is not 64 hex characters';
    }
    if (contradictions.length || digestDetail)
      add('RECEIPT_TAMPERING_SIGNAL', [v],
        `Event ${v.index}: presented receipt does not bind to this payment`
        + `${contradictions.length ? ` (${contradictions.map(c => c.field).join(', ')} contradict the event)` : ''}`
        + `${digestDetail ? `; receipt verification failed: ${digestDetail}` : ''}. `
        + 'Treat the receipt as tampered or transplanted until re-issued from source evidence.',
        { eventId: r.id, contradictions, digestDetail,
          receiptDigest: typeof receipt.integrityDigest === 'string'
            ? receipt.integrityDigest.toLowerCase() : null,
          note: 'A receipt digest is a tamper-evidence seal, not a signature; it proves non-alteration after sealing, not authorship.' });
  }

  // ---- 5. Unusual recovery behavior ----
  for (const v of records) {
    const r = v.record;
    if (v.recoveryMalformed) {
      add('RECOVERY_MALFORMED', [v],
        `Event ${v.index}: ${v.recoveryMalformed}; recovery behavior cannot be assessed.`,
        { eventId: r.id, detail: v.recoveryMalformed });
      continue;
    }
    if (!v.recoveryAttempts.length) continue;
    const attempts = [...v.recoveryAttempts]
      .sort((a, b) => (a.atMs ?? Infinity) - (b.atMs ?? Infinity));
    const reissues = attempts.filter(a => !a.action
      || /REISSUE|REPAY|RESUBMIT|RETRY_PAY/.test(a.action));
    const isSettled = r.status === 'VERIFIED'
      || (r.status === 'EXECUTED' && r.transactionHash && r.ledger !== null);
    if (isSettled && reissues.length)
      add('RECOVERY_REISSUE_AFTER_SETTLEMENT', [v],
        `Event ${v.index} (${JSON.stringify(r.id)}) is ${r.status} with settlement evidence, yet ${reissues.length} reissue attempt(s) target it; reissuing a settled payment is a double-pay.`,
        { eventId: r.id, status: r.status, transactionHash: r.transactionHash,
          ledger: r.ledger, reissueAttempts: reissues.length,
          attempts: reissues.slice(0, MAX_INDEXES_PER_FINDING) });
    for (const a of reissues) {
      const ledgerAgeMs = a.atMs !== null && a.ledgerCheckedAtMs !== null
        ? a.atMs - a.ledgerCheckedAtMs : null;
      const freshCheck = ledgerAgeMs !== null && ledgerAgeMs >= 0
        && ledgerAgeMs <= p.maxLedgerCheckAgeMs;
      if (r.status === 'UNKNOWN' && !freshCheck) {
        add('RECOVERY_BLIND_REISSUE', [v],
          `Event ${v.index} (${JSON.stringify(r.id)}) has UNKNOWN outcome and a reissue was attempted `
          + `${a.ledgerCheckedAtMs === null ? 'with no ledger check recorded' : `with a ledger check ${ledgerAgeMs}ms old (max ${p.maxLedgerCheckAgeMs}ms)`}; `
          + 'unknown is not missing — reconcile against fresh ledger evidence first.',
          { eventId: r.id, status: r.status, attemptAtMs: a.atMs,
            ledgerCheckedAtMs: a.ledgerCheckedAtMs, ledgerCheckAgeMs: ledgerAgeMs,
            maxLedgerCheckAgeMs: p.maxLedgerCheckAgeMs });
        break;
      }
      if (r.status !== 'UNKNOWN' && a.ledgerCheckedAtMs === null && !isSettled) {
        add('RECOVERY_WITHOUT_LEDGER_CHECK', [v],
          `Event ${v.index} (${JSON.stringify(r.id)}): recovery/reissue attempted with no ledger-evidence check recorded; whether the original settled cannot be assessed.`,
          { eventId: r.id, status: r.status, attemptAtMs: a.atMs, action: a.action });
        break;
      }
    }
    const dated = attempts.filter(a => a.atMs !== null);
    let storm = null;
    for (let right = 0; right < dated.length; right++) {
      const window = dated.filter(a => a.atMs > dated[right].atMs - p.recoveryWindowMs
        && a.atMs <= dated[right].atMs);
      // Maximal window: evidence shows the full storm, not the first
      // prefix that crossed the limit.
      if (window.length > p.maxRecoveryAttemptsInWindow
          && (!storm || window.length > storm.length)) storm = window;
    }
    if (!storm && dated.length === 0 && attempts.length > p.maxRecoveryAttemptsInWindow)
      storm = attempts; // undated count alone already exceeds the cap
    if (storm)
      add('RECOVERY_STORM', [v],
        `Event ${v.index} (${JSON.stringify(r.id)}) has ${storm.length} recovery attempts `
        + `${dated.length ? `inside ${p.recoveryWindowMs}ms` : '(undated count)'} (limit ${p.maxRecoveryAttemptsInWindow}); repeated recovery is itself a risk signal.`,
        { eventId: r.id, observedAttempts: storm.length,
          maxRecoveryAttemptsInWindow: p.maxRecoveryAttemptsInWindow,
          recoveryWindowMs: p.recoveryWindowMs,
          attemptTimesMs: storm.map(a => a.atMs) });
  }

  return finish();
}

export function explainSentinel2(result) {
  if (!isObj(result) || !SENTINEL_DECISIONS.includes(result.decision))
    return 'UNKNOWN — not a Sentinel 2.0 result.';
  const lines = [
    `Sentinel 2.0 decision: ${result.decision} (risk ${result.riskScore}/100 ${result.riskLevel}, `
    + `${result.evidence?.eventCount ?? '?'} events, ${result.findings?.length ?? 0} findings `
    + `of which ${result.signals?.length ?? 0} are 2.0 signals, verdict ${result.evidence?.verdictDigest ?? 'n/a'})`,
  ];
  if (result.decision === 'ALLOW')
    lines.push('No v1 pattern and no 2.0 risk signal (velocity anomaly, settlement pattern, '
      + 'authorization, receipt, recovery) matched the policy.');
  for (const f of result.findings || []) {
    lines.push(`- [${f.severity}/${f.decision}] ${f.code} `
      + `(events ${f.eventIndexes.join(', ') || '—'}): ${f.explanation ?? f.message}`);
    if (f.rule) lines.push(`  rule: ${f.rule}`);
    lines.push(`  evidence: ${canonicalJson(f.evidence)}`);
  }
  if (result.decision !== 'ALLOW')
    lines.push('Action: do not sign/pay on this evidence. HOLD = proven pattern to resolve; '
      + 'UNKNOWN = obtain complete, fresh evidence and re-evaluate.');
  return lines.join('\n');
}

/**
 * Append-only, auditable detection history. Each recorded verdict is
 * bound to the previous entry digest (digest chain), so rewriting,
 * reordering, or inserting a past verdict breaks verification.
 * Truncating the tail is only detectable against an externally kept
 * head/count — verify() accepts expectedHead/expectedLength for that
 * and says so plainly when they are absent. Entries are frozen copies;
 * there is deliberately no update/delete API. This is tamper-evidence,
 * not authentication: anyone can fabricate a whole chain, which is why
 * the head must be anchored/published through a trusted channel.
 */
export class SentinelDetectionHistory {
  #entries = [];
  constructor(entries = []) {
    for (const e of entries) this.#entries.push(Object.freeze({ ...e,
      findingCodes: Object.freeze([...(e.findingCodes || [])]) }));
  }
  get length() { return this.#entries.length; }
  get head() { return this.#entries.length
    ? this.#entries[this.#entries.length - 1].entryDigest : '0'.repeat(64); }
  entries() { return this.#entries.map(e => ({ ...e, findingCodes: [...e.findingCodes] })); }

  // Record one evaluateSentinel2 (or v1) result. Fail-closed: a result
  // without a verdict digest is refused, never recorded as ALLOW.
  record(result, { recordedAtMs = null } = {}) {
    const verdictDigest = result?.evidence?.verdictDigest;
    if (!isObj(result) || !SENTINEL_DECISIONS.includes(result.decision)
        || !/^[0-9a-f]{64}$/.test(verdictDigest || ''))
      return { ok: false, decision: 'UNKNOWN', recorded: false,
        errors: ['result has no valid decision/verdictDigest; refusing to record unassessable history'] };
    if (recordedAtMs !== null && (!Number.isSafeInteger(recordedAtMs) || recordedAtMs < 0))
      return { ok: false, decision: 'UNKNOWN', recorded: false,
        errors: ['recordedAtMs must be a non-negative integer or null'] };
    const prev = this.#entries[this.#entries.length - 1];
    if (prev && recordedAtMs !== null && prev.recordedAtMs !== null
        && recordedAtMs < prev.recordedAtMs)
      return { ok: false, decision: 'UNKNOWN', recorded: false,
        errors: [`recordedAtMs ${recordedAtMs} precedes previous entry ${prev.recordedAtMs}; history is append-only in time`] };
    const body = {
      seq: this.#entries.length,
      prevDigest: this.head,
      recordedAtMs,
      decision: result.decision,
      riskScore: Number.isSafeInteger(result.riskScore) ? result.riskScore : null,
      riskLevel: typeof result.riskLevel === 'string' ? result.riskLevel : null,
      eventCount: result.evidence?.eventCount ?? result.summary?.eventCount ?? null,
      findingCodes: (result.findings || []).map(f => f.code),
      verdictDigest,
      inputDigest: result.evidence?.inputDigest ?? null,
      baseVerdictDigest: result.evidence?.baseVerdictDigest ?? null,
    };
    const entry = Object.freeze({ ...body,
      findingCodes: Object.freeze([...body.findingCodes]),
      entryDigest: sha256Hex('stellar-aegis/sentinel2/history-entry/v1\n'
        + canonicalJson(body)) });
    this.#entries.push(entry);
    return { ok: true, recorded: true, seq: entry.seq,
      entryDigest: entry.entryDigest, head: this.head, length: this.length };
  }

  // Evaluate and record in one step; the verdict is returned either way,
  // with `history` stating whether it was durably chained.
  evaluateAndRecord(events, options = {}) {
    const result = evaluateSentinel2(events, options);
    const history = this.record(result,
      { recordedAtMs: options.recordedAtMs ?? options.nowMs ?? null });
    return { ...result, history };
  }

  export() {
    const doc = { format: SENTINEL2_HISTORY_FORMAT,
      length: this.length, head: this.head, entries: this.entries(),
      note: 'Append-only digest-chained detection history. Tamper-evidence only: '
        + 'anchor/publish head+length externally; a rewritten whole chain is '
        + 'undetectable from this file alone.' };
    return JSON.stringify(doc, null, 2);
  }
  verify(opts = {}) { return verifySentinelDetectionHistory(this.export(), opts); }
  static import(json, opts = {}) {
    const verdict = verifySentinelDetectionHistory(json, opts);
    if (!verdict.ok) return verdict;
    const doc = typeof json === 'string' ? JSON.parse(json) : json;
    return { ...verdict, history: new SentinelDetectionHistory(doc.entries) };
  }
}

export function verifySentinelDetectionHistory(json,
    { expectedHead = null, expectedLength = null } = {}) {
  const fail = (status, errors) => ({ ok: false, status, decision: 'UNKNOWN',
    errors: Array.isArray(errors) ? errors : [errors] });
  let doc; try { doc = typeof json === 'string' ? JSON.parse(json) : json; }
  catch { return fail('UNKNOWN', 'detection history is not valid JSON'); }
  if (!isObj(doc) || doc.format !== SENTINEL2_HISTORY_FORMAT || !Array.isArray(doc.entries))
    return fail('UNKNOWN', 'detection history format not recognized');
  const errors = [];
  let prevDigest = '0'.repeat(64);
  let prevRecordedAtMs = null;
  doc.entries.forEach((entry, i) => {
    if (!isObj(entry)) { errors.push(`entry ${i} is not an object`); return; }
    if (entry.seq !== i) errors.push(`entry ${i} claims seq ${entry.seq} (reordered/inserted history)`);
    if (entry.prevDigest !== prevDigest)
      errors.push(`entry ${i} prevDigest does not chain to entry ${i - 1} (rewritten history)`);
    if (!SENTINEL_DECISIONS.includes(entry.decision))
      errors.push(`entry ${i} has unknown decision ${JSON.stringify(entry.decision)}`);
    if (!/^[0-9a-f]{64}$/.test(entry.verdictDigest || ''))
      errors.push(`entry ${i} verdictDigest is malformed`);
    if (!Array.isArray(entry.findingCodes)
        || !entry.findingCodes.every(c => typeof c === 'string'))
      errors.push(`entry ${i} findingCodes is malformed`);
    if (entry.recordedAtMs !== null && entry.recordedAtMs !== undefined) {
      if (!Number.isSafeInteger(entry.recordedAtMs) || entry.recordedAtMs < 0)
        errors.push(`entry ${i} recordedAtMs is malformed`);
      else if (prevRecordedAtMs !== null && entry.recordedAtMs < prevRecordedAtMs)
        errors.push(`entry ${i} recordedAtMs goes backwards`);
      else prevRecordedAtMs = entry.recordedAtMs;
    }
    const { entryDigest, ...body } = entry;
    const want = sha256Hex('stellar-aegis/sentinel2/history-entry/v1\n'
      + canonicalJson(body));
    if (entryDigest !== want)
      errors.push(`entry ${i} digest mismatch (tampered entry)`);
    prevDigest = entry.entryDigest;
  });
  if (errors.length) return fail('INVALID', errors);
  const head = doc.entries.length ? prevDigest : '0'.repeat(64);
  if (doc.head !== undefined && doc.head !== head)
    return fail('INVALID', 'declared head does not match the chained entries');
  if (doc.length !== undefined && doc.length !== doc.entries.length)
    return fail('INVALID', 'declared length does not match the entries present');
  if (expectedHead !== null && expectedHead !== head)
    return fail('INVALID', 'head does not match the externally anchored head (truncated or rewritten history)');
  if (expectedLength !== null && expectedLength !== doc.entries.length)
    return fail('INVALID', `length ${doc.entries.length} != externally anchored length ${expectedLength} (truncated or extended history)`);
  const anchored = expectedHead !== null || expectedLength !== null;
  return { ok: true, status: 'VERIFIED', errors: [], head,
    length: doc.entries.length, anchored,
    note: anchored
      ? 'History chain verified against the externally anchored head/length.'
      : 'History is internally chain-consistent only; without an externally anchored head/length, tail truncation or a fully rewritten chain cannot be detected.' };
}

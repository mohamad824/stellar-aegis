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

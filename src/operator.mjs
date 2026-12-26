// Operator batch workflow — Stellar Praesidium (Top-5 domination, 25 Dec 2026).
// CSV import for batch payout operators, explainable per-row risk
// classification, signed webhook delivery, and a sample dataset.
// Unsigned handoff only: no keys, no signing, no submission here.
// Risk classes map the existing kernel verdicts: GO->SAFE,
// RISKY->WARNING, WILL_FAIL->BLOCKED, UNVERIFIED stays UNVERIFIED.
// SAFE is not a guarantee; it means no rule fired on supplied evidence.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { validateDestination, validateIssuer } from './validate.mjs';
import { createHash } from 'node:crypto';
import * as S from '@stellar/stellar-sdk';

export const OPERATOR_RISK_CLASSES = ['SAFE', 'WARNING', 'BLOCKED', 'UNVERIFIED'];

// RFC 4180-style CSV: quoted fields, embedded commas/quotes/newlines, CRLF.
export function parsePayoutCsv(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('parsePayoutCsv: empty CSV');
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(v => v.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  if (quoted) throw new Error('parsePayoutCsv: unterminated quoted field');
  row.push(field);
  if (row.some(v => v.trim() !== '')) rows.push(row);
  const head = rows[0].map(h => h.trim().toLowerCase());
  for (const req of ['destination', 'amount'])
    if (!head.includes(req)) throw new Error(`parsePayoutCsv: missing required column ${req}`);
  return rows.slice(1).map((vals, i) => {
    const r = Object.fromEntries(head.map((h, j) => [h, (vals[j] ?? '').trim()]));
    return { id: r.id || `row-${i + 1}`, destination: r.destination,
      amount: r.amount, asset: r.asset || 'XLM', issuer: r.issuer || '',
      memo: r.memo || '', idempotencyKey: r.idempotency_key || r.idempotencykey || null,
      sender: r.sender || null };
  });
}

const AMOUNT_RE = /^\d+(\.\d{1,7})?$/;
// Deterministic, explainable. evidenceByDestination (optional) carries
// Horizon-derived facts {exists, trustline, ledger, fetchedAtMs};
// absent evidence is UNVERIFIED for non-native assets, never SAFE.
export function classifyOperatorBatch(rows, { evidenceByDestination = {}, nowMs = Date.now(),
  maxEvidenceAgeMs = 120000, largeAmountThreshold = 10000 } = {}) {
  const clockOk = Number.isFinite(nowMs)
    && Number.isFinite(maxEvidenceAgeMs) && maxEvidenceAgeMs >= 0;
  const seenKey = new Map(), seenIntent = new Map(), seenDest = new Map();
  const out = rows.map(r => {
    const findings = [];
    const add = (rule, cls, reason, evidence) =>
      findings.push({ rule, class: cls, reason, evidence: evidence ?? null,
        ledger: (evidenceByDestination[`${r.destination}|${r.asset}:${r.issuer || ''}`] ?? evidenceByDestination[r.destination])?.ledger ?? null,
        timestamp: clockOk ? new Date(nowMs).toISOString() : null,
        confidence: 'deterministic rule on supplied evidence; not a guarantee' });
    const dest = validateDestination(r.destination || '');
    if (!dest.ok) add('DESTINATION_INVALID', 'BLOCKED', dest.errors.join('; '));
    if (r.sender && !validateDestination(r.sender).ok)
      add('SENDER_INVALID', 'BLOCKED', 'sender is not a valid Stellar account id');
    if (r.memo && Buffer.byteLength(String(r.memo), 'utf8') > 28)
      add('MEMO_TOO_LONG', 'BLOCKED', 'text memo exceeds Stellar 28-byte limit');
    if (r.asset && r.asset !== 'XLM' && !/^[A-Za-z0-9]{1,12}$/.test(r.asset))
      add('ASSET_INVALID', 'BLOCKED', 'asset code must be 1-12 alphanumeric characters');
    if (r.issuer && !validateIssuer(r.issuer).ok)
      add('ISSUER_INVALID', 'BLOCKED', 'issuer is not a valid Stellar account id');
    if (AMOUNT_RE.test(String(r.amount)) && Number(r.amount) > 922337203685.4775807)
      add('AMOUNT_OVERFLOW', 'BLOCKED', 'amount exceeds int64 stroops maximum');
    if (!AMOUNT_RE.test(String(r.amount)) || Number(r.amount) <= 0)
      add('AMOUNT_INVALID', 'BLOCKED', `amount ${r.amount} not a positive <=7dp decimal`);
    else if (Number(r.amount) >= largeAmountThreshold)
      add('AMOUNT_LARGE', 'WARNING', `amount >= ${largeAmountThreshold} needs operator review`);
    if (!r.idempotencyKey)
      add('IDEMPOTENCY_KEY_MISSING', 'WARNING', 'no stable idempotency key; duplicate protection weakened');
    else if (seenKey.has(r.idempotencyKey))
      add('DUPLICATE_REQUEST', 'BLOCKED', `idempotency key already used by ${seenKey.get(r.idempotencyKey)}`);
    else seenKey.set(r.idempotencyKey, r.id);
    const intent = `${r.destination}|${r.asset}|${r.amount}|${r.memo || ''}`;
    if (seenIntent.has(intent) && seenIntent.get(intent) !== r.id)
      add('DUPLICATE_INTENT', 'WARNING', `same destination/asset/amount/memo as ${seenIntent.get(intent)}`);
    else seenIntent.set(intent, r.id);
    seenDest.set(r.destination, (seenDest.get(r.destination) || 0) + 1);
    const ev = evidenceByDestination[`${r.destination}|${r.asset}:${r.issuer || ''}`] ?? evidenceByDestination[r.destination];
    if (r.asset && r.asset !== 'XLM') {
      if (!r.issuer) add('ISSUER_MISSING', 'BLOCKED', 'non-native asset without issuer');
      if (!ev) add('TRUSTLINE_UNVERIFIED', 'UNVERIFIED', 'no Horizon evidence supplied for trustline');
      else if (ev.trustline === false) add('TRUSTLINE_MISSING', 'BLOCKED', 'recipient has no trustline', ev);
    }
    if (!clockOk) add('CLOCK_MALFORMED', 'UNVERIFIED', 'finite nowMs/maxEvidenceAgeMs required; evidence freshness unproven');
    if (ev && (ev.fetchedAtMs == null || !Number.isFinite(ev.fetchedAtMs) || nowMs - ev.fetchedAtMs > maxEvidenceAgeMs))
      add('EVIDENCE_STALE', 'UNVERIFIED', 'ledger evidence stale or undated', ev);
    if (ev && ev.exists === false && r.asset === 'XLM')
      add('DESTINATION_UNFUNDED', 'WARNING', 'destination account does not exist yet', ev);
    const cls = findings.some(f => f.class === 'BLOCKED') ? 'BLOCKED'
      : findings.some(f => f.class === 'UNVERIFIED') ? 'UNVERIFIED'
      : findings.length ? 'WARNING' : 'SAFE';
    const hardHold = findings.some(f => ['IDEMPOTENCY_KEY_MISSING','DUPLICATE_INTENT'].includes(f.rule));
    return { ...r, riskClass: cls, findings,
      signable: (cls === 'SAFE' || cls === 'WARNING') && !hardHold };
  });
  const summary = Object.fromEntries(OPERATOR_RISK_CLASSES.map(c =>
    [c, out.filter(r => r.riskClass === c).length]));
  return { rows: out, summary, total: out.length,
    duplicateRecipients: [...seenDest.entries()].filter(([, n]) => n > 1)
      .map(([destination, count]) => ({ destination, count })),
    note: 'SAFE means no deterministic rule fired on supplied evidence; not a guarantee. BLOCKED/UNVERIFIED rows must not be signed.' };
}

// Signed webhook delivery: HMAC-SHA256 over timestamp.body, bounded
// retries with backoff, injectable fetch for tests. Receiver verifies
// with verifyWebhookSignature; replay window enforced there.
export function signWebhookPayload(body, secret, timestampSec) {
  if (!secret) throw new TypeError('signWebhookPayload: signing secret required');
  if (!Number.isFinite(Number(timestampSec)))
    throw new TypeError('signWebhookPayload: finite timestampSec required');
  return createHmac('sha256', secret).update(`${timestampSec}.${body}`).digest('hex');
}
export function verifyWebhookSignature(body, secret, timestampSec, signature,
  { nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300 } = {}) {
  // NaN clock/tolerance/timestamp: every comparison is false, which
  // previously disabled the replay window entirely. Fail closed.
  if (!secret || !Number.isFinite(nowSec) || !Number.isFinite(toleranceSec)
      || toleranceSec < 0 || !Number.isFinite(Number(timestampSec))
      || String(timestampSec).trim() === '') return false;
  if (Math.abs(nowSec - Number(timestampSec)) > toleranceSec) return false;
  const want = Buffer.from(signWebhookPayload(body, secret, timestampSec));
  const got = Buffer.from(String(signature || ''));
  return want.length === got.length && timingSafeEqual(want, got);
}
export async function deliverWebhook({ url, event, secret, fetchImpl = fetch,
  maxAttempts = 3, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  if (!/^https:\/\//.test(url || '')) throw new Error('deliverWebhook: https url required');
  if (!secret) throw new Error('deliverWebhook: signing secret required');
  const body = JSON.stringify(event);
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const ts = Math.floor(Date.now() / 1000);
    try {
      const res = await fetchImpl(url, { method: 'POST',
        headers: { 'content-type': 'application/json',
          'x-praesidium-timestamp': String(ts),
          'x-praesidium-signature': signWebhookPayload(body, secret, ts) },
        body });
      if (res.ok) return { delivered: true, attempts: attempt, status: res.status };
      lastError = new Error(`webhook HTTP ${res.status}`);
      if (res.status < 500 && res.status !== 429) break;
    } catch (e) { lastError = e; }
    if (attempt < maxAttempts) await sleep(100 * 2 ** (attempt - 1));
  }
  return { delivered: false, attempts: maxAttempts, error: String(lastError?.message || lastError) };
}

// Deterministic sample dataset (testnet-shaped, labelled sample).
export function samplePayoutCsv(n = 100) {
  const lines = ['id,destination,amount,asset,memo,idempotency_key'];
  for (let i = 1; i <= n; i++) {
    const dest = S.Keypair.fromRawEd25519Seed(
      createHash('sha256').update(`praesidium-sample-recipient-${i}`).digest()).publicKey();
    lines.push(`pay-${i},${dest},${(i / 100).toFixed(2)},XLM,"salary, january",sample-${i}`);
  }
  return lines.join('\n') + '\n';
}

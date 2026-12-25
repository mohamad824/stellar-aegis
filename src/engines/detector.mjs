// Engine 1 — Failure Detector. A submitted payment is settled, failed
// on-chain, expired-never-landed, or UNCERTAIN (not found, timebounds alive).
// Uncertain is never called safe-to-retry: the original may still land.
import { HORIZON, fetchWithTimeout, HORIZON_UNAVAILABLE_LABEL } from '../horizon.mjs';
export function classifyTxStatus({ record, submittedAt, maxTime, now = new Date() }) {
  // `state` is the explicit submission state (see submission-state.mjs):
  // settled=CONFIRMED, failed/expired=FAILED, not-found with live
  // timebounds=PENDING, not-found without timebound knowledge=UNKNOWN.
  // Uncertain is never CONFIRMED and never safe to retry.
  if (record) return record.successful
    ? { status: 'settled', state: 'CONFIRMED', safeToRetry: false, detail: `Settled in ledger ${record.ledger}. Retrying would double-pay.` }
    : { status: 'failed_on_chain', state: 'FAILED', safeToRetry: true, detail: `Failed on-chain in ledger ${record.ledger}; fee ${record.fee_charged} stroops charged, no funds moved. Safe to plan recovery.` };
  if (maxTime && now.getTime() / 1000 > Number(maxTime))
    return { status: 'expired_never_landed', state: 'FAILED', safeToRetry: true, detail: 'Not found on Horizon and timebounds have expired; the transaction can never land now. Safe to re-issue (through Duplicate Guard).' };
  const age = submittedAt ? ` ${Math.round((now - new Date(submittedAt)) / 1000)}s after submission` : '';
  return { status: 'uncertain_held', state: (submittedAt && maxTime) ? 'PENDING' : 'UNKNOWN',
    safeToRetry: false,
    detail: `Not found on Horizon${age} and timebounds not yet expired. It may still land. DO NOT retry yet — wait for expiry or on-chain proof, then re-check.` };
}
export async function detectTx(hash, { submittedAt, maxTime, fetchFn = fetch, timeoutMs = 8000 } = {}) {
  let r;
  try {
    r = await fetchWithTimeout(fetchFn, `${HORIZON}/transactions/${hash}`, { timeoutMs });
  } catch (e) {
    // Slow/unreachable Horizon: UNKNOWN with an honest unavailable
    // label — no substituted record, never safe to retry/reissue.
    return { hash, status: 'uncertain_held', state: 'UNKNOWN', safeToRetry: false,
      evidenceStatus: 'unavailable', label: HORIZON_UNAVAILABLE_LABEL, stale: true,
      outcome: e?.code === 'horizon_timeout' ? 'horizon_timeout' : 'horizon_unreachable',
      detail: `${HORIZON_UNAVAILABLE_LABEL}: Horizon did not answer within ${timeoutMs}ms or is unreachable; outcome UNKNOWN, no data substituted. DO NOT retry/reissue.` };
  }
  if (r.status === 404) return { hash, evidenceStatus: 'missing', stale: false,
    ...classifyTxStatus({ record: null, submittedAt, maxTime }) };
  if (!r.ok) return { hash, status: 'uncertain_held', state: 'UNKNOWN', safeToRetry: false,
    evidenceStatus: 'unavailable', label: HORIZON_UNAVAILABLE_LABEL, stale: true,
    outcome: 'horizon_error',
    detail: `${HORIZON_UNAVAILABLE_LABEL}: Horizon HTTP ${r.status}; outcome UNKNOWN, no data substituted. DO NOT retry/reissue.` };
  return { hash, evidenceStatus: 'fresh', stale: false,
    ...classifyTxStatus({ record: await r.json(), submittedAt, maxTime }) };
}
export function detectRetryStorms(failedPayments, { threshold = 3 } = {}) {
  const groups = new Map();
  for (const p of failedPayments) {
    const k = `${p.source}->${p.destination}|${p.asset}|${p.amount}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  return [...groups.entries()].filter(([, v]) => v.length >= threshold)
    .map(([k, v]) => ({ pattern: k, attempts: v.length, hashes: v.map(x => x.hash),
      detail: `${v.length} identical failed attempts. Each burned a fee; the root cause was never fixed between retries. Stop, diagnose, then plan.` }))
    .sort((a, b) => b.attempts - a.attempts);
}

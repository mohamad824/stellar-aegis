// Settlement proof from the ledger (Fase 2, top5 final hardening).
// Production settlement is guard.markSettledVerified(reservationId,
// ledgerEvidence) ONLY. This module fetches evidence from Horizon
// fail-closed — timeout, 404, HTTP error, malformed JSON, truncated
// or cross-origin operation pagination all yield UNKNOWN-style
// non-proof, never a settlement — and hands the structured evidence
// to the guard, which validates it against the reservation itself.
import { HORIZON, fetchWithTimeout, HORIZON_UNAVAILABLE_LABEL } from '../horizon.mjs';
import { normalizeAssetLabel, HASH_RE } from './settlement-evidence.mjs';

export const HORIZON_URLS = { public: 'https://horizon.stellar.org', testnet: 'https://horizon-testnet.stellar.org' };

// Pure payout-vs-transaction check (kept for classifier/receipt
// callers). Strict: successful flag, positive ledger, exact
// sender/destination/asset/amount-to-the-stroop/memo, bound or
// unambiguous operation index.
export function verifySettlement(payout, tx, operations, operationIndex = null) {
  if (!tx) return { proven: false, outcome: 'not_found', hash: null };
  if (tx.successful !== true)
    return { proven: false, outcome: tx.successful === false ? 'failed_on_chain' : 'malformed_evidence',
      hash: tx.hash, ledger: tx.ledger };
  if (!Number.isInteger(tx.ledger) || tx.ledger <= 0)
    return { proven: false, outcome: 'malformed_evidence', hash: tx.hash, ledger: tx.ledger ?? null };
  if (!payout || typeof payout !== 'object' || Array.isArray(payout)
      || (operations != null && !Array.isArray(operations)))
    return { proven: false, outcome: 'malformed_evidence', hash: tx.hash, ledger: tx.ledger };
  const want = normalizeAssetLabel(payout.asset);
  const stroops = v => { const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(v ?? ''));
    return m ? BigInt(m[1]) * 10000000n + BigInt((m[2] || '').padEnd(7, '0') || '0') : null; };
  const memoType = tx.memo_type ?? (tx.memo ? 'text' : 'none');
  const memoOk = (payout.memo ?? '')
    ? memoType === 'text' && (tx.memo ?? '') === payout.memo
    : memoType === 'none' && !(tx.memo ?? '');
  const matches = memoOk ? (operations || []).map((op, index) => ({ op, index })).filter(({ op }) =>
    op && typeof op === 'object' && op.type === 'payment' && payout.sender &&
    op.to === payout.destination &&
    (op.asset_type === 'native' || (op.asset_code && op.asset_issuer)) &&
    normalizeAssetLabel(op.asset_type === 'native' ? 'XLM' : `${op.asset_code}:${op.asset_issuer}`) === want &&
    stroops(op.amount) !== null && stroops(op.amount) > 0n &&
    stroops(op.amount) === stroops(payout.amount) &&
    (op.source_account || tx.source_account) === payout.sender) : [];
  const chosen = operationIndex == null
    ? (matches.length === 1 ? matches[0] : null)
    : matches.find(m => m.index === operationIndex) || null;
  if (chosen) return { proven: true, outcome: 'proven', hash: tx.hash, ledger: tx.ledger,
    operationIndex: chosen.index, operation: chosen.op };
  return { proven: false,
    outcome: !memoOk ? 'memo_mismatch'
      : operationIndex == null && matches.length > 1 ? 'ambiguous' : 'no_matching_operation',
    matches: matches.length, hash: tx.hash, ledger: tx.ledger };
}


// Fetch structured ledger evidence for one transaction hash.
// Returns {ok:true, evidence} or {ok:false, outcome, detail} where
// outcome distinguishes not_found (404) from horizon_timeout /
// horizon_unreachable / horizon_error / partial_evidence — all
// UNKNOWN for settlement purposes: never settle, never reissue.
export async function fetchLedgerEvidence(hash, {
  network = 'public', fetchFn = fetch, timeoutMs = 8000, nowMs = Date.now(),
  maxOperationPages = 20, baseUrl = null,
} = {}) {
  // baseUrl (P1 dual-Horizon): an explicit independent Horizon origin
  // for the SAME network. https only (http allowed for loopback test
  // doubles); anything else fails closed instead of fetching evidence
  // from an arbitrary/plaintext origin. Pagination stays pinned to
  // this origin below, exactly as for the default base.
  let base = HORIZON_URLS[network];
  if (!base) return { ok: false, outcome: 'unknown_network', detail: `Unknown network ${network}.` };
  if (baseUrl != null) {
    let parsed = null;
    try { parsed = new URL(String(baseUrl)); } catch { /* rejected below */ }
    const loopback = parsed && (parsed.hostname === 'localhost'
      || parsed.hostname === '::1' || /^127\./.test(parsed.hostname));
    if (!parsed || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback))
        || parsed.username || parsed.password || parsed.search || parsed.hash)
      return { ok: false, outcome: 'invalid_horizon_base',
        detail: 'Horizon baseUrl must be an https origin (http only for loopback) without credentials/query; refusing.' };
    base = String(baseUrl).replace(/\/+$/, '');
  }
  if (!HASH_RE.test(String(hash ?? '').toLowerCase()))
    return { ok: false, outcome: 'malformed_hash', detail: 'Transaction hash must be 64 hex characters.' };
  const wantHash = String(hash).toLowerCase();
  const get = async url => {
    let res;
    try { res = await fetchWithTimeout(fetchFn, url, { timeoutMs }); }
    catch (e) {
      const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError' || e?.code === 'horizon_timeout';
      return { error: timedOut ? 'horizon_timeout' : 'horizon_unreachable',
        label: HORIZON_UNAVAILABLE_LABEL, stale: true,
        detail: timedOut ? `${HORIZON_UNAVAILABLE_LABEL}: Horizon request timed out; outcome UNKNOWN, no data substituted — never settle or reissue.`
          : `${HORIZON_UNAVAILABLE_LABEL}: Horizon unreachable; outcome UNKNOWN, no data substituted — never settle or reissue.` };
    }
    if (res.status === 404) return { error: 'not_found', detail: 'Transaction not found on Horizon.' };
    if (!res.ok) return { error: 'horizon_error', status: res.status,
      label: HORIZON_UNAVAILABLE_LABEL, stale: true,
      detail: `${HORIZON_UNAVAILABLE_LABEL}: Horizon HTTP ${res.status}; outcome UNKNOWN, no data substituted.` };
    try { return { json: await res.json() }; }
    catch { return { error: 'malformed_evidence', detail: 'Horizon returned unparsable JSON.' }; }
  };
  const txR = await get(`${base}/transactions/${wantHash}`);
  if (txR.error) return { ok: false, outcome: txR.error, status: txR.status ?? null, label: txR.label ?? null, stale: txR.stale ?? false, detail: txR.detail };
  const tx = txR.json;
  if ((tx.hash || '').toLowerCase() !== wantHash)
    return { ok: false, outcome: 'hash_mismatch',
      detail: 'Horizon returned a different hash than requested; forged/mismatched evidence rejected.' };
  // Page through ALL operations. Pagination must stay on the same
  // Horizon origin + transaction path, and the collected count must
  // equal operation_count when Horizon reports it — otherwise the
  // evidence is partial and proves nothing.
  const operations = [];
  let url = `${base}/transactions/${wantHash}/operations?limit=200&order=asc`;
  for (let page = 0; url; page++) {
    if (page >= maxOperationPages)
      return { ok: false, outcome: 'partial_evidence',
        detail: `Operation list exceeds ${maxOperationPages} pages; refusing partial evidence.` };
    const r = await get(url);
    if (r.error) return { ok: false, outcome: r.error === 'not_found' ? 'partial_evidence' : r.error,
      status: r.status ?? null, label: r.label ?? null, stale: r.stale ?? false,
      detail: `Operations fetch failed (${r.detail}) Partial evidence never settles.` };
    const records = r.json?._embedded?.records;
    if (!Array.isArray(records))
      return { ok: false, outcome: 'partial_evidence', detail: 'Operations page has no records array.' };
    operations.push(...records);
    const next = r.json?._links?.next?.href;
    if (!next || records.length < 200) break;
    let parsed;
    try { parsed = new URL(next); } catch {
      return { ok: false, outcome: 'partial_evidence', detail: 'Pagination link is not a valid URL.' }; }
    if (parsed.origin !== new URL(base).origin ||
        !parsed.pathname.startsWith(`/transactions/${wantHash}/operations`))
      return { ok: false, outcome: 'partial_evidence',
        detail: 'Pagination link leaves the Horizon origin/transaction; refusing to follow.' };
    url = next;
  }
  if (Number.isInteger(tx.operation_count) && tx.operation_count !== operations.length)
    return { ok: false, outcome: 'partial_evidence',
      detail: `Collected ${operations.length} operations but transaction reports ${tx.operation_count}; partial evidence never settles.` };
  return { ok: true, evidence: {
    network, hash: tx.hash.toLowerCase(), expectedHash: wantHash,
    ledger: tx.ledger, successful: tx.successful,
    sourceAccount: tx.source_account, memo: tx.memo ?? '',
    memoType: tx.memo_type ?? (tx.memo ? 'text' : 'none'),
    createdAt: tx.created_at ?? null, fetchedAtMs: nowMs,
    operationsComplete: true,
    operations: operations.map(op => ({ type: op.type,
      source: op.source_account ?? null, to: op.to ?? null,
      asset_type: op.asset_type, asset_code: op.asset_code,
      asset_issuer: op.asset_issuer, amount: op.amount })),
  } };
}

// Back-compat proof fetch (payout-level). Prefer fetchLedgerEvidence +
// guard.markSettledVerified for any state transition.
export async function fetchSettlementProof(payout, hash, fetchFn = fetch, opts = {}) {
  const r = await fetchLedgerEvidence(hash, { fetchFn, ...opts });
  if (!r.ok) return { proven: false, outcome: r.outcome, hash, detail: r.detail };
  const e = r.evidence;
  const tx = { hash: e.hash, successful: e.successful, ledger: e.ledger,
    source_account: e.sourceAccount, memo: e.memo, memo_type: e.memoType };
  const ops = e.operations.map(op => ({ ...op, source_account: op.source }));
  return { ...verifySettlement(payout, tx, ops, opts.operationIndex ?? null), evidence: e };
}

// Settle a reservation ONLY with ledger evidence fetched from Horizon
// and validated by the guard against the reservation record itself.
// Works with the sync DuplicateGuard and the async Postgres guard.
export async function settleWithLedgerProof(guard, reservationId, hash, {
  network = 'public', fetchFn = fetch, timeoutMs = 8000, nowMs = Date.now(),
} = {}) {
  const r = await fetchLedgerEvidence(hash, { network, fetchFn, timeoutMs, nowMs });
  if (!r.ok) return { settled: false, outcome: r.outcome, detail: r.detail };
  const result = await guard.markSettledVerified(reservationId, r.evidence, { nowMs });
  return { ...result, evidence: { network, hash: r.evidence.hash, ledger: r.evidence.ledger } };
}
export { HORIZON };

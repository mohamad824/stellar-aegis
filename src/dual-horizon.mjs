// Dual Horizon / independent ledger source verification (P1-1,
// 25 Dec 2026).
//
// Gap closed: every ledger-evidence path trusted ONE Horizon origin
// (horizon.stellar.org / horizon-testnet.stellar.org). A compromised,
// stale, or misconfigured single Horizon could present a forged or
// lagging view and settlement would act on it. The existing code
// already failed closed on timeout/404/partial evidence from that one
// source, but nothing corroborated it.
//
// This module fetches the same transaction evidence from TWO
// independent Horizon origins (distinct origins are enforced — two
// paths on one host are not independent) and requires agreement on
// every settlement-relevant field before evidence may settle:
//   hash, ledger, successful, sourceAccount, memo, memoType, and the
//   full operation list (type/source/to/asset/amount, in order).
// Outcomes, all fail-closed except exact agreement:
//   * both agree, tx present   -> { ok:true, evidence, sources }
//   * both agree, tx absent    -> not_found (agreement, still no proof)
//   * any field disagreement   -> source_disagreement, state UNKNOWN /
//     UNVERIFIED. The favourable source is NEVER picked.
//   * one source unavailable / timeout / partial while the other
//     answers -> source_unavailable, UNKNOWN: corroboration failed,
//     labelled with HORIZON_UNAVAILABLE_STALE. There is no silent
//     fallback to single-source evidence in dual mode; callers who
//     accept single-source risk must call fetchLedgerEvidence
//     explicitly and own that label.
//   * fewer than two distinct origins -> invalid_sources, no fetch.
//
// Honest limit: two Horizons still read the same Stellar ledger; this
// corroborates the *indexer view*, it is not a second consensus. A
// ledger-level proof would need SCP/ledger-header verification, which
// this module does not claim.
import { fetchLedgerEvidence, HORIZON_URLS } from './engines/settlement.mjs';
import { HORIZON_UNAVAILABLE_LABEL } from './horizon.mjs';
import { canonicalJson } from './chain.mjs';

// Live public Horizon sources used by scripts/dual-horizon-live.mjs
// (25 Dec 2026, read-only, no API key). Independence basis: distinct
// origins AND distinct operators (SDF vs LOBSTR vs Tatum), verified
// live by differing history_elder_ledger / horizon_version / ingest
// ledger in each root document — separate ingestion databases, not
// one mirror behind two hostnames. Operator attribution is by
// domain/provider documentation, not an audit of their infra; two
// Horizons still read the same ledger (indexer corroboration, not a
// second consensus). Availability/retention are the providers':
// SDF public mainnet history is truncated (~1 year), so an old hash
// may legitimately be absent there while present elsewhere — that
// surfaces as source_disagreement UNKNOWN, never a picked winner.
export const LIVE_HORIZON_SOURCES = Object.freeze({
  public: Object.freeze([
    Object.freeze({ name: 'sdf-mainnet', operator: 'Stellar Development Foundation',
      baseUrl: 'https://horizon.stellar.org' }),
    Object.freeze({ name: 'lobstr-mainnet', operator: 'LOBSTR',
      baseUrl: 'https://horizon.stellar.lobstr.co' }),
    Object.freeze({ name: 'tatum-mainnet', operator: 'Tatum',
      baseUrl: 'https://stellar-mainnet.gateway.tatum.io' }),
  ]),
  testnet: Object.freeze([
    Object.freeze({ name: 'sdf-testnet', operator: 'Stellar Development Foundation',
      baseUrl: 'https://horizon-testnet.stellar.org' }),
    Object.freeze({ name: 'tatum-testnet', operator: 'Tatum',
      baseUrl: 'https://stellar-testnet.gateway.tatum.io' }),
  ]),
});

export const DUAL_HORIZON_LABELS = Object.freeze({
  AGREE: 'DUAL_SOURCE_AGREE',
  DISAGREE: 'DUAL_SOURCE_DISAGREEMENT_UNVERIFIED',
  UNAVAILABLE: 'DUAL_SOURCE_UNAVAILABLE_UNKNOWN',
});

// Fields that must agree byte-for-byte (canonical JSON) across
// sources. fetchedAtMs/createdAt formatting may legitimately differ
// in representation and are excluded; everything that can move money
// is included.
const AGREEMENT_FIELDS = ['network', 'hash', 'ledger', 'successful',
  'sourceAccount', 'memo', 'memoType', 'operationsComplete', 'operations'];

function originOf(baseUrl) {
  try { return new URL(String(baseUrl)).origin; } catch { return null; }
}

/**
 * Validate/normalize the source list. Each source:
 * { name?, baseUrl, fetchFn? }. Returns {ok, sources} or
 * {ok:false, outcome:'invalid_sources', detail}.
 */
export function validateDualSources(sources, network = 'public') {
  if (!Array.isArray(sources) || sources.length < 2)
    return { ok: false, outcome: 'invalid_sources',
      detail: 'Dual-Horizon verification requires at least two independent sources; refusing single-source evidence in dual mode.' };
  const seen = new Map();
  const normalized = [];
  for (const [i, s] of sources.entries()) {
    const baseUrl = s?.baseUrl ?? (i === 0 ? HORIZON_URLS[network] : null);
    const origin = baseUrl ? originOf(baseUrl) : null;
    if (!origin)
      return { ok: false, outcome: 'invalid_sources',
        detail: `Source ${i} has no valid baseUrl origin; refusing.` };
    if (seen.has(origin))
      return { ok: false, outcome: 'invalid_sources',
        detail: `Sources ${seen.get(origin)} and ${i} share origin ${origin}; one host twice is not independent corroboration. Refusing.` };
    seen.set(origin, i);
    normalized.push({ name: String(s?.name || `source-${i}`),
      baseUrl: String(baseUrl).replace(/\/+$/, ''), origin,
      fetchFn: s?.fetchFn ?? null });
  }
  return { ok: true, sources: normalized };
}

/**
 * Fetch + corroborate ledger evidence for one tx hash from >=2
 * independent Horizon origins, in parallel, each with its own
 * deadline. See module header for outcome semantics.
 */
export async function fetchDualLedgerEvidence(hash, {
  network = 'public', sources, fetchFn = fetch, timeoutMs = 8000,
  nowMs = Date.now(),
} = {}) {
  const v = validateDualSources(sources, network);
  if (!v.ok) return { ok: false, state: 'UNKNOWN', verified: false, ...v };
  const results = await Promise.all(v.sources.map(async s => ({
    name: s.name, origin: s.origin,
    result: await fetchLedgerEvidence(hash, { network, baseUrl: s.baseUrl,
      fetchFn: s.fetchFn ?? fetchFn, timeoutMs, nowMs }),
  })));
  const summary = results.map(({ name, origin, result }) => ({
    name, origin, ok: result.ok,
    outcome: result.ok ? 'evidence' : result.outcome,
    ...(result.ok ? { ledger: result.evidence.ledger,
      successful: result.evidence.successful } : {}),
  }));
  const present = results.filter(r => r.result.ok);
  const absent = results.filter(r => !r.result.ok && r.result.outcome === 'not_found');
  const unavailable = results.filter(r => !r.result.ok && r.result.outcome !== 'not_found');

  // A source that cannot answer (timeout/unreachable/HTTP/partial/
  // malformed) means corroboration failed — UNKNOWN, labelled, even
  // if another source returned perfect evidence. No silent fallback.
  if (unavailable.length)
    return { ok: false, state: 'UNKNOWN', verified: false,
      outcome: 'source_unavailable', label: DUAL_HORIZON_LABELS.UNAVAILABLE,
      stale: true, sources: summary,
      detail: `${HORIZON_UNAVAILABLE_LABEL}: ${unavailable.map(r => `${r.name} (${r.result.outcome})`).join(', ')} did not corroborate; outcome UNKNOWN/UNVERIFIED, single-source evidence is not substituted. Never settle or reissue on this.` };
  // One source sees the tx, another definitively does not: the views
  // disagree (lagging/forged indexer). UNKNOWN, never pick the
  // favourable one.
  if (present.length && absent.length)
    return { ok: false, state: 'UNKNOWN', verified: false,
      outcome: 'source_disagreement', label: DUAL_HORIZON_LABELS.DISAGREE,
      sources: summary,
      detail: `Independent sources disagree on existence: ${present.map(r => r.name).join(', ')} found the transaction, ${absent.map(r => r.name).join(', ')} returned not_found. Outcome UNKNOWN/UNVERIFIED — the favourable source is never picked. Never settle or reissue on this.` };
  if (!present.length)
    return { ok: false, state: 'UNKNOWN', verified: false,
      outcome: 'not_found', label: DUAL_HORIZON_LABELS.AGREE,
      sources: summary,
      detail: 'All independent sources agree: transaction not found. Agreement on absence is not settlement proof.' };
  // All present: every settlement-relevant field must agree exactly.
  const [first, ...rest] = present;
  const pick = e => Object.fromEntries(AGREEMENT_FIELDS.map(f => [f, e[f]]));
  const reference = canonicalJson(pick(first.result.evidence));
  const dissenters = rest.filter(r =>
    canonicalJson(pick(r.result.evidence)) !== reference);
  if (dissenters.length) {
    const differing = AGREEMENT_FIELDS.filter(f => dissenters.some(r =>
      canonicalJson(r.result.evidence[f]) !== canonicalJson(first.result.evidence[f])));
    return { ok: false, state: 'UNKNOWN', verified: false,
      outcome: 'source_disagreement', label: DUAL_HORIZON_LABELS.DISAGREE,
      sources: summary, differingFields: differing,
      detail: `Independent sources disagree on ${differing.join(', ')} (${dissenters.map(r => r.name).join(', ')} vs ${first.name}). Outcome UNKNOWN/UNVERIFIED — the favourable source is never picked. Never settle or reissue on this.` };
  }
  return { ok: true, state: 'VERIFIED', verified: true,
    label: DUAL_HORIZON_LABELS.AGREE, sources: summary,
    evidence: { ...first.result.evidence,
      corroboration: { label: DUAL_HORIZON_LABELS.AGREE,
        sources: summary.map(s => ({ name: s.name, origin: s.origin })) } } };
}

/**
 * Settle a reservation ONLY on dual-source-corroborated evidence.
 * Disagreement/unavailability settles nothing and leaves the
 * reservation untouched (UNKNOWN — reconcile later, never reissue).
 */
export async function settleWithDualLedgerProof(guard, reservationId, hash, opts = {}) {
  const r = await fetchDualLedgerEvidence(hash, opts);
  if (!r.ok) return { settled: false, state: 'UNKNOWN', verified: false,
    outcome: r.outcome, label: r.label ?? null, sources: r.sources ?? [],
    detail: r.detail };
  const result = await guard.markSettledVerified(reservationId, r.evidence,
    { nowMs: opts.nowMs ?? Date.now() });
  return { ...result, verified: true, label: r.label, sources: r.sources,
    evidence: { network: r.evidence.network, hash: r.evidence.hash,
      ledger: r.evidence.ledger } };
}

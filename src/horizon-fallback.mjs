// Horizon investigation with source fallback + stale-cache honesty
// (26 Dec 2026, judge-friction fix).
//
// Single-source investigation had one failure mode judges hit: the
// primary Horizon is down/slow and the answer is a bare
// UNVERIFIED. This layer tries the independent sources for the
// network in order (SDF first, then the second operator already
// used by dual-Horizon corroboration):
//   * first source that returns ledger evidence wins, labelled
//     with WHICH source answered and that it is single-source
//     (corroboration remains fetchDualLedgerEvidence's job);
//   * a 404 from one source is not authoritative while another
//     source is untried (ingest lag is real) — all-404 is
//     not_found, still UNVERIFIED, never "failed";
//   * malformed/hash-mismatched evidence from a source is never
//     accepted and never blocks trying the next source;
//   * when every source is unavailable, a previously cached
//     evidence record may be shown ONLY as
//     { ok:false, outcome:'unverified_stale_cache', stale:true }
//     with its age — cached evidence NEVER becomes a fresh
//     verification and never authorizes resubmission.
import { fetchLedgerEvidence } from './engines/settlement.mjs';
import { LIVE_HORIZON_SOURCES } from './dual-horizon.mjs';
import { HORIZON_UNAVAILABLE_LABEL } from './horizon.mjs';

export const STALE_CACHE_LABEL = 'UNVERIFIED_STALE_CACHE';

// Bounded in-memory evidence cache. Stores only evidence that a
// live source actually returned (ok:true), keyed network+hash.
export function createEvidenceCache({ maxEntries = 128 } = {}) {
  const map = new Map();
  return {
    put(network, hash, evidence, fetchedAtMs) {
      const key = `${network}:${String(hash).toLowerCase()}`;
      if (map.size >= maxEntries && !map.has(key))
        map.delete(map.keys().next().value);
      map.set(key, { evidence, fetchedAtMs });
    },
    get(network, hash) {
      return map.get(`${network}:${String(hash).toLowerCase()}`) ?? null;
    },
    get size() { return map.size; },
  };
}

const UNAVAILABLE = new Set(['horizon_timeout', 'horizon_unreachable',
  'horizon_error', 'malformed_evidence', 'invalid_horizon_base',
  'hash_mismatch', 'partial_evidence']);

export async function fetchLedgerEvidenceWithFallback(hash, {
  network = 'testnet', fetchFn = fetch, timeoutMs = 8000,
  nowMs = Date.now(), sources = null, cache = null,
} = {}) {
  const list = sources ?? LIVE_HORIZON_SOURCES[network];
  if (!list?.length)
    return { ok: false, outcome: 'unknown_network', stale: false,
      detail: `Unknown network ${network}; no source tried, outcome UNVERIFIED.` };
  const attempts = [];
  let sawNotFound = false;
  for (const source of list) {
    const r = await fetchLedgerEvidence(hash,
      { network, fetchFn, timeoutMs, nowMs, baseUrl: source.baseUrl });
    attempts.push({ source: source.name, outcome: r.ok ? 'evidence' : r.outcome });
    if (r.ok) {
      cache?.put(network, hash, r.evidence ?? r, nowMs);
      return { ...r, source: source.name, singleSource: true,
        fallbackUsed: attempts.length > 1, attempts,
        detail: `Ledger evidence from ${source.name} (${source.operator})` +
          (attempts.length > 1 ? ' after earlier source(s) were unavailable' : '') +
          '; single-source — dual-source corroboration is fetchDualLedgerEvidence.' };
    }
    if (r.outcome === 'not_found') { sawNotFound = true; continue; }
    if (!UNAVAILABLE.has(r.outcome)) // malformed hash etc: no source can fix it
      return { ...r, attempts };
  }
  const cached = cache?.get(network, hash);
  if (cached && !sawNotFound) {
    return { ok: false, outcome: 'unverified_stale_cache', stale: true,
      label: STALE_CACHE_LABEL, attempts,
      cachedEvidence: cached.evidence,
      cacheAgeMs: Math.max(0, nowMs - cached.fetchedAtMs),
      detail: `${HORIZON_UNAVAILABLE_LABEL}: every Horizon source unavailable. ` +
        `Showing previously fetched evidence as ${STALE_CACHE_LABEL} for context ` +
        'only — it is NOT a fresh verification, the outcome stays UNVERIFIED, ' +
        'and nothing may be resent on it.' };
  }
  return { ok: false, stale: !sawNotFound, attempts,
    outcome: sawNotFound ? 'not_found' : 'horizon_unavailable',
    label: sawNotFound ? null : HORIZON_UNAVAILABLE_LABEL,
    detail: sawNotFound
      ? 'No Horizon source has this hash; outcome UNVERIFIED (may be unsubmitted or not yet visible). Do not resend on this evidence alone.'
      : `${HORIZON_UNAVAILABLE_LABEL}: every Horizon source unavailable and no cached evidence; outcome UNVERIFIED, no data substituted. Do not resend.` };
}

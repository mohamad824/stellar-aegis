// Ledger-verified settlement via Horizon, bound to a reservation.
// Settlement ONLY from Horizon evidence validated against the
// reservation record (hash, success, ledger, network, operation
// index, sender, destination, asset, amount to the stroop, memo,
// freshness, completeness). Forged / mismatched / ambiguous /
// partial / stale evidence is rejected; the reservation is left
// untouched. A bare hash proves nothing, and the test-only
// unverified settle is never called from this production path.
import { fetchLedgerEvidence, HORIZON_URLS } from './engines/settlement.mjs';
import { validateLedgerEvidence } from './engines/settlement-evidence.mjs';
export { HORIZON_URLS };
export const explorerTxUrl = (hash, network = 'testnet') =>
  `https://stellar.expert/explorer/${network === 'public' ? 'public' : 'testnet'}/tx/${hash}`;

// Fetch + validate evidence for a reservation-shaped object without
// changing state. `settled:true` here means "evidence proves it";
// apply state only via guard.markSettledVerified /
// settleReservationFromLedger, which re-validate atomically.
export async function fetchHorizonSettlement(reservation, hash, {
  network = 'testnet', fetchFn = fetch, operationIndex = null,
  timeoutMs = 8000, nowMs = Date.now(),
} = {}) {
  const r = await fetchLedgerEvidence(hash, { network, fetchFn, timeoutMs, nowMs });
  if (!r.ok) return { settled: false, outcome: r.outcome, hash, detail: r.detail };
  const record = reservation.payout ? reservation
    : { reservationId: reservation.reservationId ?? null, payout: reservation, binding: reservation.binding ?? null };
  const evidence = operationIndex == null ? r.evidence
    : { ...r.evidence, operationIndex };
  const v = validateLedgerEvidence(record, evidence, { nowMs });
  if (!v.ok) return { settled: false, outcome: v.outcome, detail: v.detail, evidence: r.evidence };
  return { settled: true, outcome: 'proven', evidence: r.evidence,
    binding: { reservationId: record.reservationId ?? null, hash: v.core.hash,
      ledger: v.core.ledger, operationIndex: v.core.operationIndex,
      sender: v.core.sender, destination: v.core.destination,
      asset: v.core.asset, amount: record.payout.amount, memo: v.core.memo,
      network, evidenceDigest: v.digest,
      explorer: explorerTxUrl(v.core.hash, network),
      horizon: `${HORIZON_URLS[network]}/transactions/${v.core.hash}` } };
}

// Apply to a guard ONLY through markSettledVerified (atomic,
// evidence-unique). Works with sync and async (Postgres) guards.
export async function settleReservationFromLedger(guard, reservation, hash, opts = {}) {
  const { network = 'testnet', fetchFn = fetch, timeoutMs = 8000, nowMs = Date.now() } = opts;
  const r = await fetchLedgerEvidence(hash, { network, fetchFn, timeoutMs, nowMs });
  if (!r.ok) return { settled: false, outcome: r.outcome, detail: r.detail };
  const applied = await guard.markSettledVerified(
    reservation.reservationId, r.evidence, { nowMs });
  return { ...applied, applied,
    binding: applied.settled || applied.outcome === 'already' ? {
      reservationId: reservation.reservationId, hash: r.evidence.hash,
      ledger: r.evidence.ledger, operationIndex: applied.operationIndex ?? null,
      network, evidenceDigest: applied.evidenceDigest ?? null,
      explorer: explorerTxUrl(r.evidence.hash, network) } : null };
}

// P0-A: ledger-verified settlement via Horizon, bound to a reservation.
// Settlement ONLY from actual Horizon tx + operations evidence matching
// hash, success, sender, destination, asset, amount, memo and (when bound)
// operation index. Forged / mismatched / ambiguous evidence is rejected;
// the reservation is left untouched. A bare hash proves nothing.
import { verifySettlement } from './engines/settlement.mjs';
export const HORIZON_URLS = { public: 'https://horizon.stellar.org', testnet: 'https://horizon-testnet.stellar.org' };
export const explorerTxUrl = (hash, network = 'testnet') =>
  `https://stellar.expert/explorer/${network === 'public' ? 'public' : 'testnet'}/tx/${hash}`;

export async function fetchHorizonSettlement(reservation, hash, { network = 'testnet', fetchFn = fetch, operationIndex = null } = {}) {
  const base = HORIZON_URLS[network];
  if (!base) return { settled: false, outcome: 'unknown_network' };
  if (!/^[0-9a-f]{64}$/i.test(hash || '')) return { settled: false, outcome: 'malformed_hash' };
  const payout = reservation.payout || reservation;
  let txRes;
  try { txRes = await fetchFn(`${base}/transactions/${hash}`); }
  catch { return { settled: false, outcome: 'horizon_unreachable', detail: 'UNKNOWN — never settle or reissue on unreachable Horizon' }; }
  if (txRes.status === 404) return { settled: false, outcome: 'not_found', hash };
  if (!txRes.ok) return { settled: false, outcome: 'horizon_error', status: txRes.status };
  const tx = await txRes.json();
  if ((tx.hash || '').toLowerCase() !== hash.toLowerCase())
    return { settled: false, outcome: 'hash_mismatch', detail: 'Horizon returned a different hash than requested (forged/mismatched evidence rejected)' };
  // Page through ALL operations (limit 200/page) so op index is exact.
  const operations = []; let url = `${base}/transactions/${hash}/operations?limit=200`;
  for (let page = 0; page < 10 && url; page++) {
    const r = await fetchFn(url);
    if (!r.ok) return { settled: false, outcome: 'operations_unavailable' };
    const j = await r.json();
    operations.push(...(j._embedded?.records || []));
    url = j._links?.next?.href && (j._embedded?.records?.length === 200) ? j._links.next.href : null;
  }
  const boundIndex = operationIndex ?? reservation.operationIndex ?? null;
  const proof = verifySettlement(payout, tx, operations, boundIndex);
  if (!proof.proven) return { settled: false, proof, outcome: proof.outcome,
    detail: 'ledger evidence does not bind to this reservation; left reserved for review' };
  return { settled: true, outcome: 'proven', proof,
    binding: { reservationId: reservation.reservationId || null, hash: tx.hash, ledger: tx.ledger,
      operationIndex: proof.operationIndex, sender: payout.sender, destination: payout.destination,
      asset: payout.asset, amount: payout.amount, memo: payout.memo ?? '', network,
      explorer: explorerTxUrl(tx.hash, network), horizon: `${base}/transactions/${tx.hash}` } };
}
// Apply to a guard ONLY on proven binding; otherwise no state change.
export async function settleReservationFromLedger(guard, reservation, hash, opts = {}) {
  const r = await fetchHorizonSettlement(reservation, hash, opts);
  if (!r.settled) return r;
  const applied = guard.markSettledUnverifiedTestOnly(reservation.reservationId, r.binding.hash);
  return { ...r, applied };
}

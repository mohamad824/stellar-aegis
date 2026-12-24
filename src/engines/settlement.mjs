// Settlement proof from the ledger (audit 24 Dec 2026).
// markSettledUnverifiedTestOnly(id, hash) alone is an operator
// assertion, not proof. A
// payout is proven settled only when a SUCCESSFUL Horizon transaction
// contains a payment operation matching sender, destination, asset and
// amount exactly. Failed tx / no matching op proves nothing.
import { HORIZON } from '../horizon.mjs';
import { normalizeAssetLabel } from './guard.mjs';

const stroops = value => {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(value ?? ''));
  return m ? BigInt(m[1]) * 10000000n + BigInt((m[2] || '').padEnd(7, '0') || '0') : null;
};
export function verifySettlement(payout, tx, operations, operationIndex = null) {
  if (!tx) return { proven: false, outcome: 'not_found', hash: null };
  if (!tx.successful) return { proven: false, outcome: 'failed_on_chain', hash: tx.hash, ledger: tx.ledger };
  const want = normalizeAssetLabel(payout.asset);
  const matches = (operations || []).map((op, index) => ({ op, index })).filter(({ op }) =>
    op.type === 'payment' &&
    payout.sender &&
    op.to === payout.destination &&
    (op.asset_type === 'native' || (op.asset_code && op.asset_issuer)) &&
    normalizeAssetLabel(op.asset_type === 'native' ? 'XLM' : `${op.asset_code}:${op.asset_issuer}`) === want &&
    stroops(op.amount) !== null && stroops(op.amount) > 0n &&
    stroops(op.amount) === stroops(payout.amount) &&
    (op.source_account || tx.source_account) === payout.sender &&
    (tx.memo ?? '') === (payout.memo ?? ''));
  const chosen = operationIndex == null
    ? (matches.length === 1 ? matches[0] : null)
    : matches.find(m => m.index === operationIndex) || null;
  if (chosen) {
    return { proven: true, outcome: 'proven', hash: tx.hash, ledger: tx.ledger,
      operationIndex: chosen.index, operation: chosen.op };
  }
  return { proven: false,
    outcome: operationIndex == null && matches.length > 1
      ? 'ambiguous' : 'no_matching_operation',
    matches: matches.length, hash: tx.hash, ledger: tx.ledger };
}

export async function fetchSettlementProof(payout, hash, fetchFn = fetch) {
  const txRes = await fetchFn(`${HORIZON}/transactions/${hash}`);
  if (!txRes.ok) return { proven: false, outcome: 'not_found', hash };
  const tx = await txRes.json();
  const opsRes = await fetchFn(`${HORIZON}/transactions/${hash}/operations?limit=200`);
  const ops = opsRes.ok ? (await opsRes.json())._embedded?.records || [] : [];
  return verifySettlement(payout, tx, ops);
}

// Settle a reservation ONLY with ledger proof fetched from Horizon.
export async function settleWithLedgerProof(guard, reservationId, payout, hash, fetchFn = fetch) {
  const proof = await fetchSettlementProof(payout, hash, fetchFn);
  if (proof.hash && proof.hash !== hash) {
    return { settled: false, proof: { ...proof, proven: false, outcome: 'hash_mismatch' },
      detail: 'Ledger evidence hash differs from expected hash; reservation left reserved.' };
  }
  if (!proof.proven) return { settled: false, proof, detail: 'Ledger does not prove this payout settled; reservation left reserved for manual review.' };
  const result = guard.markSettledUnverifiedTestOnly(reservationId, proof.hash);
  return { ...result, proof };
}

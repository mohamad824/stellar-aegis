// UNKNOWN-outcome recovery in a FRESH PROCESS (spawned by
// scripts/testnet-pilot.mjs). Reads only the operator journal
// {payout, reservationId, hash} and the Duplicate Guard file store —
// no secrets, no signing, no submission. Investigates the hash on
// Horizon testnet, confirms via SubmissionTracker only from ledger
// evidence, settles the reservation via ledger proof, then proves a
// duplicate reserve under the same idempotency key is refused.
// Usage: node scripts/testnet-pilot-recover.mjs <journal.json> <guard.json>
import { readFileSync } from 'node:fs';
import { DuplicateGuard, SubmissionTracker, classifySubmission,
  settleReservationFromLedger } from '../src/index.mjs';

const [journalPath, guardPath] = process.argv.slice(2);
if (!journalPath || !guardPath) {
  console.error('usage: testnet-pilot-recover.mjs <journal.json> <guard.json>');
  process.exit(2);
}
const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
const { payout, reservationId, hash } = journal;
const HORIZON = 'https://horizon-testnet.stellar.org';

// Restart state: outcome is UNKNOWN until ledger evidence says otherwise.
const tracker = new SubmissionTracker({ payout });
tracker.markSubmitted({ hash });
tracker.markUnknown('operator process restarted; submission response never recorded');
const unknown = classifySubmission({ submitted: true, lookup: 'error', expectedHash: hash });

// Investigate by hash — never reissue while UNKNOWN.
const txRes = await fetch(`${HORIZON}/transactions/${hash}`);
const record = txRes.ok ? await txRes.json() : null;
let operations = [];
if (record) {
  const opsRes = await fetch(`${HORIZON}/transactions/${hash}/operations?limit=200&order=asc`);
  if (opsRes.ok) operations = (await opsRes.json())?._embedded?.records || [];
}
const confirm = record
  ? tracker.confirm({ record, operations })
  : { ok: false, state: tracker.state, reason: `Horizon HTTP ${txRes.status} for hash lookup` };

// Settle the persisted reservation from ledger evidence (fresh guard
// instance over the same single-host file store).
const guard = new DuplicateGuard(guardPath);
const reservationBefore = guard.getReservation(reservationId);
const settlement = record
  ? await settleReservationFromLedger(guard, { reservationId }, hash, { network: 'testnet' })
  : { settled: false, outcome: 'not_found' };
// Duplicate delivery attempt after settlement, same idempotency key.
const duplicate = guard.reserve(payout, 'testnet-pilot-recovery-process');

console.log(JSON.stringify({
  process: 'fresh child process (no secrets, no signing, no submission)',
  unknownClassification: { state: unknown.state, safeToRetry: unknown.safeToRetry, reason: unknown.reason },
  horizonLookup: record
    ? { httpStatus: txRes.status, hash: record.hash, ledger: record.ledger,
        successful: record.successful, memo: record.memo ?? null, operations: operations.length }
    : { httpStatus: txRes.status, found: false },
  tracker: { finalState: tracker.state, confirm, audit: tracker.audit },
  reservationBefore: reservationBefore
    ? { reservationId, status: reservationBefore.status } : null,
  settlement: { settled: settlement.settled, outcome: settlement.outcome ?? null,
    hash: settlement.binding?.hash ?? settlement.hash ?? null,
    ledger: settlement.binding?.ledger ?? settlement.ledger ?? null,
    operationIndex: settlement.binding?.operationIndex ?? settlement.operationIndex ?? null },
  duplicateReserveAttempt: { reserved: duplicate.reserved, blocked: duplicate.blocked ?? null,
    detail: duplicate.detail },
}));

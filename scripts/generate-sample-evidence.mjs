#!/usr/bin/env node
// Downloadable sample receipt + evidence bundle for the verifier
// portal/CLI, built from the real testnet S1 settlement binding in
// docs/TESTNET-EVIDENCE.json (reservationId-bound). The receipt is an
// internal integrity record — NOT proof of payment; the ledger hash
// inside it is what a verifier checks independently on Horizon.
import { readFileSync, writeFileSync } from 'node:fs';
import { sealReceipt } from '../src/evidence-receipt.mjs';
import { buildEvidenceBundle, verifyEvidence } from '../src/verifier.mjs';

const evidence = JSON.parse(readFileSync(
  new URL('../docs/TESTNET-EVIDENCE.json', import.meta.url), 'utf8'));
const s1 = evidence.scenarios.find(s => s.binding?.reservationId);
if (!s1) { console.error('no reservation-bound settlement in evidence'); process.exit(1); }
const b = s1.binding;
const issuedAtMs = Date.parse(evidence.generatedAt);
const receipt = sealReceipt({
  paymentId: b.reservationId, sender: b.sender, destination: b.destination,
  asset: b.asset, amount: b.amount, memo: b.memo,
  idempotencyKey: 'testnet-s1', preflightVerdict: 'GO',
  finalGateResult: 'READY FOR HUMAN SIGNING', status: 'VERIFIED',
  transactionHash: b.hash, operationIndex: b.operationIndex,
  ledger: b.ledger, ledgerVerificationResult: 'proven',
  recoveryActions: [], reconciliationResult: 'matched',
  issuedAtMs, evidenceFetchedAtMs: issuedAtMs - 1000,
  evidenceFreshnessMs: 600000 });
const sample = { format: 'stellar-aegis/sample-receipt/v1',
  note: 'Internal integrity receipt example — NOT proof of payment. '
    + 'Verify transactionHash independently on Horizon/explorer.',
  network: 'testnet', reservationId: b.reservationId,
  horizon: b.horizon, explorer: b.explorer, receipt };
writeFileSync(new URL('../docs/sample-receipt.json', import.meta.url),
  JSON.stringify(sample, null, 2) + '\n');
const bundle = buildEvidenceBundle([receipt],
  { network: 'testnet', exportedAtMs: issuedAtMs });
writeFileSync(new URL('../docs/sample-evidence-bundle.json', import.meta.url),
  JSON.stringify(bundle, null, 2) + '\n');
const check = verifyEvidence(bundle, { nowMs: issuedAtMs + 1000,
  expectedNetwork: 'testnet', expectedHead: bundle.headDigest });
console.log('sample receipt digest', receipt.integrityDigest);
console.log('sample bundle head', bundle.headDigest, 'verify', check.status);
if (check.status !== 'VERIFIED') process.exit(1);

#!/usr/bin/env node
// Comparative validation: submission-only baseline model vs the same
// flows with the Praesidium assurance layer. SIMULATION under stated
// assumptions — not a measurement of SDP (see
// docs/COMPARATIVE-VALIDATION.md). Exit 0 only if every Praesidium
// protection held.
import { runComparativeValidation } from '../src/ecosystem.mjs';

const report = runComparativeValidation();
console.log(JSON.stringify(report, null, 2));
const s = Object.fromEntries(report.scenarios.map(x => [x.name, x]));
const held =
  s['concurrent duplicate instructions'].praesidiumReservations === 1
  && s['timeout then retry'].praesidiumRetryReserved === false
  && s['ledger mismatch'].praesidiumStatus === 'INCORRECT_DESTINATION'
  && s['receipt tampering'].praesidiumIntegrity === 'INVALID'
  && s['RPC unavailable'].praesidiumStatus === 'MISSING_EVIDENCE'
  && s['database failure'].praesidiumReserved === false
  && s['policy gate'].praesidiumDecision === 'DENY';
console.log(held
  ? 'COMPARATIVE VALIDATION PASS (simulation; baseline model stated above)'
  : 'COMPARATIVE VALIDATION FAIL');
process.exit(held ? 0 : 1);

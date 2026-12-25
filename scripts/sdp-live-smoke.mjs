#!/usr/bin/env node
// SDP live smoke: run the Praesidium SDP adapter against a REAL
// Stellar Disbursement Platform tenant. This is the only path that
// can upgrade the adapter label from "schema-verified mapping" to
// "tested against an actual SDP deployment".
//
// Usage (operator supplies their own SDP; nothing is sent anywhere
// except that SDP base URL and the Horizon URL below):
//   SDP_BASE_URL=https://sdp.example.org SDP_API_TOKEN=... \
//     node scripts/sdp-live-smoke.mjs
// Optional: SDP_TENANT, SDP_NETWORK (testnet|public, default testnet),
// SDP_HORIZON_URL (default: Horizon for SDP_NETWORK).
//
// Without SDP_BASE_URL this exits 2 with NOT RUN — it never fabricates
// a pass. Read-only: it lists payments, maps them through policy +
// idempotency + outcome classification, and verifies every SDP
// SUCCESS payment's stellar_transaction_id against Horizon ledger
// evidence (successful flag + ledger sequence). It creates no
// disbursement and submits no transaction. An SDP SUCCESS claim
// whose hash Horizon cannot confirm fails the smoke: SDP status
// alone is never settlement proof.
import { createSdpAdapter, SDP_PAYMENT_STATUSES } from '../src/ecosystem.mjs';

const base = process.env.SDP_BASE_URL;
if (!base) {
  console.log('NOT RUN: SDP_BASE_URL not set. No SDP deployment was contacted; adapter remains schema-verified mapping only, directIntegrationClaim=false.');
  process.exit(2);
}
const network = process.env.SDP_NETWORK || 'testnet';
const horizonBase = (process.env.SDP_HORIZON_URL
  || (network === 'public' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org'))
  .replace(/\/$/, '');
const token = process.env.SDP_API_TOKEN || '';
const headers = token ? { Authorization: `Bearer ${token}` } : {};
const url = new URL('/payments', base.endsWith('/') ? base : base + '/');
const res = await fetch(url, { headers });
if (!res.ok) {
  console.log(`FAIL: GET ${url} -> HTTP ${res.status}. SDP reachable but payments list not readable with supplied credentials.`);
  process.exit(1);
}
const body = await res.json();
const payments = Array.isArray(body) ? body : (body.data || body.payments || []);
const adapter = createSdpAdapter({ policy: {
  version: 'sdp-live-smoke-v2', networkAllowlist: [network],
} });
let mapped = 0, unknownStatus = 0;
const outcomes = {};
const ledgerChecks = [];
for (const p of payments) {
  const out = adapter.receiveInstruction(p, {
    tenant: process.env.SDP_TENANT, network,
  });
  if (out.instruction.destination && out.instruction.amount) mapped += 1;
  if (!SDP_PAYMENT_STATUSES.includes(p.status)) unknownStatus += 1;
  outcomes[out.sdpOutcome.outcome] = (outcomes[out.sdpOutcome.outcome] || 0) + 1;
  if (p.status === 'SUCCESS') {
    const hash = p.stellar_transaction_id || '';
    let check = { paymentId: p.id, txHash: hash || null, verified: false, ledger: null };
    if (/^[0-9a-f]{64}$/i.test(hash)) {
      try {
        const hres = await fetch(`${horizonBase}/transactions/${hash}`);
        if (hres.ok) {
          const tx = await hres.json();
          check = { ...check, verified: tx.successful === true, ledger: tx.ledger ?? null };
        }
      } catch { /* unverified stays false: fail closed below */ }
    }
    ledgerChecks.push(check);
  }
}
const ledgerVerified = ledgerChecks.filter(c => c.verified).length;
const allSuccessVerified = ledgerVerified === ledgerChecks.length;
const pass = payments.length > 0 && mapped === payments.length
  && unknownStatus === 0 && allSuccessVerified;
console.log(JSON.stringify({
  evidenceType: 'REAL_SDP_DEPLOYMENT_READ_ONLY',
  sdpBaseUrl: base, network, horizonBase,
  paymentsListed: payments.length, mapped,
  unknownStatus, outcomes,
  successPayments: ledgerChecks.length, ledgerVerified, ledgerChecks,
  directIntegrationClaim: pass,
  note: 'Read-only mapping against a live SDP tenant; every SDP SUCCESS hash verified against Horizon ledger evidence. SDP status alone is never settlement proof.',
}, null, 2));
process.exit(pass ? 0 : 1);

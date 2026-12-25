#!/usr/bin/env node
// SDP live smoke: run the Praesidium SDP adapter against a REAL
// Stellar Disbursement Platform tenant. This is the only path that
// can upgrade the adapter label from "schema-verified mapping" to
// "tested against an actual SDP deployment".
//
// Usage (operator supplies their own SDP; nothing is sent anywhere
// except that SDP base URL):
//   SDP_BASE_URL=https://sdp.example.org SDP_API_TOKEN=... \
//     node scripts/sdp-live-smoke.mjs
// Optional: SDP_TENANT, SDP_NETWORK (testnet|public, default testnet)
//
// Without SDP_BASE_URL this exits 2 with NOT RUN — it never fabricates
// a pass. Read-only: it lists payments and maps them through policy +
// idempotency + outcome classification; it creates no disbursement
// and submits no transaction.
import { createSdpAdapter, SDP_PAYMENT_STATUSES } from '../src/ecosystem.mjs';

const base = process.env.SDP_BASE_URL;
if (!base) {
  console.log('NOT RUN: SDP_BASE_URL not set. No SDP deployment was contacted; adapter remains schema-verified mapping only, directIntegrationClaim=false.');
  process.exit(2);
}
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
  version: 'sdp-live-smoke-v1', networkAllowlist: [process.env.SDP_NETWORK || 'testnet'],
} });
let mapped = 0, unknownStatus = 0;
const outcomes = {};
for (const p of payments) {
  const out = adapter.receiveInstruction(p, {
    tenant: process.env.SDP_TENANT, network: process.env.SDP_NETWORK || 'testnet',
  });
  if (out.instruction.destination && out.instruction.amount) mapped += 1;
  if (!SDP_PAYMENT_STATUSES.includes(p.status)) unknownStatus += 1;
  outcomes[out.sdpOutcome.outcome] = (outcomes[out.sdpOutcome.outcome] || 0) + 1;
}
console.log(JSON.stringify({
  evidenceType: 'REAL_SDP_DEPLOYMENT_READ_ONLY',
  sdpBaseUrl: base, paymentsListed: payments.length, mapped,
  unknownStatus, outcomes,
  directIntegrationClaim: payments.length > 0 && mapped === payments.length,
  note: 'Read-only mapping against a live SDP tenant. Settlement still requires ledger verification per payment.',
}, null, 2));
process.exit(payments.length > 0 && mapped === payments.length ? 0 : 1);

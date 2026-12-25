#!/usr/bin/env node
// SDP live smoke: run the Praesidium SDP adapter against a REAL
// Stellar Disbursement Platform tenant, read-only. Without
// SDP_BASE_URL this exits 2 NOT RUN — never a fabricated pass.
//
// Fail-closed checks (25 Dec 2026 hardening): valid recipient
// StrKey shape, positive amount with <=7 decimals, no duplicate
// payment id / external_payment_id, no conflicting status for one
// id, known SDP status, bounded fetch timeout (SDP_TIMEOUT_MS,
// default 10000), and every SDP SUCCESS hash verified against
// Horizon: transaction successful AND a payment operation matching
// destination + amount + asset. SDP status alone is never proof.
import { createSdpAdapter, SDP_PAYMENT_STATUSES } from '../src/ecosystem.mjs';

const base = process.env.SDP_BASE_URL;
if (!base) {
  console.log('NOT RUN: SDP_BASE_URL not set. No SDP deployment was contacted; directIntegrationClaim=false.');
  process.exit(2);
}
const network = process.env.SDP_NETWORK || 'testnet';
const horizonBase = (process.env.SDP_HORIZON_URL
  || (network === 'public' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org'))
  .replace(/\/$/, '');
const timeoutMs = Math.max(1, Number(process.env.SDP_TIMEOUT_MS || 10000) || 10000);
const token = process.env.SDP_API_TOKEN || '';
const headers = token ? { Authorization: `Bearer ${token}` } : {};
const get = (u, h) => fetch(u, { headers: h, signal: AbortSignal.timeout(timeoutMs) });

const fail = (problems, extra = {}) => {
  console.log(JSON.stringify({ evidenceType: 'REAL_SDP_DEPLOYMENT_READ_ONLY',
    sdpBaseUrl: base, network, horizonBase, problems,
    directIntegrationClaim: false, ...extra }, null, 2));
  process.exit(1);
};

let payments;
try {
  const url = new URL('/payments', base.endsWith('/') ? base : base + '/');
  const res = await get(url, headers);
  if (!res.ok) fail([`GET /payments -> HTTP ${res.status}`]);
  const body = await res.json();
  payments = Array.isArray(body) ? body : (body.data || body.payments || []);
} catch (e) {
  fail([`SDP request failed or timed out after ${timeoutMs}ms: ${e.name}`]);
}

const adapter = createSdpAdapter({ policy: {
  version: 'sdp-live-smoke-v3', networkAllowlist: [network],
} });
const problems = [];
const seenId = new Map(), seenExternal = new Set();
let mapped = 0, unknownStatus = 0;
const outcomes = {};
const ledgerChecks = [];
const amountOk = a => /^\d+(\.\d{1,7})?$/.test(String(a ?? ''))
  && Number(a) > 0;
const destOk = d => /^G[A-Z2-7]{55}$/.test(String(d ?? ''));
const normAmount = a => Number(a).toFixed(7);

for (const p of payments) {
  const out = adapter.receiveInstruction(p, {
    tenant: process.env.SDP_TENANT, network,
  });
  const ins = out.instruction;
  if (seenId.has(p.id)) {
    problems.push(seenId.get(p.id) !== p.status
      ? `conflicting status for payment ${p.id}: ${seenId.get(p.id)} vs ${p.status}`
      : `duplicate payment id ${p.id}`);
  } else seenId.set(p.id, p.status);
  if (p.external_payment_id) {
    if (seenExternal.has(p.external_payment_id))
      problems.push(`duplicate external_payment_id ${p.external_payment_id}`);
    seenExternal.add(p.external_payment_id);
  }
  if (!destOk(ins.destination))
    problems.push(`invalid recipient for payment ${p.id}: ${ins.destination ?? 'missing'}`);
  if (!amountOk(ins.amount))
    problems.push(`invalid amount for payment ${p.id}: ${ins.amount ?? 'missing'}`);
  if (destOk(ins.destination) && amountOk(ins.amount)) mapped += 1;
  if (!SDP_PAYMENT_STATUSES.includes(p.status)) unknownStatus += 1;
  outcomes[out.sdpOutcome.outcome] = (outcomes[out.sdpOutcome.outcome] || 0) + 1;

  if (p.status === 'SUCCESS') {
    const hash = p.stellar_transaction_id || '';
    let check = { paymentId: p.id, txHash: hash || null, verified: false,
      ledger: null, operationMatched: false };
    if (!/^[0-9a-f]{64}$/i.test(hash)) {
      problems.push(`SDP SUCCESS without valid stellar_transaction_id: ${p.id}`);
    } else {
      try {
        const hres = await get(`${horizonBase}/transactions/${hash}`);
        if (hres.ok) {
          const tx = await hres.json();
          const ores = await get(`${horizonBase}/transactions/${hash}/operations?limit=200`);
          const ops = ores.ok ? ((await ores.json())._embedded?.records || []) : [];
          const wantAsset = ins.asset === 'XLM' ? 'native' : ins.asset;
          const match = ops.some(o =>
            (o.type === 'payment' || o.type === 'create_account')
            && (o.to === ins.destination || o.account === ins.destination)
            && normAmount(o.amount ?? o.starting_balance) === normAmount(ins.amount)
            && (o.asset_type === 'native'
              ? wantAsset === 'native'
              : `${o.asset_code}:${o.asset_issuer}` === wantAsset));
          check = { ...check, ledger: tx.ledger ?? null,
            operationMatched: match,
            verified: tx.successful === true && match };
          if (!match) problems.push(
            `ledger operation mismatch for payment ${p.id} (destination/amount/asset)`);
        } else problems.push(`Horizon cannot confirm SDP SUCCESS ${p.id}: HTTP ${hres.status}`);
      } catch (e) {
        problems.push(`Horizon verification failed/timed out for ${p.id}: ${e.name}`);
      }
    }
    ledgerChecks.push(check);
  }
}
const ledgerVerified = ledgerChecks.filter(c => c.verified).length;
const pass = payments.length > 0 && mapped === payments.length
  && unknownStatus === 0 && problems.length === 0
  && ledgerVerified === ledgerChecks.length;
console.log(JSON.stringify({
  evidenceType: 'REAL_SDP_DEPLOYMENT_READ_ONLY',
  sdpBaseUrl: base, network, horizonBase,
  paymentsListed: payments.length, mapped,
  unknownStatus, outcomes, problems,
  successPayments: ledgerChecks.length, ledgerVerified, ledgerChecks,
  directIntegrationClaim: pass,
  note: 'Read-only mapping against a live SDP tenant; every SDP SUCCESS hash verified against Horizon transaction + operation evidence. SDP status alone is never settlement proof.',
}, null, 2));
process.exit(pass ? 0 : 1);

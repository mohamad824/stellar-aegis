// P3 ecosystem adapters — Stellar Praesidium
// Secure Every Payment. Recover Every Failure.
// Every adapter is an UNSIGNED handoff: Aegis never holds keys, never
// signs, never submits. Signing/submission stay in the wallet/PSP/
// facilitator the operator already trusts.
import { recoveryPlan, validatePlanSequences } from './engines/planner.mjs';
import { receipt } from './aegis.mjs';
import { validatePaymentInput } from './validate.mjs';
import { verifyReceipt } from './evidence-receipt.mjs';
import { reconcile } from './engines/reconciler.mjs';
import { verifySettlement } from './engines/settlement.mjs';
import { consumeSigningAuthorization } from './signing-gate.mjs';
import { NETWORK } from './horizon.mjs';

const SECRET_RE = /^S[A-Z2-7]{55}$/;
export function assertNoSecret(value, where = 'input') {
  if (typeof value === 'string' && SECRET_RE.test(value.trim()))
    throw new Error(`${where}: secret key refused — keys never enter Aegis`);
  return value;
}

// Stellar wallets (Freighter-style signTransaction(xdr, opts) interface).
// The wallet signs; Aegis only hands over unsigned XDR that passed the gate.
// Signing requires the LIVE one-time authorization issued by
// verifyBeforeSigning in this process, for this exact envelope, under
// the wallet's pinned network (default PUBLIC) — or, Fase 4, a signed
// authorization registered in the durable authorization registry and
// verified against a pinned authorizer key (authorizationRegistry +
// trustedAuthorizers, optionally keyStatusCheck for
// rotation/revocation), which is how a signer in another process
// consumes exactly once. A forged {ok:true}, a serialized verdict
// without durable registration, an expired/revoked authorization, an
// envelope tampered after validation, or a second signing of the
// same envelope are all refused — there is no gate bypass through
// this adapter. Consumption burns the envelope before the wallet is
// called, so a wallet failure does not reopen duplicate signing;
// rebuild with a fresh sequence/reservation.
export function walletAdapter({ signTransaction, networkPassphrase = NETWORK,
    burnRegistry = null, authorizationRegistry = null,
    trustedAuthorizers = null, keyStatusCheck = null, nowMs = null } = {}) {
  if (typeof signTransaction !== 'function') throw new Error('walletAdapter: signTransaction function required');
  if (!networkPassphrase) throw new Error('walletAdapter: networkPassphrase pin is required; refusing to default silently at sign time');
  return {
    kind: 'stellar-wallet',
    networkPassphrase,
    async signUnsigned({ xdr, gate = null, authorization = null } = {}) {
      assertNoSecret(xdr, 'xdr');
      const consumed = consumeSigningAuthorization(authorization || gate,
        { xdr, networkPassphrase, burnRegistry, authorizationRegistry,
          trustedAuthorizers, keyStatusCheck,
          ...(nowMs != null ? { nowMs: typeof nowMs === 'function' ? nowMs() : nowMs } : {}) });
      if (!consumed.ok) {
        return { signed: false, label: 'DRAFT — DO NOT SIGN',
          code: consumed.code ?? null, reason: consumed.reason };
      }
      try {
        const signedTxXdr = await signTransaction(xdr, { networkPassphrase });
        return { signed: true, signedTxXdr, submitted: false,
          authorizationDigest: consumed.digest, step: consumed.step.step,
          nonce: consumed.nonce, txFingerprint: consumed.txFingerprint,
          burnScope: consumed.burnScope,
          note: 'signed by wallet; submission is the operator/wallet step, not Aegis' };
      } catch (e) {
        return { signed: false, label: 'DRAFT — DO NOT SIGN', authorizationBurned: true,
          reason: `wallet signing failed (${e.message}); envelope authorization is burned ` +
            'fail-closed — rebuild the plan with a fresh sequence/reservation, never re-sign the same envelope' };
      }
    },
  };
}

// Soroban applications: describe an unsigned contract invocation for the
// operator signer. Aegis validates shape only; it does not build/sign/submit.
export function sorobanInvocation({ contractId, method, args = [], source }) {
  if (!/^C[A-Z2-7]{55}$/.test(contractId || '')) throw new Error('sorobanInvocation: contractId must be a C... contract address');
  if (!method || typeof method !== 'string') throw new Error('sorobanInvocation: method required');
  args.forEach((a, i) => assertNoSecret(typeof a === 'string' ? a : '', `args[${i}]`));
  return { kind: 'soroban-invocation', contractId, method, args, source: source ?? null,
    unsigned: true, custody: 'none', note: 'descriptor for operator signer; Aegis does not sign or submit' };
}

// x402 facilitators: map a payment requirement to an Aegis preflight input,
// and a facilitator settle result to a recovery lookup. No facilitator keys.
export function x402RequirementToPreflight(req = {}) {
  const payTo = req.payTo || req.destination;
  if (!payTo) throw new Error('x402: payTo/destination required');
  assertNoSecret(payTo, 'x402 payTo');
  return { destination: payTo, amount: String(req.maxAmountRequired ?? req.amount ?? ''),
    assetCode: req.assetCode || 'XLM', assetIssuer: req.assetIssuer || '',
    memo: req.memo || '', idempotencyKey: req.idempotencyKey || req.nonce || null };
}
export function x402SettleToRecovery(settle = {}) {
  const hash = settle.transaction || settle.txHash || settle.hash || null;
  if (settle.success === true || settle.status === 'success')
    return { status: 'success', hash,
      action: 'verify settlement against ledger before marking paid' };
  // Only an EXPLICIT failure is 'failed'. A missing/pending/ambiguous
  // settle result is UNKNOWN: the payment may still have landed, so it
  // must be investigated by hash, never labelled failed-and-retried.
  if (settle.success === false || /^(failed|error|rejected)$/i.test(settle.status || ''))
    return { status: 'failed', hash,
      action: 'diagnose before any retry — never blind-retry an x402 settle' };
  return { status: 'unknown', hash,
    action: 'UNKNOWN: investigate by hash, never blind-retry an x402 settle' };
}

// Payment service providers: batch rows -> payouts with stable idempotency
// keys (required for hard duplicate protection), webhook -> recovery event.
export function pspBatchToPayouts(rows = [], { sender } = {}) {
  return rows.map((r, i) => {
    const idempotencyKey = r.idempotencyKey || r.idempotency_key || r.reference || null;
    if (!idempotencyKey) throw new Error(`pspBatchToPayouts row ${i}: stable idempotency key/reference required`);
    return { sender: r.sender || sender || null, destination: r.destination || r.payTo,
      asset: r.asset || 'XLM', amount: String(r.amount), memo: r.memo || '', idempotencyKey };
  });
}
export function pspWebhookToEvent(evt = {}) {
  const type = evt.type || evt.event || 'unknown';
  return { type, hash: evt.transaction || evt.txHash || evt.hash || null,
    action: /fail|timeout|unknown/i.test(type) ? 'recover: diagnose, do not blind-retry' : 'reconcile against ledger' };
}

// MCP integration: pure JSON-RPC handler (stdio transport in bin/praesidium-mcp.mjs).
// Tools are read/decision only — no signing, no submission, no keys.
export const MCP_TOOLS = [
  { name: 'aegis_recovery_plan', description: 'Unsigned recovery plan from a diagnosis (allowlist reissue, unknown = manual review)', inputSchema: { type: 'object', required: ['diagnosis'], properties: { diagnosis: { type: 'object' }, sequences: { type: 'object' } } } },
  { name: 'aegis_validate_sequences', description: 'Final-gate sequence freshness; missing metadata fails closed UNVERIFIED', inputSchema: { type: 'object', required: ['plan', 'currentSequences'], properties: { plan: { type: 'object' }, currentSequences: { type: 'object' } } } },
  { name: 'aegis_receipt', description: 'Praesidium Verify receipt (no custody, no keys, unsigned handoff)', inputSchema: { type: 'object', properties: { expected: { type: 'array' }, onchain: { type: 'array' } } } },
  { name: 'aegis_validate_payment', description: 'Fail-closed destination/issuer/asset/amount/network-passphrase shape validation (no network read)', inputSchema: { type: 'object', required: ['destination', 'amount'], properties: { destination: { type: 'string' }, amount: { type: 'string' }, assetCode: { type: 'string' }, assetIssuer: { type: 'string' }, source: { type: 'string' }, networkPassphrase: { type: 'string' }, expectedNetwork: { type: 'string' } } } },
  { name: 'aegis_verify_receipt', description: 'Verify a sealed Praesidium Verify receipt integrity digest (tamper/replay evidence check)', inputSchema: { type: 'object', required: ['receipt'], properties: { receipt: { type: 'object' }, expectedDigest: { type: 'string' } } } },
  { name: 'aegis_reconcile', description: 'One-to-one reconciliation of expected payouts vs on-chain payments', inputSchema: { type: 'object', required: ['expected'], properties: { expected: { type: 'array' }, onchain: { type: 'array' }, claimables: { type: 'array' } } } },
  { name: 'aegis_verify_settlement', description: 'Ledger-proof settlement check: successful tx + exactly matching payment operation', inputSchema: { type: 'object', required: ['payout', 'tx'], properties: { payout: { type: 'object' }, tx: { type: 'object' }, operations: { type: 'array' }, operationIndex: { type: 'integer' } } } },
];
export function handleMcpRequest(req = {}) {
  const reply = result => ({ jsonrpc: '2.0', id: req.id ?? null, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: req.id ?? null, error: { code, message } });
  try {
    if (String(req.method || '').startsWith('notifications/')) return null;
    if (req.method === 'ping') return reply({});
    if (req.method === 'initialize') return reply({ protocolVersion: '2024-11-05', serverInfo: { name: 'stellar-praesidium', version: '0.2.0' }, capabilities: { tools: {} } });
    if (req.method === 'tools/list') return reply({ tools: MCP_TOOLS });
    if (req.method === 'tools/call') {
      const { name, arguments: a = {} } = req.params || {};
      if (/(^|[^A-Z2-7])S[A-Z2-7]{55}([^A-Z2-7]|$)/.test(JSON.stringify(a)))
        return fail(-32602, 'secret key refused — keys never enter Aegis');
      let out;
      if (name === 'aegis_recovery_plan') out = recoveryPlan(a.diagnosis, { sequences: a.sequences || {} });
      else if (name === 'aegis_validate_sequences') out = validatePlanSequences(a.plan, a.currentSequences || {});
      else if (name === 'aegis_receipt') out = receipt({ expected: a.expected || [], onchain: a.onchain || [] });
      else if (name === 'aegis_validate_payment') out = validatePaymentInput(a, { expectedNetwork: a.expectedNetwork || null });
      else if (name === 'aegis_verify_receipt') out = verifyReceipt(a.receipt, a.expectedDigest || null);
      else if (name === 'aegis_reconcile') out = reconcile(a.expected || [], a.onchain || [], a.claimables || []);
      else if (name === 'aegis_verify_settlement') out = verifySettlement(a.payout, a.tx, a.operations || [], a.operationIndex ?? null);
      else return fail(-32602, `unknown tool ${name}`);
      return reply({ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out });
    }
    return fail(-32601, `unknown method ${req.method}`);
  } catch (e) { return fail(-32000, String(e?.message || e)); }
}

// Machine Payments Protocol (MPP) adapter mapping only: an MPP payment
// challenge becomes a Praesidium preflight input and an MPP receipt
// becomes a recovery/reconciliation lookup. Praesidium does not speak
// MPP on the wire and never holds facilitator keys; compatibility is
// at the assurance layer, labelled as such.
export function mppChallengeToPreflight(ch = {}) {
  const payTo = ch.payTo || ch.recipient || ch.destination;
  if (!payTo) throw new Error('mpp: payTo/recipient required');
  assertNoSecret(payTo, 'mpp payTo');
  return { destination: payTo, amount: String(ch.amount ?? ''),
    assetCode: ch.assetCode || ch.currency || 'XLM',
    assetIssuer: ch.assetIssuer || ch.issuer || '',
    memo: ch.memo || ch.reference || '',
    idempotencyKey: ch.idempotencyKey || ch.challengeId || ch.nonce || null,
    // NOT `source`: validatePaymentInput reads `source` as the sender
    // account, so an adapter label there fails closed as an invalid
    // address (found by the MPP E2E composition test, 25 Dec 2026).
    adapterSource: 'mpp-challenge-adapter' };
}
export function mppReceiptToRecovery(receipt = {}) {
  const hash = receipt.transaction || receipt.txHash || receipt.hash || null;
  if (receipt.status === 'success' || receipt.success)
    return { status: 'success', hash, action: 'verify settlement against ledger before marking paid' };
  if (/^(failed|error|rejected)$/i.test(receipt.status || ''))
    return { status: 'failed', hash,
      action: 'diagnose before any retry — never blind-retry an MPP payment' };
  return { status: 'unknown', hash,
    action: 'UNKNOWN: investigate by hash, never blind-retry an MPP payment' };
}

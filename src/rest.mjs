// Minimal REST API — decision/read surface only.
//
//   GET  /health                 liveness + honest scope
//   POST /v1/validate            shape validation + GateCheck preflight
//   POST /v1/reserve             Duplicate Guard reservation for a plan
//   POST /v1/gate                final gate (verifyBeforeSigning)
//   POST /v1/recover             diagnosis → unsigned recovery plan
//   POST /v1/reconcile           expected vs on-chain, one-to-one
//   POST /v1/receipt/verify      Aegis Verify receipt integrity check
//   POST /v1/settlement/verify   ledger-proof settlement check
//
// There is deliberately NO sign/submit endpoint: Aegis never holds
// keys, never signs, never submits. Secret-shaped values anywhere in
// a request body are refused. Bodies are size-capped; an optional
// bearer token (opts.apiKey) gates every route except /health — that
// is a minimal shared-secret check, not production auth (no users,
// no scopes, no rate limiting: put a real gateway in front).
import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { preflight, MODULES, TAGLINE } from './aegis.mjs';
import { validatePaymentInput } from './validate.mjs';
import { DuplicateGuard, MemoryGuardStore, reservePlan } from './engines/guard.mjs';
import { recoveryPlan, verifyBeforeSigning } from './engines/planner.mjs';
import { diagnoseTx } from './engines/root-cause.mjs';
import { reconcile } from './engines/reconciler.mjs';
import { verifyReceipt } from './evidence-receipt.mjs';
import { verifySettlement } from './engines/settlement.mjs';
import { assertNoSecret } from './integrations.mjs';

export const REST_ROUTES = Object.freeze([
  'GET /health', 'POST /v1/validate', 'POST /v1/reserve', 'POST /v1/gate',
  'POST /v1/recover', 'POST /v1/reconcile', 'POST /v1/receipt/verify',
  'POST /v1/settlement/verify',
]);

function assertNoSecretDeep(value, path = 'body', depth = 0) {
  if (depth > 12) throw new Error(`${path}: nesting too deep`);
  if (typeof value === 'string') { assertNoSecret(value, path); return; }
  if (Array.isArray(value)) value.forEach((v, i) => assertNoSecretDeep(v, `${path}[${i}]`, depth + 1));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) assertNoSecretDeep(v, `${path}.${k}`, depth + 1);
  }
}

// Pure-ish request handler (method, path, body, headers) →
// {status, body}; the HTTP server below is a thin shell over it, so
// the surface is testable without sockets.
function bearerMatches(auth, apiKey) {
  const a = createHash('sha256').update(String(auth)).digest();
  const b = createHash('sha256').update(`Bearer ${apiKey}`).digest();
  return timingSafeEqual(a, b);
}
export function createRestHandler({ guard, provider, apiKey = null } = {}) {
  const g = guard || new DuplicateGuard(new MemoryGuardStore());
  return async function handleRestRequest({ method, path, body = {}, headers = {} } = {}) {
    const route = `${method} ${path}`;
    const reply = (status, payload) => ({ status, body: payload });
    try {
      if (route === 'GET /health') {
        return reply(200, { ok: true, product: 'Stellar Aegis', tagline: TAGLINE,
          modules: MODULES, routes: REST_ROUTES,
          custody: 'none', keys: 'never enter Aegis',
          execution: 'none — unsigned XDR, human signer outside Aegis; no sign/submit endpoint exists' });
      }
      if (apiKey) {
        const auth = headers.authorization || headers.Authorization || '';
        if (!bearerMatches(auth, apiKey)) return reply(401, { ok: false, error: 'unauthorized' });
      }
      if (!REST_ROUTES.includes(route)) {
        const knownPath = REST_ROUTES.some(r => r.endsWith(` ${path}`));
        return reply(knownPath ? 405 : 404,
          { ok: false, error: knownPath ? `method not allowed: ${route}` : `unknown route: ${route}`,
            routes: REST_ROUTES });
      }
      assertNoSecretDeep(body);
      switch (route) {
        case 'POST /v1/validate': {
          const shape = validatePaymentInput(body, {
            expectedNetwork: body.expectedNetwork || null,
            allowCustomPassphrase: body.allowCustomPassphrase === true });
          if (!shape.ok) return reply(400, { ok: false, stage: 'validate', errors: shape.errors });
          if (body.shapeOnly) return reply(200, { ok: true, stage: 'validate', shape });
          const pf = await preflight(body, { provider });
          return reply(200, { ok: true, ...pf });
        }
        case 'POST /v1/reserve': {
          if (!body.plan || !Array.isArray(body.plan.steps)) {
            return reply(400, { ok: false, error: 'plan with steps[] is required' });
          }
          const r = reservePlan(body.plan, g, body.reservedBy || 'operator',
            { confirmSimilar: body.confirmSimilar === true,
              confirmedBy: body.confirmedBy || null });
          return reply(r.reserved ? 200 : 409, { ok: r.reserved, ...r });
        }
        case 'POST /v1/gate': {
          if (!body.plan || !Array.isArray(body.plan.steps)) {
            return reply(400, { ok: false, error: 'plan with steps[] is required' });
          }
          const gate = verifyBeforeSigning(body.plan, { guard: g,
            reservationIds: body.reservationIds || [],
            currentSequences: body.currentSequences || {},
            states: body.states || {}, onchainSettled: body.onchainSettled || [],
            confirmations: body.confirmations || [],
            ...(body.expectedNetworkPassphrase
              ? { expectedNetworkPassphrase: body.expectedNetworkPassphrase } : {}),
            ...(body.maxFeePerOpStroops
              ? { maxFeePerOpStroops: body.maxFeePerOpStroops } : {}) });
          return reply(200, { ok: gate.ok,
            label: gate.ok ? 'READY FOR HUMAN SIGNING' : 'DRAFT — DO NOT SIGN', gate });
        }
        case 'POST /v1/recover': {
          const diagnosis = body.diagnosis
            || (body.record ? diagnoseTx(body.record) : null);
          if (!diagnosis) {
            return reply(400, { ok: false,
              error: 'diagnosis or record (Horizon tx record) is required; hash-only recovery needs a Horizon read — use the SDK/CLI' });
          }
          const plan = recoveryPlan(diagnosis, { sequences: body.sequences || {} });
          return reply(200, { ok: true, diagnosis, plan });
        }
        case 'POST /v1/reconcile': {
          if (!Array.isArray(body.expected)) {
            return reply(400, { ok: false, error: 'expected[] is required' });
          }
          return reply(200, { ok: true,
            ...reconcile(body.expected, body.onchain || [], body.claimables || []) });
        }
        case 'POST /v1/receipt/verify': {
          if (!body.receipt) return reply(400, { ok: false, error: 'receipt is required' });
          const v = verifyReceipt(body.receipt, body.expectedDigest || null);
          return reply(v.ok ? 200 : 422, { ...v });
        }
        case 'POST /v1/settlement/verify': {
          if (!body.payout || !body.tx) {
            return reply(400, { ok: false, error: 'payout and tx are required' });
          }
          const v = verifySettlement(body.payout, body.tx, body.operations || [],
            body.operationIndex ?? null);
          return reply(200, { ok: v.proven, ...v });
        }
        default:
          return reply(404, { ok: false, error: `unknown route: ${route}` });
      }
    } catch (e) {
      // Never echo exception text to the client: internal messages can
      // carry stack traces, file paths, or provider detail
      // (CodeQL js/stack-trace-exposure). The two client-caused
      // refusals get fixed strings; everything else is a generic 500.
      const message = String(e?.message || e);
      if (/secret key refused/.test(message)) {
        return reply(400, { ok: false,
          error: 'secret key refused — keys never enter Aegis' });
      }
      if (/nesting too deep/.test(message)) {
        return reply(400, { ok: false, error: 'request body nesting too deep' });
      }
      return reply(500, { ok: false, error: 'internal error' });
    }
  };
}

export function createAegisServer(opts = {}) {
  const handle = createRestHandler(opts);
  const maxBodyBytes = opts.maxBodyBytes ?? 1024 * 1024;
  const server = createServer(async (req, res) => {
    const send = (status, payload) => {
      const text = JSON.stringify(payload);
      res.writeHead(status, { 'content-type': 'application/json',
        'content-length': Buffer.byteLength(text) });
      res.end(text);
    };
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > maxBodyBytes) {
          return send(413, { ok: false, error: `body exceeds ${maxBodyBytes} bytes` });
        }
      }
      let body = {};
      if (raw.trim()) {
        try { body = JSON.parse(raw); }
        catch { return send(400, { ok: false, error: 'body must be valid JSON' }); }
      }
      const { status, body: payload } = await handle(
        { method: req.method, path, body, headers: req.headers });
      send(status, payload);
    } catch {
      // Generic on purpose — see handler catch: no exception text,
      // stack trace, or path ever reaches the client.
      send(500, { ok: false, error: 'internal error' });
    }
  });
  return server;
}

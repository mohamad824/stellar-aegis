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
// Negative-auth contract (fail closed at construction, never at
// request time by accident):
//  * apiKey omitted/null  -> auth explicitly off (documented, /health
//    and every route open; put a gateway in front).
//  * apiKey present       -> must be a non-empty string. An empty
//    string, whitespace, a number, or an object THROWS here instead
//    of silently disabling auth (empty string is falsy) or being
//    coerced into a guessable token.
//  * Authorization header -> exactly `Bearer <token>` (scheme is
//    case-insensitive per RFC 9110, one space, token byte-exact).
//    Missing, array-valued (duplicated header), non-string, wrong
//    scheme, extra whitespace, or a token in the query/body all fail.
//    Comparison hashes both sides first, so timingSafeEqual never
//    leaks token length and never throws on length mismatch.
export function validateApiKey(apiKey) {
  if (apiKey === null || apiKey === undefined) return null;
  if (typeof apiKey !== 'string' || apiKey.trim().length === 0
      || apiKey !== apiKey.trim())
    throw new TypeError(
      'apiKey must be a non-empty string when provided; refusing to '
      + 'start with auth silently disabled or coerced');
  return apiKey;
}
// Exposure guard (independent adversarial finding, 25 Dec 2026):
// the CLI defaults to loopback, but HOST=0.0.0.0 without an API key
// previously started an unauthenticated state-changing REST surface
// while logging "local use only". Non-loopback binds now refuse to
// start without a valid apiKey. Loopback = 127.0.0.0/8, ::1,
// localhost. Anything else (0.0.0.0, ::, LAN/public hostnames) is
// exposed and requires auth.
export function assertRestExposure(host, apiKey) {
  const key = validateApiKey(apiKey ?? null);
  const h = String(host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const loopback = h === 'localhost' || h === '::1'
    || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
  if (!loopback && !key)
    throw new TypeError(
      `refusing to bind REST to non-loopback host "${host}" without `
      + 'an API key (set AEGIS_API_KEY); unauthenticated exposure of '
      + 'state-changing routes is never a silent default');
  return { host: h, loopback, authenticated: key !== null };
}
function bearerMatches(auth, apiKey) {
  if (typeof auth !== 'string') return false;
  const m = /^Bearer ([^ ](?:.*[^ ])?)$/i.exec(auth);
  const presented = m ? m[1] : '';
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(apiKey).digest();
  return m !== null && timingSafeEqual(a, b);
}
export function createRestHandler({ guard, provider, apiKey = null } = {}) {
  apiKey = validateApiKey(apiKey);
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
        const hdrs = headers && typeof headers === 'object' ? headers : {};
        const auth = hdrs.authorization ?? hdrs.Authorization ?? '';
        if (!bearerMatches(auth, apiKey))
          return reply(401, { ok: false, code: 'UNAUTHORIZED',
            error: 'unauthorized' });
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
  const apiKey = validateApiKey(opts.apiKey ?? null);
  const handle = createRestHandler(opts);
  const maxBodyBytes = opts.maxBodyBytes ?? 1024 * 1024;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0)
    throw new TypeError('maxBodyBytes must be a positive integer');
  const server = createServer(async (req, res) => {
    const send = (status, payload) => {
      const text = JSON.stringify(payload);
      res.writeHead(status, { 'content-type': 'application/json',
        'content-length': Buffer.byteLength(text),
        ...(status === 401
          ? { 'www-authenticate': 'Bearer realm="stellar-aegis"' } : {}) });
      res.end(text);
    };
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      // Authenticate before reading/parsing the body: an unauthenticated
      // caller gets 401 regardless of body size or JSON validity, and
      // cannot make the server buffer/parse attacker bytes first.
      // (/health stays open by design; the handler re-checks auth.)
      if (apiKey && !(req.method === 'GET' && path === '/health')
          && !bearerMatches(req.headers.authorization, apiKey)) {
        req.resume();
        return send(401, { ok: false, code: 'UNAUTHORIZED',
          error: 'unauthorized' });
      }
      let raw = '';
      let rawBytes = 0;
      for await (const chunk of req) {
        rawBytes += chunk.length; // bytes, not UTF-16 code units
        if (rawBytes > maxBodyBytes) {
          return send(413, { ok: false, error: `body exceeds ${maxBodyBytes} bytes` });
        }
        raw += chunk;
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

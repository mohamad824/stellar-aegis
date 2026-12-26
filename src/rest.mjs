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
// no scopes).
//
// P1-3 tenant isolation (25 Dec 2026): opts.tenants =
// { tenantId: { apiKey, guard?, rateLimit? } } gives each tenant its
// own bearer key, its OWN Duplicate Guard state (reservations of one
// tenant are invisible/unusable to another), and its own rate-limit
// bucket (429 scope:'tenant'). Tenant identity is derived ONLY from
// the presented key — a client-supplied X-Tenant-Id that disagrees
// with the authenticated tenant is refused 403, never honoured.
// Duplicate keys across tenants, a shared guard with tenants, or
// apiKey+tenants together throw at construction (ambiguous identity
// or shared state would silently break isolation). Per-IP limiting
// in the server remains as an outer layer.
//
// P1-4 idempotency enforcement: POST /v1/reserve is the only
// state-changing route, and it now REQUIRES an Idempotency-Key
// header (400 IDEMPOTENCY_KEY_REQUIRED without one, fail-closed).
// Same key + same payload (per tenant identity) replays the stored
// response with idempotentReplay:true and no second reservation;
// same key + different payload is 409 IDEMPOTENCY_CONFLICT. Records
// are in-memory with TTL (opts.idempotency {ttlMs, maxEntries};
// explicit `idempotency: false` is the documented opt-out for
// loopback-only development). Read/decision routes do not mutate
// state and do not require a key.
// Built-in per-IP rate limiting + security headers + timeouts below.
import { createServer } from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { canonicalJson } from './chain.mjs';
import { createStructuredLogger } from './observability.mjs';
import { preflight, MODULES, TAGLINE } from './aegis.mjs';
import { validatePaymentInput } from './validate.mjs';
import { DuplicateGuard, MemoryGuardStore, reservePlan, reservePlanAsync } from './engines/guard.mjs';
import { recoveryPlan, verifyBeforeSigning, verifyBeforeSigningAsync } from './engines/planner.mjs';
import { diagnoseTx } from './engines/root-cause.mjs';
import { reconcile } from './engines/reconciler.mjs';
import { verifyReceipt } from './evidence-receipt.mjs';
import { verifySettlement } from './engines/settlement.mjs';
import { assertNoSecret } from './integrations.mjs';
import { assertProductionDeployment } from './deployment-mode.mjs';
import { capabilityOf, isBrandedPersistent, isBrandedAsync,
  isPostgresShared } from './capability.mjs';

export const REST_ROUTES = Object.freeze([
  'GET /health', 'GET /v1/payments', 'POST /v1/validate', 'POST /v1/reserve', 'POST /v1/gate',
  'POST /v1/recover', 'POST /v1/reconcile', 'POST /v1/receipt/verify',
  'POST /v1/settlement/verify',
]);

const HANDLER_OPTIONS = new Set(['guard', 'provider', 'apiKey',
  'tenants', 'tenantRateLimit', 'idempotency', 'nowMs',
  'deploymentMode', 'env', 'production', 'rateLimit']);
const SERVER_OPTIONS = new Set([...HANDLER_OPTIONS, 'corsOrigins',
  'maxBodyBytes', 'logger', 'requestTimeoutMs', 'headersTimeoutMs']);
function assertKnownOptions(opts, allowed, where) {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts))
    throw new TypeError(`${where} options must be an object`);
  for (const k of Object.keys(opts))
    if (!allowed.has(k))
      throw new TypeError(
        `unknown ${where} option "${k}" (refusing: a misspelled `
        + 'security option must never be silently ignored)');
}
/** Production REST gate (hardening 9/10): in production the handler
 *  itself (not only the HTTP server wrapper) refuses to start
 *  without authentication, a branded persistent (durable) guard,
 *  idempotency enforcement, and active rate limiting. A memory
 *  guard — including SQLite ':memory:' — is not durable/shared and
 *  never satisfies this gate, whatever the caller labels it. */
function assertProductionRestGate({ production, deploymentMode, env,
    apiKey, tenantMap, guard, idempotency, tenantRateLimit, rateLimit }) {
  const declared = production === true;
  if (production != null && typeof production !== 'boolean')
    throw new TypeError('production option must be a boolean when provided');
  const gate = assertProductionDeployment({
    deploymentMode: deploymentMode ?? null,
    env: declared
      ? { ...(env ?? process.env), PRAESIDIUM_PRODUCTION: '1' }
      : (env ?? process.env) });
  if (!gate.production) return gate;
  const refuse = why => {
    const e = new TypeError(`refusing production REST startup: ${why}`);
    e.code = 'PRODUCTION_REST_GATE';
    throw e;
  };
  if (!apiKey && !tenantMap)
    refuse('authentication is mandatory (apiKey or tenants); an unauthenticated state-changing surface is never a production default');
  // Production/multi-operator (26 Dec 2026): PostgreSQL-shared
  // guard is mandatory. File/SQLite guards are one-host only and
  // cannot arbitrate duplicate reservations across operator hosts;
  // memory/':memory:' are not durable at all. Shared PostgreSQL is
  // not proof of production HA (no orchestrator/failover claim).
  const guardOk = g => isPostgresShared(g)
    && typeof g.reserve === 'function';
  if (tenantMap) {
    for (const t of tenantMap.values()) {
      if (!guardOk(t.guard))
        refuse(`tenant ${t.id} guard must be a PostgreSQL-shared guard (AsyncDuplicateGuard over PostgresGuardStore, shared across hosts using the same PostgreSQL database; file/SQLite/memory guards are one-host or non-durable and refused in production)`);
      if (t.rateLimit === false)
        refuse(`tenant ${t.id} rate limit must be active in production`);
    }
  } else if (!guardOk(guard)) {
    refuse('guard must be a PostgreSQL-shared guard (AsyncDuplicateGuard over PostgresGuardStore, shared across hosts using the same PostgreSQL database; file/SQLite/memory guards are one-host or non-durable and refused in production)');
  }
  if (idempotency === false)
    refuse('idempotency enforcement must be active in production (idempotency:false is loopback-development only)');
  if (tenantRateLimit === false || rateLimit === false)
    refuse('rate limiting must be active in production');
  return gate;
}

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
export function assertRestExposure(host, apiKey, tenants = null) {
  const key = validateApiKey(apiKey ?? null);
  const tenantMap = tenants == null ? null : validateTenants(tenants);
  const h = String(host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const loopback = h === 'localhost' || h === '::1'
    || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
  if (!loopback && !key && !tenantMap)
    throw new TypeError(
      `refusing to bind REST to non-loopback host "${host}" without `
      + 'an API key (set PRAESIDIUM_API_KEY (legacy AEGIS_API_KEY accepted)); unauthenticated exposure of '
      + 'state-changing routes is never a silent default');
  return { host: h, loopback,
    authenticated: key !== null || tenantMap !== null,
    tenants: tenantMap ? [...tenantMap.keys()] : [] };
}

function validateRateLimit(rl, where) {
  if (rl === false) return false;
  if (rl && typeof rl === 'object')
    for (const k of Object.keys(rl))
      if (!['max', 'windowMs'].includes(k))
        throw new TypeError(`${where} rateLimit unknown option "${k}"`);
  if (!rl || typeof rl !== 'object'
      || !Number.isSafeInteger(rl.max) || rl.max <= 0
      || !Number.isSafeInteger(rl.windowMs) || rl.windowMs <= 0)
    throw new TypeError(`${where} rateLimit must be false or {max, windowMs} positive integers`);
  return { max: rl.max, windowMs: rl.windowMs };
}

/**
 * Validate tenant config (P1-3). Accepts a map
 * {id: {apiKey, guard?, rateLimit?}} or an array of {id, ...}.
 * Returns a Map id -> {id, apiKey, guard|null, rateLimit|undefined}.
 * Throws fail-closed on: empty config, malformed/duplicate id,
 * invalid key, or the same key bound to two tenants (identity would
 * be ambiguous — a request could not be attributed to one tenant).
 */
export function validateTenants(tenants) {
  const entries = Array.isArray(tenants)
    ? tenants.map(t => [t?.id, t])
    : tenants && typeof tenants === 'object' ? Object.entries(tenants)
    : null;
  if (!entries || entries.length === 0)
    throw new TypeError('tenants must be a non-empty map or array of {id, apiKey}');
  const map = new Map();
  const keyOwner = new Map();
  for (const [id, cfg] of entries) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(id))
      throw new TypeError(`tenant id must match [A-Za-z0-9._-]{1,64}: ${String(id)}`);
    if (map.has(id)) throw new TypeError(`duplicate tenant id: ${id}`);
    if (!cfg || typeof cfg !== 'object')
      throw new TypeError(`tenant ${id}: config object with apiKey is required`);
    for (const k of Object.keys(cfg))
      if (!['id', 'apiKey', 'guard', 'rateLimit'].includes(k))
        throw new TypeError(`tenant ${id}: unknown option "${k}"`);
    const apiKey = validateApiKey(cfg.apiKey ?? null);
    if (!apiKey)
      throw new TypeError(`tenant ${id}: apiKey is required (tenants are always authenticated, fail-closed)`);
    if (keyOwner.has(apiKey))
      throw new TypeError(`tenants ${keyOwner.get(apiKey)} and ${id} share one API key; tenant identity would be ambiguous, refusing`);
    keyOwner.set(apiKey, id);
    map.set(id, { id, apiKey, guard: cfg.guard ?? null,
      rateLimit: cfg.rateLimit === undefined ? undefined
        : validateRateLimit(cfg.rateLimit, `tenant ${id}`) });
  }
  return map;
}
function bearerMatches(auth, apiKey) {
  if (typeof auth !== 'string') return false;
  const m = /^Bearer ([^ ](?:.*[^ ])?)$/i.exec(auth);
  const presented = m ? m[1] : '';
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(apiKey).digest();
  return m !== null && timingSafeEqual(a, b);
}
const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isObjectArray = v => Array.isArray(v) && v.every(isPlainObject);
const planShapeOk = plan => isPlainObject(plan) && Array.isArray(plan.steps)
  && plan.steps.every(s => isPlainObject(s)
    && (s.payments == null || isObjectArray(s.payments)));

const headerOf = (headers, name) => {
  if (!headers || typeof headers !== 'object') return undefined;
  for (const [k, v] of Object.entries(headers))
    if (k.toLowerCase() === name) return v;
  return undefined;
};

export function createRestHandler(opts = {}) {
  assertKnownOptions(opts, HANDLER_OPTIONS, 'createRestHandler');
  let { guard, provider, apiKey = null,
    tenants = null, tenantRateLimit = { max: 120, windowMs: 10000 },
    idempotency = {}, nowMs = () => Date.now(),
    deploymentMode = null, env = undefined, production = null,
    rateLimit = undefined } = opts;
  if (typeof nowMs !== 'function')
    throw new TypeError('nowMs must be a function returning epoch milliseconds');
  if (idempotency !== false && idempotency != null
      && typeof idempotency === 'object')
    for (const k of Object.keys(idempotency))
      if (!['ttlMs', 'maxEntries'].includes(k))
        throw new TypeError(`idempotency unknown option "${k}"`);
  apiKey = validateApiKey(apiKey);
  const tenantMap = tenants == null ? null : validateTenants(tenants);
  if (tenantMap && apiKey)
    throw new TypeError('apiKey and tenants are mutually exclusive; ambiguous identity refused');
  if (tenantMap && guard)
    throw new TypeError('a shared guard with tenants would break tenant isolation; give each tenant its own guard (or none)');
  const defaultTenantLimit = tenantRateLimit === false ? false
    : validateRateLimit(tenantRateLimit, 'tenant');
  if (rateLimit !== undefined && rateLimit !== false)
    validateRateLimit(rateLimit, 'server');
  assertProductionRestGate({ production, deploymentMode, env,
    apiKey, tenantMap, guard, idempotency,
    tenantRateLimit: defaultTenantLimit, rateLimit });
  // Each tenant gets isolated guard state unless the operator injects
  // a per-tenant guard explicitly.
  if (tenantMap) for (const t of tenantMap.values())
    t.guard = t.guard || new DuplicateGuard(new MemoryGuardStore());
  const sharedGuard = guard || new DuplicateGuard(new MemoryGuardStore());
  const tenantHits = new Map(); // tenantId -> [timestamps]
  // Idempotency records (P1-4): scope -> {digest, status, body, expiresAtMs}
  const idemEnabled = idempotency !== false;
  const idemTtlMs = idempotency?.ttlMs ?? 24 * 60 * 60 * 1000;
  const idemMax = idempotency?.maxEntries ?? 10000;
  if (idemEnabled && (!Number.isSafeInteger(idemTtlMs) || idemTtlMs <= 0
      || !Number.isSafeInteger(idemMax) || idemMax <= 0))
    throw new TypeError('idempotency must be false or {ttlMs, maxEntries} positive integers');
  const idemStore = new Map();
  const doReserve = async (body, g) => {
    if (!planShapeOk(body.plan))
      return { status: 400, body: { ok: false, error: 'plan with steps[] of step objects (payments[] of payout objects) is required' } };
    const opts = { confirmSimilar: body.confirmSimilar === true,
      confirmedBy: body.confirmedBy || null };
    const r = isBrandedAsync(g)
      ? await reservePlanAsync(body.plan, g, body.reservedBy || 'operator', opts)
      : reservePlan(body.plan, g, body.reservedBy || 'operator', opts);
    return { status: r.reserved ? 200 : 409, body: { ok: r.reserved, ...r } };
  };
  return async function handleRestRequest({ method, path, body = {}, headers = {} } = {}) {
    const route = `${method} ${path}`;
    const reply = (status, payload) => ({ status, body: payload });
    try {
      if (route === 'GET /health') {
        return reply(200, { ok: true, product: 'Stellar Praesidium', tagline: TAGLINE,
          modules: MODULES, routes: REST_ROUTES,
          custody: 'none', keys: 'never enter Aegis',
          guardCapability: tenantMap ? 'per-tenant'
            : (capabilityOf(sharedGuard)?.scope ?? 'unbranded'),
          execution: 'none — unsigned XDR, human signer outside Aegis; no sign/submit endpoint exists' });
      }
      // --- authentication + tenant resolution (fail-closed) ---
      let identity = 'open'; // loopback/no-auth documented mode
      let tenant = null;
      const auth = headerOf(headers, 'authorization') ?? '';
      if (tenantMap) {
        // Compare against every tenant key (no early exit on match
        // position); keys are unique per tenant by construction.
        for (const t of tenantMap.values())
          if (bearerMatches(auth, t.apiKey)) tenant = t;
        if (!tenant)
          return reply(401, { ok: false, code: 'UNAUTHORIZED',
            error: 'unauthorized' });
        identity = `tenant:${tenant.id}`;
        const claimed = headerOf(headers, 'x-tenant-id');
        if (claimed !== undefined && claimed !== tenant.id)
          return reply(403, { ok: false, code: 'TENANT_MISMATCH',
            error: 'X-Tenant-Id does not match the authenticated tenant; tenant identity comes from the API key only' });
      } else if (apiKey) {
        if (!bearerMatches(auth, apiKey))
          return reply(401, { ok: false, code: 'UNAUTHORIZED',
            error: 'unauthorized' });
        identity = 'api-key';
      }
      const g = tenant ? tenant.guard : sharedGuard;
      // --- per-tenant rate limit (P1-3): one tenant's burst never
      // consumes another tenant's bucket. 429 is labelled. ---
      if (tenant) {
        const limit = tenant.rateLimit === undefined
          ? defaultTenantLimit : tenant.rateLimit;
        if (limit !== false) {
          const now = nowMs();
          const hits = (tenantHits.get(tenant.id) ?? [])
            .filter(t => now - t < limit.windowMs);
          hits.push(now);
          tenantHits.set(tenant.id, hits);
          if (hits.length > limit.max)
            return reply(429, { ok: false, code: 'RATE_LIMITED',
              scope: 'tenant', tenant: tenant.id,
              label: 'TENANT_RATE_LIMITED',
              retryAfterMs: Math.max(1, limit.windowMs - (now - hits[0])),
              error: 'tenant rate limit exceeded' });
        }
      }
      if (!REST_ROUTES.includes(route)) {
        const knownPath = REST_ROUTES.some(r => r.endsWith(` ${path}`));
        return reply(knownPath ? 405 : 404,
          { ok: false, error: knownPath ? `method not allowed: ${route}` : `unknown route: ${route}`,
            routes: REST_ROUTES });
      }
      if (!body || typeof body !== 'object' || Array.isArray(body))
        return reply(400, { ok: false,
          error: 'request body must be a JSON object' });
      assertNoSecretDeep(body);
      // --- idempotency enforcement (P1-4) on the mutating route ---
      if (route === 'POST /v1/reserve' && idemEnabled) {
        const key = headerOf(headers, 'idempotency-key');
        if (typeof key !== 'string' || !/^[!-~]{1,200}$/.test(key))
          return reply(400, { ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED',
            error: 'POST /v1/reserve is state-changing and requires an Idempotency-Key header (1-200 printable chars); refusing to mutate without one' });
        const scope = `${identity}|${route}|${key}`;
        const digest = createHash('sha256')
          .update(canonicalJson(body)).digest('hex');
        const now = nowMs();
        const prior = idemStore.get(scope);
        if (prior && prior.expiresAtMs > now) {
          if (prior.digest !== digest)
            return reply(409, { ok: false, code: 'IDEMPOTENCY_CONFLICT',
              error: 'Idempotency-Key was already used with a different payload; refusing (use a new key for a new request)' });
          return reply(prior.status,
            { ...structuredClone(prior.body), idempotentReplay: true });
        }
        const result = await doReserve(body, g);
        if (result.status < 500) {
          if (idemStore.size >= idemMax) {
            for (const [k, v] of idemStore)
              if (v.expiresAtMs <= now) idemStore.delete(k);
            while (idemStore.size >= idemMax)
              idemStore.delete(idemStore.keys().next().value);
          }
          idemStore.set(scope, { digest, status: result.status,
            body: structuredClone(result.body),
            expiresAtMs: now + idemTtlMs });
        }
        return reply(result.status, result.body);
      }
      switch (route) {
        case 'GET /v1/payments': {
          // Authenticated dashboard backend: real reservation state
          // for THIS identity only (tenant guard isolation applies).
          // Read-only; sanitized by guard.listReservations().
          const payments = typeof g.listReservations === 'function'
            ? await g.listReservations() : null;
          if (payments === null)
            return reply(503, { ok: false, code: 'PAYMENTS_UNAVAILABLE',
              error: 'payment listing unavailable for this store; nothing fabricated' });
          return reply(200, { ok: true, environment: 'REAL BACKEND',
            identity, count: payments.length, payments });
        }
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
          // Reached only with idempotency explicitly disabled.
          const result = await doReserve(body, g);
          return reply(result.status, result.body);
        }
        case 'POST /v1/gate': {
          if (!planShapeOk(body.plan)) {
            return reply(400, { ok: false, error: 'plan with steps[] of step objects (payments[] of payout objects) is required' });
          }
          if ((body.reservationIds != null && !Array.isArray(body.reservationIds))
              || (body.currentSequences != null && !isPlainObject(body.currentSequences))
              || (body.states != null && !isPlainObject(body.states))
              || (body.onchainSettled != null && !Array.isArray(body.onchainSettled))
              || (body.confirmations != null && !Array.isArray(body.confirmations))) {
            return reply(400, { ok: false, error: 'reservationIds/onchainSettled/confirmations must be arrays; currentSequences/states must be objects' });
          }
          const gate = await verifyBeforeSigningAsync(body.plan, { guard: g,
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
          if (body.diagnosis != null
              && !(isPlainObject(body.diagnosis)
                && isObjectArray(body.diagnosis.operations))) {
            return reply(400, { ok: false,
              error: 'diagnosis must be an object with operations[] of operation objects' });
          }
          if (body.record != null && !isPlainObject(body.record)) {
            return reply(400, { ok: false,
              error: 'record must be a Horizon transaction object' });
          }
          if (body.sequences != null && !isPlainObject(body.sequences)) {
            return reply(400, { ok: false, error: 'sequences must be an object' });
          }
          let diagnosis = body.diagnosis || null;
          if (!diagnosis && body.record) {
            try { diagnosis = diagnoseTx(body.record); }
            catch {
              return reply(400, { ok: false,
                error: 'record envelope/result XDR could not be decoded' });
            }
          }
          if (!diagnosis) {
            return reply(400, { ok: false,
              error: 'diagnosis or record (Horizon tx record) is required; hash-only recovery needs a Horizon read — use the SDK/CLI' });
          }
          const plan = recoveryPlan(diagnosis, { sequences: body.sequences || {} });
          return reply(200, { ok: true, diagnosis, plan });
        }
        case 'POST /v1/reconcile': {
          if (!isObjectArray(body.expected)
              || (body.onchain != null && !isObjectArray(body.onchain))
              || (body.claimables != null && !isObjectArray(body.claimables))) {
            return reply(400, { ok: false, error: 'expected[] (and onchain[]/claimables[] when present) must be arrays of row objects' });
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
  assertKnownOptions(opts, SERVER_OPTIONS, 'createAegisServer');
  // Production deployments fail closed at startup: mandatory
  // multi-operator/strict mode (assertProductionDeployment) plus
  // auth + durable guard + idempotency + rate limiting, enforced
  // in createRestHandler below so the handler cannot bypass it.
  // No-op locally (loopback development defaults stay available,
  // labelled as such).
  const apiKey = validateApiKey(opts.apiKey ?? null);
  const tenantMap = opts.tenants == null ? null : validateTenants(opts.tenants);
  // CORS is opt-in exact-origin allowlist only (dashboard on another
  // origin). No wildcard, no reflected origin: an unlisted origin
  // gets no CORS headers and the browser blocks it. Auth still applies.
  const corsOrigins = opts.corsOrigins ?? [];
  if (!Array.isArray(corsOrigins) || corsOrigins.some(o =>
      typeof o !== 'string' || !/^https?:\/\/[^/\s]+$/.test(o)))
    throw new TypeError('corsOrigins must be an array of exact origins like https://example.com');
  const handle = createRestHandler(Object.fromEntries(
    Object.entries(opts).filter(([k]) => HANDLER_OPTIONS.has(k))));
  const maxBodyBytes = opts.maxBodyBytes ?? 1024 * 1024;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0)
    throw new TypeError('maxBodyBytes must be a positive integer');
  // Structured request logging (observability): one JSON line per
  // request — ts/level/event/requestId/method/path/status/durationMs.
  // Never the body, never headers, never the API key. opts.logger:
  // a function(fields), or false to disable. Default: JSON to stderr.
  const rl = opts.rateLimit ?? { max: 120, windowMs: 10000 };
  if (rl !== false && (!Number.isSafeInteger(rl.max) || rl.max <= 0
      || !Number.isSafeInteger(rl.windowMs) || rl.windowMs <= 0))
    throw new TypeError('rateLimit must be false or {max, windowMs} positive integers');
  const rlHits = new Map();
  const rateLimited = (ip) => {
    if (rl === false) return false;
    const now = Date.now();
    const arr = (rlHits.get(ip) ?? []).filter((t) => now - t < rl.windowMs);
    arr.push(now); rlHits.set(ip, arr);
    if (rlHits.size > 10000) rlHits.clear();
    return arr.length > rl.max;
  };
  const log = opts.logger === false ? null
    : typeof opts.logger === 'function' ? opts.logger
    : createStructuredLogger();
  const server = createServer(async (req, res) => {
    const requestId = randomUUID();
    const started = process.hrtime.bigint();
    let logged = false;
    const send = (status, payload) => {
      const text = JSON.stringify(payload);
      if (log && !logged) {
        logged = true;
        try {
          log({ level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
            event: 'http_request', requestId, method: req.method,
            path: (() => { try { return new URL(req.url, 'http://localhost').pathname; }
              catch { return 'unparsable'; } })(),
            status,
            durationMs: Math.round(Number(process.hrtime.bigint() - started) / 1e3) / 1e3 });
        } catch { /* logging never breaks the response */ }
      }
      const corsOrigin = corsOrigins.includes(req.headers.origin)
        ? req.headers.origin : null;
      res.writeHead(status, { 'content-type': 'application/json',
        ...(corsOrigin ? { 'access-control-allow-origin': corsOrigin,
          'vary': 'Origin' } : {}),
        'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
        'content-length': Buffer.byteLength(text),
        'x-request-id': requestId,
        ...(status === 401
          ? { 'www-authenticate': 'Bearer realm="stellar-aegis"' } : {}),
        ...(status === 429 && Number.isFinite(payload?.retryAfterMs)
          ? { 'retry-after': String(Math.max(1, Math.ceil(payload.retryAfterMs / 1000))) } : {}) });
      res.end(text);
    };
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'OPTIONS') {
        req.resume();
        const origin = corsOrigins.includes(req.headers.origin)
          ? req.headers.origin : null;
        if (!origin) return send(403, { ok: false, error: 'origin not allowlisted' });
        res.writeHead(204, { 'access-control-allow-origin': origin,
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'authorization, content-type, idempotency-key',
          'access-control-max-age': '600', 'vary': 'Origin',
          'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
        return res.end();
      }
      const authHeaders = req.rawHeaders.filter((h) => h.toLowerCase() === 'authorization').length;
      if (authHeaders > 1) { req.resume(); return send(400, { ok: false, error: 'duplicate authorization header' }); }
      const idemHeaders = req.rawHeaders.filter((h) => h.toLowerCase() === 'idempotency-key').length;
      if (idemHeaders > 1) { req.resume(); return send(400, { ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED', error: 'duplicate Idempotency-Key header' }); }
      if (!(req.method === 'GET' && path === '/health')
          && rateLimited(req.socket.remoteAddress ?? 'unknown')) {
        req.resume();
        return send(429, { ok: false, code: 'RATE_LIMITED', scope: 'ip',
          label: 'IP_RATE_LIMITED', error: 'rate limited' });
      }
      // Authenticate before reading/parsing the body: an unauthenticated
      // caller gets 401 regardless of body size or JSON validity, and
      // cannot make the server buffer/parse attacker bytes first.
      // (/health stays open by design; the handler re-checks auth and
      // resolves the tenant + per-tenant rate limit.)
      const authenticated = tenantMap
        ? [...tenantMap.values()].some(t =>
            bearerMatches(req.headers.authorization, t.apiKey))
        : apiKey ? bearerMatches(req.headers.authorization, apiKey) : true;
      if ((apiKey || tenantMap) && !(req.method === 'GET' && path === '/health')
          && !authenticated) {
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
  for (const [name, value] of [['requestTimeoutMs', opts.requestTimeoutMs],
      ['headersTimeoutMs', opts.headersTimeoutMs]])
    if (value != null && (!Number.isSafeInteger(value) || value <= 0))
      throw new TypeError(`${name} must be a positive integer`);
  server.requestTimeout = opts.requestTimeoutMs ?? 30000;
  server.headersTimeout = opts.headersTimeoutMs ?? 10000;
  server.keepAliveTimeout = 5000;
  return server;
}

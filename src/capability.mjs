// Capability branding for security registries/stores (hardening 9/10,
// 26 Dec 2026). A plain object literal `{persistent:true, has, record}`
// previously satisfied every "persistent registry required" gate: the
// flag was caller-asserted, so an in-memory (or no-op) registry could
// spoof durability and approvals could be replayed after a restart
// while the gate believed replay state was durable.
//
// Fix: only registry/store implementations shipped in this repo can
// brand themselves, via a module-private WeakMap. The brand records
// the honest scope (in-process memory is NOT shared and NOT durable;
// a single-host file is persistent but NOT multi-host shared; only
// the PostgreSQL registries are shared, and they are async). Gates
// check the brand, never the caller-asserted flag. The public
// persistent/shared/durable/scope properties are still set for
// display/logging, but they are outputs, not inputs.
const brands = new WeakMap();

export const CAPABILITY_SCOPES = Object.freeze([
  'in-process-memory', 'single-host-file', 'single-host-sqlite-file',
  'postgres-shared',
]);

/** Brand a registry/store object with its honest capability. */
export function brandCapability(obj, {
  persistent = false, shared = false, durable = false,
  async: isAsync = false, scope = 'in-process-memory',
} = {}) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function'))
    throw new TypeError('brandCapability requires an object');
  if (!CAPABILITY_SCOPES.includes(scope))
    throw new TypeError(`unknown capability scope: ${scope}`);
  // Honesty invariants: memory is never persistent/shared/durable;
  // only postgres-shared may claim shared (multi-host).
  if (scope === 'in-process-memory' && (persistent || shared || durable))
    throw new TypeError('in-process memory cannot claim persistent/shared/durable');
  if (shared && scope !== 'postgres-shared')
    throw new TypeError('only the PostgreSQL registries may claim shared (multi-host)');
  const meta = Object.freeze({
    persistent: persistent === true, shared: shared === true,
    durable: durable === true, async: isAsync === true, scope,
  });
  brands.set(obj, meta);
  obj.persistent = meta.persistent;
  obj.shared = meta.shared;
  obj.durable = meta.durable;
  obj.capabilityScope = meta.scope;
  return obj;
}

/** Branded capability metadata, or null for unbranded (spoofable) objects. */
export function capabilityOf(obj) {
  return (obj && (typeof obj === 'object' || typeof obj === 'function'))
    ? brands.get(obj) ?? null : null;
}

/** True only for a repo-branded persistent registry/store. A plain
 *  `{persistent:true}` literal is NOT persistent for gate purposes. */
export function isBrandedPersistent(obj) {
  return capabilityOf(obj)?.persistent === true;
}

/** True for a repo-branded async registry (PostgreSQL). Synchronous
 *  consumers must refuse these BEFORE calling any method: calling an
 *  async consume/record and ignoring the Promise would either burn
 *  state while refusing, or (truthy Promise) silently pass a replay
 *  check that never completed. Use the explicit async APIs. */
/** True only for a repo-branded PostgreSQL-shared registry/store:
 *  shared across hosts using the same PostgreSQL database. This is
 *  the mandatory scope for multi-operator/production deployment
 *  (26 Dec 2026); file/SQLite single-host scopes never satisfy it.
 *  Shared database != proof of production HA. */
export function isPostgresShared(obj) {
  const cap = capabilityOf(obj);
  return cap?.scope === 'postgres-shared' && cap.shared === true
    && cap.persistent === true;
}

export function isBrandedAsync(obj) {
  return capabilityOf(obj)?.async === true;
}

export const isThenable = v =>
  !!v && (typeof v === 'object' || typeof v === 'function')
  && typeof v.then === 'function';

/** Swallow a refused async result so it cannot surface as an
 *  unhandled rejection after the sync consumer already failed closed. */
export function discardThenable(v) {
  if (isThenable(v)) v.then(() => {}, () => {});
  return v;
}

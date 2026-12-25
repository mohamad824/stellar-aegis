// Structured observability — one JSON object per line, no secrets.
//
// Chaos finding (25 Dec 2026): the REST surface emitted no request
// logs at all (startup line only), no request id, and a node-postgres
// Pool whose idle connections died in a partition crashed the whole
// process with an unhandled 'error' event because nothing attached a
// pool error handler. This module is the shared fix:
//  * createStructuredLogger(write?) -> logger(eventObject) emitting
//    {ts, level, event, ...fields} as one JSON line. Secret-shaped
//    field names are redacted at any depth; bodies/headers are never
//    logged by callers in the first place.
//  * attachPoolErrorHandler(client, logger?) -> if the injected
//    client is an EventEmitter (a pg Pool), attach an 'error'
//    handler exactly once per client so an idle-connection death is
//    a logged event, not a process crash. Returns true if attached.
//    Active-query errors still reject their own promises unchanged.
const SECRET_KEY = /authorization|api[-_]?key|secret|token|password|seed/i;

function redact(value, depth = 0) {
  if (depth > 6) return '[truncated]';
  if (Array.isArray(value)) return value.map(v => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value))
      out[k] = SECRET_KEY.test(k) ? '[redacted]' : redact(v, depth + 1);
    return out;
  }
  return value;
}

export function formatLogLine(fields = {}, now = new Date()) {
  const { level = 'info', event = 'event', ...rest } = fields || {};
  return JSON.stringify(redact({
    ts: now.toISOString(), level, event, ...rest,
  }));
}

export function createStructuredLogger(write = line => console.error(line)) {
  if (typeof write !== 'function')
    throw new TypeError('structured logger write must be a function');
  return fields => {
    try { write(formatLogLine(fields)); }
    catch { /* logging must never crash the request path */ }
  };
}

const guardedClients = new WeakSet();
export function attachPoolErrorHandler(client, logger = null) {
  if (!client || typeof client.on !== 'function') return false;
  if (guardedClients.has(client)) return false;
  // Respect an operator-installed handler: only fill the gap that
  // would otherwise crash the process.
  if (typeof client.listenerCount === 'function'
      && client.listenerCount('error') > 0) return false;
  const log = typeof logger === 'function'
    ? logger : createStructuredLogger();
  client.on('error', err => log({
    level: 'error', event: 'pg_pool_idle_error',
    error: String(err?.message || err).slice(0, 300),
    detail: 'idle pool connection died (partition/restart); '
      + 'pool will reconnect on next checkout',
  }));
  guardedClients.add(client);
  return true;
}

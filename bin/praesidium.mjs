#!/usr/bin/env node
// Stellar Praesidium — Secure Every Payment. Recover Every Failure.
import { preflight, closedLoop, TAGLINE } from '../src/aegis.mjs';
const [cmd, ...args] = process.argv.slice(2);
if (cmd === '--version') console.log('stellar-praesidium 0.2.0');
else if (cmd === 'check') { const [destination, amount, asset] = args; const [code, issuer] = (asset||'XLM').split(':');
  console.log(JSON.stringify(await preflight({ destination, amount, assetCode: code, assetIssuer: issuer || '' }), null, 2)); }
else if (cmd === 'recover') console.log(JSON.stringify(await closedLoop(args[0]), null, 2));
else if (cmd === 'demo') {
  // Offline simulated end-to-end demo: no network, no keys, nothing
  // signed/submitted, no fabricated success (see src/demo.mjs).
  const { runDemo } = await import('../src/demo.mjs');
  const result = await runDemo({ log: line => console.log(line) });
  if (args.includes('--json')) console.log(JSON.stringify(result, null, 2));
}
else if (cmd === 'rest') {
  // Minimal REST API (decision/read only; no sign/submit endpoint).
  const { createAegisServer, assertRestExposure } = await import('../src/rest.mjs');
  const port = Number(args[0] || process.env.PORT || 8787);
  const host = process.env.HOST || '127.0.0.1';
  try { assertRestExposure(host, (process.env.PRAESIDIUM_API_KEY || process.env.AEGIS_API_KEY) || null); }
  catch (e) { console.error(`Stellar Praesidium REST refused: ${e.message}`); process.exit(2); }
  // Multi-instance duplicate protection needs a SHARED guard store:
  // PRAESIDIUM_GUARD_DB=/path/guard.db (legacy AEGIS_GUARD_DB still accepted) points every instance at one SQLite
  // file (WAL + UNIQUE arbitrates). Without it each process has its
  // own in-memory guard and the same payout reserves once PER
  // INSTANCE (chaos probe: 3 instances, 3 reservations) — say so.
  let guard;
  const guardDb = (process.env.PRAESIDIUM_GUARD_DB || process.env.AEGIS_GUARD_DB);
  // Production/multi-operator: PostgreSQL-shared guard mandatory.
  // DATABASE_URL wires AsyncDuplicateGuard over PostgresGuardStore;
  // without it the production REST gate refuses startup (file/
  // memory guards are one-host/non-durable). Shared PostgreSQL is
  // not proof of production HA.
  if (process.env.DATABASE_URL) {
    const pg = (await import('pg')).default;
    const { PostgresGuardStore, AsyncDuplicateGuard } =
      await import('../src/stores/postgres-store.mjs');
    const store = new PostgresGuardStore(
      new pg.Pool({ connectionString: process.env.DATABASE_URL }));
    await store.init();
    guard = new AsyncDuplicateGuard(store);
  } else if (guardDb) {
    const { SqliteGuardStore } = await import('../src/stores/sqlite-store.mjs');
    const { DuplicateGuard } = await import('../src/engines/guard.mjs');
    guard = new DuplicateGuard(new SqliteGuardStore(guardDb));
  }
  // ':memory:' is in-process only: never shared, never durable,
  // and the production REST gate refuses it. Label it honestly.
  const guardLabel = process.env.DATABASE_URL
    ? 'PostgreSQL-shared (across hosts using the same database; not proof of production HA)'
    : !guard
    ? 'IN-MEMORY single-instance only — duplicates across instances are NOT prevented; set PRAESIDIUM_GUARD_DB=/path/guard.db (legacy AEGIS_GUARD_DB still accepted) for multi-instance'
    : guardDb === ':memory:'
      ? 'SQLite :memory: IN-PROCESS ONLY — not shared, not durable; duplicates across instances/restarts are NOT prevented; set PRAESIDIUM_GUARD_DB=/path/guard.db (legacy AEGIS_GUARD_DB still accepted)'
      : `shared SQLite file ${guardDb} (single-host)`;
  const corsOrigins = (process.env.PRAESIDIUM_CORS_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
  let server;
  try {
    server = createAegisServer({ apiKey: (process.env.PRAESIDIUM_API_KEY || process.env.AEGIS_API_KEY) || null, guard, corsOrigins });
  } catch (e) {
    console.error(`Stellar Praesidium REST refused: ${e.message}`);
    process.exit(2);
  }
  server.listen(port, host, () => console.log(
    `Stellar Praesidium REST on http://${host}:${port} (GET /health; no sign/submit endpoint; PRAESIDIUM_API_KEY ${(process.env.PRAESIDIUM_API_KEY || process.env.AEGIS_API_KEY) ? 'required' : 'not set — local use only'}; guard ${guardLabel})`));
}
else if (cmd === 'benchmark') {
  // Critical-path benchmarks (operator-run, synthetic fixtures):
  //   benchmark [--quick] [--json] [--write] [--out <path>] [--check]
  // --write regenerates docs/BENCHMARKS.md from this actual run;
  // --check exits 1 if a loose p95 regression ceiling or a
  // correctness check (race winner / verified count) fails.
  const { runBenchmarks, formatBenchmarkMarkdown, checkBenchmarks } =
    await import('../src/benchmark.mjs');
  const result = await runBenchmarks({ quick: args.includes('--quick') });
  const markdown = formatBenchmarkMarkdown(result);
  const outIdx = args.indexOf('--out');
  const outPath = args.includes('--write')
    ? new URL('../docs/BENCHMARKS.md', import.meta.url).pathname
    : (outIdx >= 0 ? args[outIdx + 1] : null);
  if (outPath) {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(outPath, markdown);
    console.log(`benchmark written to ${outPath}`);
  }
  console.log(args.includes('--json')
    ? JSON.stringify(result, null, 2) : markdown);
  if (args.includes('--check')) {
    const check = checkBenchmarks(result);
    if (!check.ok) {
      console.error(`benchmark check FAILED:\n- ${check.failures.join('\n- ')}`);
      process.exit(1);
    }
    console.log('benchmark check: PASS (loose p95 ceilings + correctness checks)');
  }
}
else if (cmd === 'verify') { // praesidium verify <evidence-bundle> — structured result, non-zero on invalid
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, [new URL('./praesidium-verify.mjs', import.meta.url).pathname, ...args], { stdio: 'inherit' });
  process.exit(r.status ?? 3);
}
else console.log(`Stellar Praesidium — ${TAGLINE}\nUsage: praesidium check <destination> <amount> [CODE:ISSUER] | praesidium recover <txHash> | praesidium demo [--json] | praesidium rest [port] | praesidium benchmark [--quick] | praesidium verify <evidence-bundle>`);

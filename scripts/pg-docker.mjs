#!/usr/bin/env node
// One command for the PostgreSQL suites — no manual install:
//   npm run test:postgres:docker
// Brings up the digest-pinned PostgreSQL from docker-compose.yml,
// waits for its healthcheck, runs the JS PostgreSQL suite with
// AEGIS_PG_REQUIRE=1 (a missing database FAILS, never skips), then
// tears the container and its volume down. --keep leaves it running.
// --check prints the exact plan and verifies prerequisites without
// starting anything (used where Docker itself is unavailable — that
// is reported honestly, never as a pass).
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PG_URL = 'postgres://postgres:aegis@localhost:5432/aegis';
export const PLAN = Object.freeze([
  'docker compose up -d --wait postgres   (digest-pinned postgres:17, healthcheck)',
  `AEGIS_PG_URL=${PG_URL} AEGIS_PG_REQUIRE=1 node --test test/postgres-final-hardening.test.mjs`,
  'docker compose down -v   (unless --keep)',
]);

const run = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { cwd: root, stdio: 'inherit', ...opts });

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes('--check');
  const keep = process.argv.includes('--keep');
  console.log('PostgreSQL one-command plan:');
  for (const step of PLAN) console.log('  ' + step);
  const docker = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' });
  if (docker.error || docker.status !== 0) {
    console.log('NOT RUN: Docker Compose is not available on this machine, so the ' +
      'PostgreSQL suites were not executed here. Install Docker, then re-run ' +
      '`npm run test:postgres:docker`. This is not a pass.');
    process.exit(2);
  }
  console.log('Docker Compose available:', (docker.stdout || '').trim().split('\n')[0]);
  if (check) { console.log('CHECK ONLY: nothing started, no test executed.'); process.exit(0); }
  let code = 1;
  try {
    if (run('docker', ['compose', 'up', '-d', '--wait', 'postgres']).status !== 0)
      throw new Error('docker compose up failed');
    code = run('node', ['--test', 'test/postgres-final-hardening.test.mjs'],
      { env: { ...process.env, AEGIS_PG_URL: PG_URL, AEGIS_PG_REQUIRE: '1' } }).status ?? 1;
  } finally {
    if (!keep) run('docker', ['compose', 'down', '-v']);
    else console.log('Kept running (--keep): docker compose down -v to stop.');
  }
  process.exit(code);
}

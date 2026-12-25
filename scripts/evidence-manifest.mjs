#!/usr/bin/env node
// Evidence provenance manifest — generate / verify.
//
//   node scripts/evidence-manifest.mjs --generate   write docs/EVIDENCE-MANIFEST.json
//   node scripts/evidence-manifest.mjs --verify     exit 1 on any stale/tampered entry
//
// Every catalogued artifact carries: sha256 of its exact bytes, size,
// the commit and timestamp it records (extracted from the artifact
// itself where present, else its last-touch commit), the environment
// it was produced in, and exactly one classification:
//   REAL TESTNET | LOCAL INTEGRATION | SIMULATION | MOCK | OPERATOR-RUN
// The label INDEPENDENT is forbidden: pilot 0, independent reviewer 0,
// so no artifact in this repo may carry it. Verification recomputes
// every hash; a changed artifact, a missing file, a forbidden or
// unknown classification, or a manifest commit that is not an
// ancestor of HEAD is rejected as stale. The docs-consistency gate
// runs the same verification (scripts/docs-consistency.mjs), so CI
// rejects stale evidence instead of letting it drift.
// See docs/EVIDENCE-PROVENANCE.md.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLASSIFICATIONS = Object.freeze([
  'REAL TESTNET', 'LOCAL INTEGRATION', 'SIMULATION', 'MOCK', 'OPERATOR-RUN',
]);
export const MANIFEST_REL = 'docs/EVIDENCE-MANIFEST.json';

// Catalog: path -> [classification, environment, what it proves].
// Classification is about how the evidence was produced, never about
// how strong the claim sounds. Operator-run testnet evidence is REAL
// TESTNET for the ledger facts and still operator-run (validation
// field); it is never independent.
export const CATALOG = Object.freeze({
  'docs/TESTNET-EVIDENCE.json': ['REAL TESTNET', 'Stellar testnet via Horizon testnet, ephemeral accounts, operator signing outside Praesidium', 'S1-S10 scenario hashes/ledgers (first set)'],
  'docs/TESTNET-EVIDENCE-10.json': ['REAL TESTNET', 'Stellar testnet via Horizon testnet, ephemeral accounts', '10-scenario testnet evidence set'],
  'docs/judge-testnet-e2e-evidence.json': ['REAL TESTNET', 'Stellar testnet, dual Horizon sources (SDF + Tatum), disposable keypairs', 'judge E2E: success, duplicate rejected, UNKNOWN investigated, recovery'],
  'docs/operator-100-testnet-evidence.json': ['REAL TESTNET', 'Stellar testnet, disposable keypairs, operator script', '100 actual testnet payments, reconciliation 100/100'],
  'docs/sdp-live-evidence-20261225.json': ['REAL TESTNET', 'operator-run local SDP 7.2.0 deployment against Stellar testnet (not a third-party tenant)', 'real SDP disbursement SUCCESS + Praesidium smoke mapping'],
  'docs/dual-horizon-live-evidence.json': ['REAL TESTNET', 'two distinct-origin Horizon testnet sources, read-only', 'live dual-source agreement run'],
  'docs/evidence-registry-testnet.json': ['REAL TESTNET', 'Soroban testnet RPC + Horizon testnet', 'evidence registry contract deployment/read-back'],
  'docs/testnet-pilot-evidence.json': ['REAL TESTNET', 'Stellar testnet, operator script (not an external pilot)', 'operator testnet pilot-shaped run; external pilot remains 0'],
  'docs/pilot-validation-evidence.json': ['OPERATOR-RUN', 'operator-run validation harness; no external operator', 'pilot-validation instrument output; pilot remains 0'],
  'docs/key-ceremony-evidence-20261225.json': ['OPERATOR-RUN', 'operator-run ceremony drill with ephemeral keys, testnet-anchored', 'key rotation/revocation ceremony drill 19/19; not a production ceremony'],
  'docs/PERFORMANCE-RESULTS.json': ['LOCAL INTEGRATION', 'recorded per-section environments inside the file (CPU local, PostgreSQL one server or SKIPPED, Horizon testnet read-only)', 'per-request benchmark raw samples p50/p95/p99 variance'],
  'docs/BENCHMARKS-CRITICAL.json': ['LOCAL INTEGRATION', 'single-host local measurement, environment recorded in file', 'critical-path batch benchmark (superseded method note in PERFORMANCE-METHODOLOGY)'],
  'docs/PERFORMANCE-BENCHMARK.json': ['SIMULATION', 'local deterministic SDP-shaped workload; baseline is mapping simulation, not SDP', 'scale benchmark 1..1000'],
  'docs/DIFFERENTIAL-VERIFICATION.json': ['LOCAL INTEGRATION', 'offline differential run vs Stellar SDK, environment in file', 'differential vectors, zero mismatch claim scope in file'],
  'docs/ADVERSARIAL-TEST-REPORT.json': ['LOCAL INTEGRATION', 'local adversarial/property/fuzz harness', '15 adversarial classes + property/fuzz corpus'],
  'docs/DISTRIBUTED-RELIABILITY.json': ['OPERATOR-RUN', 'aggregated from committed operator-run/CI evidence, not re-run by the aggregator', 'distributed proven/not-proven summary incl. two-VM run'],
  'docs/EVIDENCE-METRICS.json': ['OPERATOR-RUN', 'generated from repo state at the anchor commit', 'headline metrics single generated source'],
  'docs/INDEPENDENT-VALIDATION.json': ['OPERATOR-RUN', 'operator-run sync companion; filename names the protocol, not a reviewer', 'machine-readable claims/honest status; independent reviewer 0'],
  'docs/sample-evidence-bundle.json': ['SIMULATION', 'deterministic fixture bundle', 'sample evidence bundle format example'],
  'docs/sample-receipt.json': ['SIMULATION', 'deterministic fixture receipt', 'sample receipt format example'],
  'docs/STELLAR-END-TO-END-REPORT.md': ['REAL TESTNET', 'compiled only from the catalogued testnet evidence files above; hashes/ledgers copied, never invented', 'end-to-end testnet report VALIDATE/PROTECT/RECOVER/VERIFY'],
  'docs/FINAL-READINESS-REPORT.md': ['OPERATOR-RUN', 'final-readiness script run recorded in the report', 'clean-room readiness checks and honest limits'],
  'docs/validation-report.json': ['OPERATOR-RUN', 'final-readiness script run recorded in the file', 'machine-readable readiness result; independent: false'],
});

export const sha256Hex = buf => createHash('sha256').update(buf).digest('hex');

function git(root, args) {
  try { return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim(); }
  catch { return null; }
}

// Commit/timestamp the artifact itself records, where it records one.
export function recordedProvenance(rel, text) {
  if (rel.endsWith('.json')) {
    try {
      const d = JSON.parse(text);
      return {
        commit: d.baseCommit ?? d.commit ?? d.anchorCommit
          ?? d.testResults?.finalCommit ?? d.product?.currentCommit
          ?? Object.values(d.sections ?? {}).find(s => s?.environment?.commit)?.environment.commit
          ?? null,
        timestamp: d.generatedAt ?? d.startedAt ?? d.at ?? d.date
          ?? d.updatedAt ?? d.deployedAt ?? null,
      };
    } catch { return { commit: null, timestamp: null }; }
  }
  const header = text.slice(0, 4000);
  return {
    commit: header.match(/^commit:\s*([0-9a-f]{7,40})/m)?.[1] ?? null,
    timestamp: header.match(/^timestamp:\s*(\S+)/m)?.[1] ?? null,
  };
}

export function buildManifest(root) {
  const head = git(root, ['rev-parse', 'HEAD']);
  const artifacts = [];
  for (const [rel, [classification, environment, proves]] of Object.entries(CATALOG)) {
    const path = join(root, rel);
    if (!existsSync(path)) throw new Error(`catalogued artifact missing: ${rel}`);
    const buf = readFileSync(path);
    const rec = recordedProvenance(rel, buf.toString('utf8'));
    const lastTouch = git(root, ['log', '-1', '--format=%H %cI', '--', rel]);
    const [ltCommit, ltTime] = lastTouch ? lastTouch.split(' ') : [null, null];
    artifacts.push({
      path: rel, sha256: sha256Hex(buf), bytes: buf.length,
      classification, validation: 'operator-run',
      commit: rec.commit ?? ltCommit ?? head,
      commitSource: rec.commit ? 'recorded in artifact'
        : ltCommit ? 'last-touch commit (artifact records none)'
        : 'generated from HEAD (artifact not yet committed when catalogued)',
      timestamp: rec.timestamp ?? ltTime ?? new Date().toISOString(),
      timestampSource: rec.timestamp ? 'recorded in artifact'
        : ltTime ? 'last-touch commit time (artifact records none)'
        : 'manifest generation time (artifact not yet committed)',
      environment, proves,
    });
  }
  return {
    kind: 'stellar-praesidium/evidence-manifest',
    generatedAt: new Date().toISOString(),
    generatedFromCommit: head,
    validation: 'operator-run', pilot: 0, independentReviewer: 0,
    classificationVocabulary: [...CLASSIFICATIONS],
    forbiddenLabels: ['INDEPENDENT'],
    note: 'No artifact is independent evidence: pilot 0, independent reviewer 0. '
      + 'Regenerate after changing any catalogued artifact: '
      + 'node scripts/evidence-manifest.mjs --generate. Verification (and the '
      + 'docs-consistency gate in CI) rejects stale hashes.',
    artifacts,
  };
}

export function verifyManifest(root, manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object')
    return ['evidence manifest: not an object'];
  if (manifest.pilot !== 0) errors.push(`evidence manifest: pilot must be 0, got ${manifest.pilot}`);
  if (manifest.independentReviewer !== 0)
    errors.push(`evidence manifest: independentReviewer must be 0, got ${manifest.independentReviewer}`);
  // git() returns '' on success (merge-base --is-ancestor is silent),
  // null when git exits non-zero (unresolvable / not an ancestor).
  // In a shallow clone ancestry is unverifiable (CI test job checks
  // out depth 1): hash checks below still reject stale artifacts,
  // and the docs-consistency workflow (fetch-depth: 0) enforces
  // ancestry with full history. A malformed commit is always stale.
  const shallow = git(root, ['rev-parse', '--is-shallow-repository']) === 'true';
  if (!/^[0-9a-f]{7,40}$/.test(manifest.generatedFromCommit ?? ''))
    errors.push(`evidence manifest: generatedFromCommit ${manifest.generatedFromCommit ?? '(missing)'} is not a commit SHA (stale)`);
  else if (!shallow
      && git(root, ['merge-base', '--is-ancestor', manifest.generatedFromCommit, 'HEAD']) === null)
    errors.push(`evidence manifest: generatedFromCommit ${manifest.generatedFromCommit.slice(0, 7)} does not resolve or is not an ancestor of HEAD (stale)`);
  const seen = new Set();
  for (const a of manifest.artifacts ?? []) {
    const rel = a.path;
    if (seen.has(rel)) errors.push(`evidence manifest: duplicate entry ${rel}`);
    seen.add(rel);
    if (/independent/i.test(String(a.classification ?? '')))
      errors.push(`evidence manifest: ${rel} carries forbidden INDEPENDENT classification (reviewer 0)`);
    else if (!CLASSIFICATIONS.includes(a.classification))
      errors.push(`evidence manifest: ${rel} classification "${a.classification}" not in vocabulary ${CLASSIFICATIONS.join(' | ')}`);
    if (a.validation !== 'operator-run')
      errors.push(`evidence manifest: ${rel} validation must be operator-run, got "${a.validation}"`);
    for (const f of ['sha256', 'commit', 'timestamp', 'environment'])
      if (!a[f]) errors.push(`evidence manifest: ${rel} missing ${f}`);
    const path = join(root, rel ?? '');
    if (!rel || !existsSync(path)) {
      errors.push(`evidence manifest: ${rel} missing on disk (stale)`);
      continue;
    }
    const buf = readFileSync(path);
    if (sha256Hex(buf) !== a.sha256)
      errors.push(`evidence manifest: ${rel} sha256 mismatch (artifact changed since manifest; stale) — regenerate: node scripts/evidence-manifest.mjs --generate`);
    if (buf.length !== a.bytes)
      errors.push(`evidence manifest: ${rel} size ${buf.length} != manifest ${a.bytes} (stale)`);
  }
  for (const rel of Object.keys(CATALOG))
    if (!seen.has(rel)) errors.push(`evidence manifest: catalogued artifact ${rel} absent from manifest (stale)`);
  return errors;
}

function main(argv) {
  const root = process.cwd();
  if (argv.includes('--generate')) {
    const manifest = buildManifest(root);
    writeFileSync(join(root, MANIFEST_REL), JSON.stringify(manifest, null, 2) + '\n');
    console.log(`wrote ${MANIFEST_REL}: ${manifest.artifacts.length} artifacts, from ${manifest.generatedFromCommit?.slice(0, 7)}, pilot 0, reviewer 0`);
    return;
  }
  if (argv.includes('--verify')) {
    const manifest = JSON.parse(readFileSync(join(root, MANIFEST_REL), 'utf8'));
    const errors = verifyManifest(root, manifest);
    for (const e of errors) console.log(`FAIL ${e}`);
    console.log(errors.length
      ? `evidence-manifest: ${errors.length} error(s) — stale evidence rejected`
      : `evidence-manifest: PASS ${manifest.artifacts.length} artifacts, hashes current, no INDEPENDENT label`);
    process.exit(errors.length ? 1 : 0);
  }
  console.error('usage: evidence-manifest.mjs --generate | --verify');
  process.exit(2);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

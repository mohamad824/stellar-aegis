// Elite benchmark: per-operation latency of the three signature
// surfaces — firewall decision, certificate verify, XDR inspect.
// Methodology: fixed deterministic fixture, warmup batches discarded,
// then B batches of N operations each timed with performance.now();
// per-op latency = batch time / N; p50/p95/p99 are nearest-rank
// percentiles over batches (batching keeps timer resolution and GC
// noise from dominating microsecond-scale operations). Single host,
// no network, no Horizon: these numbers bound local decision cost,
// they are not production capacity or end-to-end payment latency.
// Usage: node scripts/bench-elite.mjs [--write] [--json]
import * as S from '@stellar/stellar-sdk';
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import os from 'node:os';
import { inspectTransaction, evaluateFirewall, issueCertificate,
  verifyCertificate } from '../src/top5.mjs';
import { buildUnsigned } from '../src/engines/planner.mjs';
import { generateOperatorKeyPair, issueApproval, policyDigestOf }
  from '../src/operator-auth.mjs';

const enc = b => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, b));
const source = enc(11), destination = enc(12);
const xdr = buildUnsigned({ source, sequence: '100', memo: 'elite-demo',
  networkPassphrase: S.Networks.TESTNET,
  operations: [S.Operation.payment({ destination,
    asset: S.Asset.native(), amount: '25' })] });
const intent = { source, destination, asset: 'XLM', amount: '25',
  memo: 'elite-demo', sequence: '101',
  networkPassphrase: S.Networks.TESTNET,
  allowedOperationTypes: ['payment'] };
const inspection = inspectTransaction(xdr,
  { networkPassphrase: S.Networks.TESTNET, intent });
if (!inspection.ok) throw new Error(`bench fixture invalid: ${inspection.findings}`);
const policy = { destinationAllowlist: [destination],
  assetAllowlist: ['XLM'], maxAmount: 100, requiredApprovals: 1 };
const operator = generateOperatorKeyPair(); // ephemeral bench key
const trustedApprovers = { 'bench-operator': operator.publicKeyHex };
const benchApproval = issueApproval(
  { approverId: 'bench-operator',
    subjectFingerprint: inspection.fingerprint,
    policyDigest: policyDigestOf(policy),
    expiresAtMs: Date.now() + 3600_000 },
  { privateKey: operator.privateKeyPem });
const certificate = issueCertificate({ txHash: inspection.info.hash,
  network: 'testnet', ledger: null, reservationId: 'bench',
  asset: 'XLM', amount: '25', destination,
  status: 'READY_FOR_HUMAN_SIGNING_NOT_SETTLED',
  evidenceHash: inspection.fingerprint },
  { signer: { issuerId: 'bench-operator',
    privateKey: operator.privateKeyPem } });
const trustedIssuers = { 'bench-operator': operator.publicKeyHex };

const WORKLOADS = [
  { name: 'firewall_decision', batch: 2000, batches: 100,
    run: () => evaluateFirewall(policy, inspection,
      { trustedApprovers, approvals: [benchApproval] }) },
  { name: 'certificate_verify', batch: 2000, batches: 100,
    run: () => verifyCertificate(certificate, { trustedIssuers }) },
  { name: 'xdr_inspect', batch: 200, batches: 100,
    run: () => inspectTransaction(xdr,
      { networkPassphrase: S.Networks.TESTNET, intent }) },
];

function percentile(sorted, p) {
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}
function bench({ name, batch, batches, run }) {
  let sink = null;
  for (let w = 0; w < 10; w++) for (let i = 0; i < batch; i++) sink = run();
  const perOpUs = [];
  for (let b = 0; b < batches; b++) {
    const t0 = performance.now();
    for (let i = 0; i < batch; i++) sink = run();
    perOpUs.push(((performance.now() - t0) * 1000) / batch);
  }
  if (!sink) throw new Error('bench sink empty');
  perOpUs.sort((a, b) => a - b);
  const p50 = percentile(perOpUs, 50);
  return { name, batch, batches, totalOps: batch * batches,
    p50Us: p50, p95Us: percentile(perOpUs, 95),
    p99Us: percentile(perOpUs, 99), minUs: perOpUs[0],
    maxUs: perOpUs[perOpUs.length - 1],
    opsPerSecAtP50: Math.round(1e6 / p50) };
}

const results = WORKLOADS.map(bench);
const sdkVersion = JSON.parse(readFileSync(
  new URL('../node_modules/@stellar/stellar-sdk/package.json', import.meta.url),
  'utf8')).version;
let commit = 'unknown';
try { commit = execSync('git rev-parse --short HEAD',
  { cwd: new URL('..', import.meta.url) }).toString().trim(); } catch {}
const env = { dateUtc: new Date().toISOString(), commit,
  cpu: os.cpus()[0]?.model ?? 'unknown', coresVisible: os.cpus().length,
  totalMemGiB: +(os.totalmem() / 2 ** 30).toFixed(1),
  platform: `${os.platform()} ${os.arch()} ${os.release()}`,
  node: process.version, stellarSdk: sdkVersion };

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ env, results }, null, 2));
} else {
  console.log(`elite bench @ ${env.commit} node ${env.node} sdk ${env.stellarSdk}`);
  for (const r of results)
    console.log(`${r.name}: p50=${r.p50Us.toFixed(2)}us p95=${r.p95Us.toFixed(2)}us `
      + `p99=${r.p99Us.toFixed(2)}us ops/s@p50=${r.opsPerSecAtP50} `
      + `(${r.totalOps} ops in ${r.batches} batches of ${r.batch})`);
}

if (process.argv.includes('--write')) {
  const rows = results.map(r =>
    `| ${r.name} | ${r.batch} × ${r.batches} | ${r.p50Us.toFixed(2)} | `
    + `${r.p95Us.toFixed(2)} | ${r.p99Us.toFixed(2)} | ${r.minUs.toFixed(2)} | `
    + `${r.maxUs.toFixed(2)} | ${r.opsPerSecAtP50.toLocaleString('en-US')} |`).join('\n');
  const doc = `# Benchmarks — Elite surfaces (firewall / certificate / XDR inspect)

Generated by \`node scripts/bench-elite.mjs --write\` from an actual run;
re-run it to refresh. Companion to docs/BENCHMARKS.md and
docs/BENCHMARKS-TOP5.md (chain/assurance workloads).

## Environment (this run)

- Date (UTC): ${env.dateUtc}
- Commit: \`${env.commit}\` (working tree may carry uncommitted demo/bench files)
- CPU: ${env.cpu} (${env.coresVisible} cores visible), RAM ${env.totalMemGiB} GiB
- Platform: ${env.platform}
- Node ${env.node}, @stellar/stellar-sdk ${env.stellarSdk}

## Methodology

Fixed deterministic fixture (one unsigned 25 XLM payment envelope,
testnet passphrase, built offline). Each workload: 10 warmup batches
discarded, then the batches below, each timed with
\`performance.now()\`; per-operation latency = batch time / batch size;
p50/p95/p99 are nearest-rank percentiles over batches. Batching keeps
timer resolution and GC noise from dominating microsecond-scale
operations. Workloads: \`evaluateFirewall\` ALLOW path (allowlists +
amount limit + 1 required approval, approval present),
\`verifyCertificate\` (canonical JSON + SHA-256 digest check), and
\`inspectTransaction\` (full SDK XDR parse + intent comparison +
fingerprint). No network, no Horizon, no signing.

## Results (microseconds per operation)

| Workload | Batch × batches | p50 | p95 | p99 | min | max | ops/s @ p50 |
|---|---:|---:|---:|---:|---:|---:|---:|
${rows}

## Honest reading

- Firewall decision and certificate verify are local deterministic
  checks; their cost is negligible next to any network round trip.
  XDR inspect is dominated by SDK envelope parsing and hashing.
- Shared single VM: tail percentiles include scheduler/GC noise from
  neighbouring work; treat p95/p99 as indicative, not an SLO.
- These numbers bound local decision cost only. They say nothing
  about Horizon latency, signing UX, submission, or production
  throughput/capacity, none of which is proven (pilot 0).
`;
  writeFileSync(new URL('../docs/BENCHMARKS-ELITE.md', import.meta.url), doc);
  console.log('wrote docs/BENCHMARKS-ELITE.md');
}

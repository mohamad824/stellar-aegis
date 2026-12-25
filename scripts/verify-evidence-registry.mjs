#!/usr/bin/env node
// Standalone public verification of the Stellar Praesidium Continuous
// Evidence Registry (aegis-anchor v2) on Stellar TESTNET.
//
// Read-only by construction: this script holds no secret, signs
// nothing, and submits nothing. It reads Horizon (transaction status)
// and Soroban RPC (network identity + simulation-only contract reads
// and rejection probes) and compares the live state against the
// deployment record in docs/evidence-registry-testnet.json. Anyone
// can run it; no account, key, or permission is required. The public
// admin/authorizer addresses from the record are used only as
// simulation source accounts, which needs no signature.
//
// Usage:
//   node scripts/verify-evidence-registry.mjs [--json] [--offline]
//   npm run verify:registry
//   npm run verify:registry -- --json
//
// Exit codes (also the final status word printed):
//   0  VERIFIED    live Horizon/RPC data matches the record exactly
//   1  INVALID     a reachable endpoint returned data that disagrees
//                  with the record (treat the claim as false)
//   2  UNVERIFIED  offline, endpoint unreachable, or local record
//                  unreadable — never reported as a pass; re-run when
//                  the network is reachable before citing anything
//
// Environment (optional; defaults are the public testnet endpoints):
//   AEGIS_RPC_URL      default https://soroban-testnet.stellar.org
//   AEGIS_HORIZON_URL  default https://horizon-testnet.stellar.org
//   AEGIS_TIMEOUT_MS   per-request timeout, default 15000
//   AEGIS_REGISTRY_RECORD  path to an alternate deployment record JSON
//                          (same schema), for verifying a future
//                          operational registry instance
//
// An anchor proves a hash was committed at a ledger by the
// then-authorized authorizer. It does not prove the evidence behind
// the hash is correct, complete, or available. Testnet only: testnet
// state can be reset by the network.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
if (args.has('-h') || args.has('--help')) {
  console.log('Usage: node scripts/verify-evidence-registry.mjs [--json] [--offline]');
  console.log('Exit: 0 VERIFIED, 1 INVALID, 2 UNVERIFIED. Read-only; no secret needed.');
  process.exit(0);
}
for (const a of args) {
  if (!['--json', '--offline'].includes(a)) {
    console.error(`verify-evidence-registry: unknown argument: ${a}`);
    process.exit(2);
  }
}
const json = args.has('--json');
const offline = args.has('--offline');
const rpcUrl = process.env.AEGIS_RPC_URL || 'https://soroban-testnet.stellar.org';
const horizonUrl = (process.env.AEGIS_HORIZON_URL
  || 'https://horizon-testnet.stellar.org').replace(/\/$/, '');
const timeoutMs = Number(process.env.AEGIS_TIMEOUT_MS || 15000);
const recordPath = process.env.AEGIS_REGISTRY_RECORD
  ? resolve(process.env.AEGIS_REGISTRY_RECORD)
  : join(ROOT, 'docs', 'evidence-registry-testnet.json');

const checks = [];
let reg = null;

function report(status, extra = {}) {
  const out = {
    status,
    mode: 'continuous-evidence-registry-public-verify',
    network: 'testnet',
    contractId: reg?.contractId ?? null,
    admin: reg?.admin ?? null,
    authorizerAfterRotation: reg?.authorizerAfterRotation ?? null,
    recordPath,
    rpcUrl,
    horizonUrl,
    checks,
    signed: false,
    submitted: false,
    secretUsed: false,
    ...extra,
  };
  if (json) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log(`Stellar Praesidium Evidence Registry public verification: ${status}`);
    if (reg) {
      console.log(`  contract   ${reg.contractId}`);
      console.log(`  admin      ${reg.admin}`);
      console.log(`  authorizer ${reg.authorizerAfterRotation} (after rotation)`);
      for (const e of reg.entries ?? []) {
        console.log(`  entry ${e.index}    ${e.evidenceHash} tx ${e.tx} ledger ${e.ledger}`);
      }
    }
    for (const c of checks) {
      console.log(`  [${c.ok ? 'ok' : 'FAIL'}] ${c.name} — ${c.detail}`);
    }
    if (extra.detail) console.log(`  ${extra.detail}`);
    if (reg) {
      console.log(`  explorer   https://stellar.expert/explorer/testnet/contract/${reg.contractId}`);
    }
    console.log('  Read-only: no secret used, nothing signed or submitted. '
      + 'Testnet only; an anchor proves commitment, not correctness.');
  }
  return out;
}

// A failed comparison against data we actually received is INVALID.
// Transport failure (below) is UNVERIFIED. The two are never merged.
function check(name, ok, detail) {
  checks.push({ name, ok: ok === true, detail });
  if (ok !== true) {
    const e = new Error(`INVALID ${name}: ${detail}`);
    e.invalid = true;
    throw e;
  }
}

const withTimeout = (promise, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(
    () => reject(new Error(`${label} timeout after ${timeoutMs}ms`)), timeoutMs)),
]);

try {
  let S;
  try {
    S = await import('@stellar/stellar-sdk');
  } catch {
    report('UNVERIFIED', {
      detail: 'dependencies not installed; run: npm ci',
    });
    process.exit(2);
  }

  try {
    reg = JSON.parse(readFileSync(recordPath, 'utf8'));
  } catch (e) {
    report('UNVERIFIED', {
      detail: `deployment record unreadable (${recordPath}): ${e.message}`,
    });
    process.exit(2);
  }

  // ---- Local record consistency (no network) ----
  check('record shape',
    reg.network === 'testnet' && reg.contractVersion === 2
      && typeof reg.contractId === 'string' && reg.contractId.length === 56
      && Array.isArray(reg.entries) && reg.entries.length === 2
      && reg.entries[0].submitter === reg.admin
      && reg.entries[0].submitter === reg.initialAuthorizer
      && reg.entries[1].submitter === reg.authorizerAfterRotation
      && reg.admin !== reg.authorizerAfterRotation,
    `contract=${reg.contractId} entries=${reg.entries?.length} `
      + `admin=${reg.admin} authorizer=${reg.authorizerAfterRotation}`);

  // Entry 1 is a continuity test entry whose hash is derived from
  // entry 0; recompute it so the record cannot silently drift.
  const derivedEntry1 = createHash('sha256')
    .update('stellar-praesidium/continuous-evidence-registry/v2:'
      + `${reg.entries[0].evidenceHash}:entry-1`)
    .digest('hex');
  check('entry 1 hash derivation', derivedEntry1 === reg.entries[1].evidenceHash,
    `sha256(v2:<entry0>:entry-1)=${derivedEntry1}`);

  // Entry 0 anchors the evidence chain head recorded locally.
  try {
    const evidence = JSON.parse(
      readFileSync(join(ROOT, 'docs', 'TESTNET-EVIDENCE-10.json'), 'utf8'));
    const head = evidence.chain?.head ?? evidence.summary?.head;
    check('entry 0 == local evidence chain head',
      head === reg.entries[0].evidenceHash,
      `docs/TESTNET-EVIDENCE-10.json chain.head=${head}`);
  } catch (e) {
    if (e.invalid) throw e;
    check('entry 0 == local evidence chain head', false,
      `local evidence unreadable: ${e.message}`);
  }

  if (offline) {
    report('UNVERIFIED', {
      detail: 'offline mode: local record checked only; '
        + 'NOT verified against testnet in this run',
    });
    process.exit(2);
  }

  // ---- Horizon: every submitted transaction in the lifecycle ----
  const txExpect = [
    ['uploadWasm', reg.admin], ['createContract', reg.admin],
    ['anchorEntry0', reg.admin], ['rotateAuthorizer', reg.admin],
    ['anchorEntry1', reg.authorizerAfterRotation],
  ];
  for (const [label, source] of txExpect) {
    const ref = reg.transactions[label];
    const res = await fetch(`${horizonUrl}/transactions/${ref.hash}`,
      { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Horizon HTTP ${res.status} for ${label}`);
    const tx = await res.json();
    check(`horizon ${label}`,
      tx.hash === ref.hash && tx.successful === true
        && tx.ledger === ref.ledger && tx.source_account === source,
      `successful=${tx.successful} ledger=${tx.ledger} source=${tx.source_account}`);
  }

  // ---- Soroban RPC: network identity + public reads (simulation) ----
  const server = new S.rpc.Server(rpcUrl,
    { allowHttp: rpcUrl.startsWith('http://') });
  const net = await withTimeout(server.getNetwork(), 'RPC getNetwork');
  check('rpc network passphrase', net.passphrase === S.Networks.TESTNET,
    `passphrase=${net.passphrase} protocol=${net.protocolVersion}`);
  const health = await withTimeout(server.getHealth(), 'RPC getHealth');
  check('rpc health', health.status === 'healthy',
    `status=${health.status} latestLedger=${health.latestLedger}`);

  const contract = new S.Contract(reg.contractId);
  const accounts = {};
  const simulate = async (source, method, callArgs) => {
    accounts[source] ??= await withTimeout(
      server.getAccount(source), 'RPC getAccount');
    const tx = new S.TransactionBuilder(accounts[source],
      { fee: '100000', networkPassphrase: S.Networks.TESTNET })
      .addOperation(contract.call(method, ...callArgs))
      .setTimeout(60).build();
    // Simulation only: the transaction is never signed or sent.
    return withTimeout(server.simulateTransaction(tx), `RPC simulate ${method}`);
  };
  const read = async (method, callArgs = []) => {
    const sim = await simulate(reg.admin, method, callArgs);
    if (sim.error) throw new Error(`RPC simulate ${method}: ${sim.error}`);
    return S.scValToNative(sim.result.retval);
  };
  const hashArg = (hex) => S.xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'));

  const version = await read('version');
  check('contract version()', version === 2, `version=${version}`);
  const admin = await read('admin');
  check('contract admin()', admin === reg.admin, `admin=${admin}`);
  const authorizer = await read('authorizer');
  check('contract authorizer() after rotation',
    authorizer === reg.authorizerAfterRotation, `authorizer=${authorizer}`);
  const submitter = await read('submitter');
  check('contract submitter() legacy alias', submitter === authorizer,
    `submitter=${submitter}`);

  const count = Number(await read('count'));
  check('contract count()', count >= reg.entries.length, `count=${count}`);

  // Enumerate the whole registry in append order: indexes must be
  // contiguous from 0, hashes unique, and the recorded entries must
  // match their slots exactly. This is the check that needs no
  // indexer and trusts no operator.
  const seen = new Set();
  for (let i = 0; i < count; i += 1) {
    const record = await read('get_by_index',
      [S.nativeToScVal(i, { type: 'u64' })]);
    const hash = record
      ? Buffer.from(record.evidence_hash).toString('hex') : null;
    check(`enumerate get_by_index(${i})`,
      record !== null && Number(record.index) === i && !seen.has(hash),
      `hash=${hash} index=${record?.index} ledger=${record?.ledger} `
        + `submitter=${record?.submitter}`);
    seen.add(hash);
  }
  const pastEnd = await read('get_by_index',
    [S.nativeToScVal(count, { type: 'u64' })]);
  check('get_by_index(count) is empty', pastEnd === null,
    `get_by_index(${count})=${pastEnd}`);

  for (const entry of reg.entries) {
    const record = await read('get', [hashArg(entry.evidenceHash)]);
    const recordHash = record
      ? Buffer.from(record.evidence_hash).toString('hex') : null;
    check(`contract get(entry ${entry.index})`,
      recordHash === entry.evidenceHash
        && Number(record.index) === Number(entry.index)
        && record.ledger === entry.ledger
        && record.network === entry.networkContext
        && record.submitter === entry.submitter,
      `hash=${recordHash} index=${record?.index} ledger=${record?.ledger} `
        + `network=${record?.network} submitter=${record?.submitter}`);
    const has = await read('has', [hashArg(entry.evidenceHash)]);
    check(`contract has(entry ${entry.index})`, has === true, `has=${has}`);
  }

  // ---- Rejection probes (simulation only, never submitted) ----
  // Simulation assumes authorization, so these isolate the contract's
  // own checks: a rotated-away authorizer cannot append, duplicates
  // are rejected forever, and a non-admin cannot rotate.
  const freshHash = createHash('sha256')
    .update('stellar-praesidium/continuous-evidence-registry/v2:'
      + `${reg.entries[0].evidenceHash}:rejection-probe-never-anchored`)
    .digest('hex');
  const anchorArgs = (who, hex) => [
    new S.Address(who).toScVal(), hashArg(hex),
    S.nativeToScVal(reg.entries[0].networkContext, { type: 'symbol' }),
  ];
  const rejected = async (name, source, method, callArgs, code) => {
    const sim = await simulate(source, method, callArgs);
    check(name,
      typeof sim.error === 'string' && sim.error.includes(`Contract, #${code}`),
      `simulation error=${sim.error ?? 'none'} (expected Contract #${code})`);
  };
  await rejected('old authorizer rejected (simulation)', reg.admin,
    'anchor', anchorArgs(reg.admin, freshHash), 1);
  await rejected('duplicate entry 0 rejected (simulation)',
    reg.authorizerAfterRotation, 'anchor',
    anchorArgs(reg.authorizerAfterRotation, reg.entries[0].evidenceHash), 2);
  await rejected('duplicate entry 1 rejected (simulation)',
    reg.authorizerAfterRotation, 'anchor',
    anchorArgs(reg.authorizerAfterRotation, reg.entries[1].evidenceHash), 2);
  await rejected('non-admin rotation rejected (simulation)',
    reg.authorizerAfterRotation, 'rotate_authorizer',
    [new S.Address(reg.authorizerAfterRotation).toScVal(),
      new S.Address(reg.admin).toScVal()], 1);

  report('VERIFIED', { count, latestLedger: health.latestLedger });
  process.exit(0);
} catch (e) {
  if (e.invalid) {
    report('INVALID', { detail: e.message });
    process.exit(1);
  }
  report('UNVERIFIED', {
    detail: `network check failed (${String(e.message).slice(0, 200)}); `
      + 'do not cite the registry as verified from this run',
  });
  process.exit(2);
}

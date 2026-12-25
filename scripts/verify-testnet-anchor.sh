#!/usr/bin/env bash
# Read-only verification of the EXISTING Stellar Praesidium Soroban evidence
# anchor on Stellar TESTNET. This script never deploys, never anchors,
# never signs, and never submits: it reads Horizon + Soroban RPC
# (simulation only) and compares against the pinned reference below.
#
# Usage:
#   scripts/verify-testnet-anchor.sh [--json] [--offline] [--registry]
#
# Default mode verifies the pinned v1 anchor below. --registry instead
# verifies the Continuous Evidence Registry (aegis-anchor v2) deployment
# recorded in docs/evidence-registry-testnet.json: both entries, the
# admin->authorizer rotation, public reads, and simulation-only
# rejection proofs (old authorizer / duplicates / non-admin rotation).
#
# Exit codes:
#   0  VERIFIED   live RPC/Horizon data matches the reference exactly
#   1  MISMATCH   a reachable endpoint returned data that disagrees
#   2  UNVERIFIED network unreachable / --offline (never reported as PASS)
#
# Environment (optional, testnet endpoints only by default):
#   AEGIS_RPC_URL      default https://soroban-testnet.stellar.org
#   AEGIS_HORIZON_URL  default https://horizon-testnet.stellar.org
#   AEGIS_TIMEOUT_MS   per-request timeout, default 15000
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 2

JSON=0
OFFLINE=0
REGISTRY=0
for arg in "$@"; do
  case "$arg" in
    --json) JSON=1 ;;
    --offline) OFFLINE=1 ;;
    --registry) REGISTRY=1 ;;
    -h|--help)
      sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "verify-testnet-anchor: unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

if ! command -v node >/dev/null 2>&1; then
  echo "UNVERIFIED: node is required (see package.json engines)" >&2
  exit 2
fi
if [ ! -d node_modules/@stellar/stellar-sdk ]; then
  echo "UNVERIFIED: dependencies not installed; run: npm ci" >&2
  exit 2
fi

AEGIS_JSON="$JSON" AEGIS_OFFLINE="$OFFLINE" AEGIS_REGISTRY="$REGISTRY" node --input-type=module <<'NODE'
import { readFileSync } from 'node:fs';
import * as S from '@stellar/stellar-sdk';


// ---- Continuous Evidence Registry (v2) mode: --registry ----
if (process.env.AEGIS_REGISTRY === '1') {
  const { createHash } = await import('node:crypto');
  const rpcUrl = process.env.AEGIS_RPC_URL || 'https://soroban-testnet.stellar.org';
  const horizonUrl = (process.env.AEGIS_HORIZON_URL
    || 'https://horizon-testnet.stellar.org').replace(/\/$/, '');
  const timeoutMs = Number(process.env.AEGIS_TIMEOUT_MS || 15000);
  const json = process.env.AEGIS_JSON === '1';
  const offline = process.env.AEGIS_OFFLINE === '1';
  const checks = [];
  let reg = null;
  const report = (status, extra = {}) => {
    const out = {
      status, mode: 'continuous-evidence-registry', network: 'testnet',
      contractId: reg?.contractId ?? null, admin: reg?.admin ?? null,
      authorizerAfterRotation: reg?.authorizerAfterRotation ?? null,
      rpcUrl, horizonUrl, checks, signed: false, submitted: false, ...extra,
    };
    if (json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.log(`Stellar Praesidium Continuous Evidence Registry verification: ${status}`);
      if (reg) {
        console.log(`  contract   ${reg.contractId}`);
        console.log(`  admin      ${reg.admin}`);
        console.log(`  authorizer ${reg.authorizerAfterRotation} (after rotation)`);
        for (const e of reg.entries) {
          console.log(`  entry ${e.index}    ${e.evidenceHash} tx ${e.tx} ledger ${e.ledger}`);
        }
      }
      for (const c of checks) console.log(`  [${c.ok ? 'ok' : 'FAIL'}] ${c.name} — ${c.detail}`);
      if (extra.detail) console.log(`  ${extra.detail}`);
      if (reg) console.log(`  explorer   https://stellar.expert/explorer/testnet/contract/${reg.contractId}`);
      console.log('  Read-only: nothing was signed or submitted. Testnet only; '
        + 'an anchor proves commitment, not correctness of the evidence.');
    }
  };
  const check = (name, ok, detail) => {
    checks.push({ name, ok: ok === true, detail });
    if (ok !== true) {
      const e = new Error(`MISMATCH ${name}: ${detail}`);
      e.mismatch = true;
      throw e;
    }
  };
  const withTimeout = (promise, label) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(
      () => reject(new Error(`${label} timeout after ${timeoutMs}ms`)), timeoutMs)),
  ]);
  try {
    reg = JSON.parse(readFileSync('docs/evidence-registry-testnet.json', 'utf8'));
    check('registry record shape',
      reg.network === 'testnet' && reg.contractVersion === 2
        && Array.isArray(reg.entries) && reg.entries.length === 2
        && reg.entries[0].submitter === reg.admin
        && reg.entries[1].submitter === reg.authorizerAfterRotation
        && reg.admin !== reg.authorizerAfterRotation,
      `contract=${reg.contractId} entries=${reg.entries?.length}`);
    if (offline) {
      report('UNVERIFIED', {
        detail: 'offline mode: local registry record checked only; '
          + 'NOT verified against testnet in this run',
      });
      process.exit(2);
    }
    // Horizon: every submitted transaction.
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
    // RPC: network identity + public reads (simulation only).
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
    const simulate = async (source, method, args) => {
      accounts[source] ??= await withTimeout(server.getAccount(source), 'RPC getAccount');
      const tx = new S.TransactionBuilder(accounts[source],
        { fee: '100000', networkPassphrase: S.Networks.TESTNET })
        .addOperation(contract.call(method, ...args))
        .setTimeout(60).build();
      return withTimeout(server.simulateTransaction(tx), `RPC simulate ${method}`);
    };
    const read = async (method, args = []) => {
      const sim = await simulate(reg.admin, method, args);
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
    check('contract count()', count >= 2, `count=${count}`);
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
          + `submitter=${record?.submitter}`);
      const byIndex = await read('get_by_index',
        [S.nativeToScVal(Number(entry.index), { type: 'u64' })]);
      check(`contract get_by_index(${entry.index})`,
        byIndex !== null
          && Buffer.from(byIndex.evidence_hash).toString('hex') === entry.evidenceHash,
        `hash=${byIndex ? Buffer.from(byIndex.evidence_hash).toString('hex') : null}`);
      const has = await read('has', [hashArg(entry.evidenceHash)]);
      check(`contract has(entry ${entry.index})`, has === true, `has=${has}`);
    }
    // Rejection proofs — simulation only, never sent.
    const freshHash = createHash('sha256')
      .update('stellar-praesidium/continuous-evidence-registry/v2:'
        + `${reg.entries[0].evidenceHash}:rejection-probe-never-anchored`)
      .digest('hex');
    const anchorArgs = (who, hex) => [
      new S.Address(who).toScVal(), hashArg(hex),
      S.nativeToScVal(reg.entries[0].networkContext, { type: 'symbol' }),
    ];
    const rejected = async (name, source, method, args, code) => {
      const sim = await simulate(source, method, args);
      check(name,
        typeof sim.error === 'string' && sim.error.includes(`Contract, #${code}`),
        `simulation error=${sim.error ?? 'none'} (expected code ${code})`);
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
    if (e.mismatch) {
      report('MISMATCH', { detail: e.message });
      process.exit(1);
    }
    report('UNVERIFIED', {
      detail: `registry check failed (${String(e.message).slice(0, 200)}); `
        + 'do not cite the registry as verified from this run',
    });
    process.exit(2);
  }
}

// Pinned reference: the real deployment recorded in
// docs/TESTNET-DEPLOYMENT.md / docs/SOROBAN-ANCHOR.md.
const REF = {
  network: 'testnet',
  passphrase: S.Networks.TESTNET,
  contractId: 'CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB',
  submitter: 'GBLBBXENHRLQ4PPEZUF6M6QQVST2YHBIWM53M6EFIWHC7HDKGAEV2MEY',
  uploadTx: 'de62e05b39b6d3e422da4aadfe35649ccef3eb174783d4ca3461754c3bb5d735',
  uploadLedger: 6427277,
  createTx: 'a404b7455486edb638419da234b1f81098dbc2d95cebea7f0f546c3c7b512bff',
  createLedger: 6427278,
  anchorTx: '721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44',
  anchorLedger: 6427279,
  anchoredHash:
    '39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467',
  index: 0,
  timestamp: 1798160054,
};
const rpcUrl = process.env.AEGIS_RPC_URL || 'https://soroban-testnet.stellar.org';
const horizonUrl = (process.env.AEGIS_HORIZON_URL
  || 'https://horizon-testnet.stellar.org').replace(/\/$/, '');
const timeoutMs = Number(process.env.AEGIS_TIMEOUT_MS || 15000);
const json = process.env.AEGIS_JSON === '1';
const offline = process.env.AEGIS_OFFLINE === '1';
const explorer = {
  contract: `https://stellar.expert/explorer/testnet/contract/${REF.contractId}`,
  anchorTx: `https://stellar.expert/explorer/testnet/tx/${REF.anchorTx}`,
  createTx: `https://stellar.expert/explorer/testnet/tx/${REF.createTx}`,
  uploadTx: `https://stellar.expert/explorer/testnet/tx/${REF.uploadTx}`,
  ledger: `https://stellar.expert/explorer/testnet/ledger/${REF.anchorLedger}`,
  horizonAnchorTx: `${horizonUrl}/transactions/${REF.anchorTx}`,
};

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: ok === true, detail });
  if (ok !== true) {
    const e = new Error(`MISMATCH ${name}: ${detail}`);
    e.mismatch = true;
    throw e;
  }
};
const withTimeout = (promise, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(
    () => reject(new Error(`${label} timeout after ${timeoutMs}ms`)), timeoutMs)),
]);

function report(status, extra = {}) {
  const out = {
    status, network: REF.network, reference: REF, explorer,
    rpcUrl, horizonUrl, checks, signed: false, submitted: false,
    ...extra,
  };
  if (json) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log(`Stellar Praesidium testnet anchor verification: ${status}`);
    console.log(`  contract   ${REF.contractId}`);
    console.log(`  anchor tx  ${REF.anchorTx} (ledger ${REF.anchorLedger})`);
    console.log(`  hash       ${REF.anchoredHash}`);
    for (const c of checks) console.log(`  [${c.ok ? 'ok' : 'FAIL'}] ${c.name} — ${c.detail}`);
    if (extra.detail) console.log(`  ${extra.detail}`);
    console.log(`  explorer   ${explorer.contract}`);
    console.log(`  anchor tx  ${explorer.anchorTx}`);
    console.log('  Read-only: nothing was signed or submitted. Testnet only; '
      + 'an anchor proves commitment, not correctness of the evidence.');
  }
  return out;
}

// Local consistency always runs: anchored hash == evidence chain head.
try {
  const doc = JSON.parse(readFileSync('docs/TESTNET-EVIDENCE-10.json', 'utf8'));
  const head = doc.chain?.head ?? doc.summary?.head;
  check('local evidence head', head === REF.anchoredHash,
    `docs/TESTNET-EVIDENCE-10.json chain.head=${head}`);
} catch (e) {
  if (e.mismatch) { report('MISMATCH', { detail: e.message }); process.exit(1); }
  report('UNVERIFIED', { detail: `local evidence unreadable: ${e.message}` });
  process.exit(2);
}

if (offline) {
  report('UNVERIFIED', {
    detail: 'offline mode: reference + local hash checked only; '
      + 'NOT verified against testnet in this run',
  });
  process.exit(2);
}

try {
  // 1) Horizon: deployment + invocation transactions.
  for (const [label, hash, ledger] of [
    ['upload wasm tx', REF.uploadTx, REF.uploadLedger],
    ['create contract tx', REF.createTx, REF.createLedger],
    ['anchor tx', REF.anchorTx, REF.anchorLedger],
  ]) {
    const res = await fetch(`${horizonUrl}/transactions/${hash}`,
      { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Horizon HTTP ${res.status} for ${label}`);
    const tx = await res.json();
    check(`horizon ${label}`,
      tx.hash === hash && tx.successful === true && tx.ledger === ledger
        && tx.source_account === REF.submitter,
      `successful=${tx.successful} ledger=${tx.ledger} source=${tx.source_account}`);
  }

  // 2) Soroban RPC: network identity, anchor tx status, contract reads.
  const server = new S.rpc.Server(rpcUrl,
    { allowHttp: rpcUrl.startsWith('http://') });
  const net = await withTimeout(server.getNetwork(), 'RPC getNetwork');
  check('rpc network passphrase', net.passphrase === REF.passphrase,
    `passphrase=${net.passphrase} protocol=${net.protocolVersion}`);
  const health = await withTimeout(server.getHealth(), 'RPC getHealth');
  check('rpc health', health.status === 'healthy',
    `status=${health.status} latestLedger=${health.latestLedger}`);
  const rpcTx = await withTimeout(server.getTransaction(REF.anchorTx),
    'RPC getTransaction');
  check('rpc anchor tx', rpcTx.status === 'SUCCESS'
      && rpcTx.ledger === REF.anchorLedger,
    `status=${rpcTx.status} ledger=${rpcTx.ledger}`);

  const contract = new S.Contract(REF.contractId);
  const hashArg = S.xdr.ScVal.scvBytes(Buffer.from(REF.anchoredHash, 'hex'));
  // Simulation source only; no signature is produced or needed.
  const account = await withTimeout(server.getAccount(REF.submitter),
    'RPC getAccount');
  const simulate = async (method, args) => {
    const tx = new S.TransactionBuilder(account,
      { fee: '100000', networkPassphrase: REF.passphrase })
      .addOperation(contract.call(method, ...args))
      .setTimeout(60).build();
    return withTimeout(server.simulateTransaction(tx),
      `RPC simulate ${method}`);
  };
  const read = async (method, args) => {
    const sim = await simulate(method, args);
    if (sim.error) throw new Error(`RPC simulate ${method}: ${sim.error}`);
    return S.scValToNative(sim.result.retval);
  };

  const record = await read('get', [hashArg]);
  const recordHash = record
    ? Buffer.from(record.evidence_hash).toString('hex') : null;
  check('contract get(anchoredHash)', recordHash === REF.anchoredHash
      && Number(record.index) === REF.index
      && record.ledger === REF.anchorLedger
      && Number(record.timestamp) === REF.timestamp
      && record.network === REF.network
      && record.submitter === REF.submitter,
    `hash=${recordHash} index=${record?.index} ledger=${record?.ledger} `
      + `timestamp=${record?.timestamp} network=${record?.network} `
      + `submitter=${record?.submitter}`);
  const count = Number(await read('count', []));
  check('contract count()', count >= 1, `count=${count}`);
  const has = await read('has', [hashArg]);
  check('contract has(anchoredHash)', has === true, `has=${has}`);
  const submitter = await read('submitter', []);
  check('contract submitter()', submitter === REF.submitter,
    `submitter=${submitter}`);

  // 3) Duplicate anchor must be rejected — simulation only, never sent.
  const dup = await simulate('anchor', [
    new S.Address(REF.submitter).toScVal(), hashArg,
    S.nativeToScVal(REF.network, { type: 'symbol' }),
  ]);
  check('duplicate anchor rejected (simulation)',
    typeof dup.error === 'string' && dup.error.includes('Contract, #2'),
    `simulation error=${dup.error ?? 'none'} (AlreadyAnchored = code 2)`);

  report('VERIFIED', { count, latestLedger: health.latestLedger });
  process.exit(0);
} catch (e) {
  if (e.mismatch) {
    report('MISMATCH', { detail: e.message });
    process.exit(1);
  }
  // Reachable-but-wrong data is MISMATCH above; transport failure is
  // UNVERIFIED. Neither is ever upgraded to VERIFIED.
  report('UNVERIFIED', {
    detail: `network check failed (${String(e.message).slice(0, 200)}); `
      + 'do not cite the anchor as verified from this run',
  });
  process.exit(2);
}
NODE

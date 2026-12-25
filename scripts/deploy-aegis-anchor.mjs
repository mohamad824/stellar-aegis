#!/usr/bin/env node
// Deploy the Stellar Praesidium Continuous Evidence Registry (Soroban
// aegis-anchor v2) to Stellar TESTNET and prove the full lifecycle:
//
//   1. upload wasm + create contract (constructor arg = admin, who is
//      also the initial authorizer, exactly as in v1)
//   2. anchor evidence entry 0 (initial authorizer)
//   3. admin rotates the authorizer to a fresh operational key
//      (`rotate_authorizer`)
//   4. the NEW authorizer appends evidence entry 1
//   5. public verification reads over RPC simulation (version / admin /
//      authorizer / count / get / get_by_index / has) — no authorization
//   6. rejection proofs by simulation only (never submitted): the old
//      authorizer anchoring a fresh hash -> Unauthorized (Contract #1),
//      duplicate/replayed hashes -> AlreadyAnchored (Contract #2), and a
//      non-admin rotation attempt -> Unauthorized (Contract #1)
//   7. Horizon confirmation that every submitted tx succeeded
//
// Usage:
//   node scripts/deploy-aegis-anchor.mjs [--write-evidence [path]]
//
//   --write-evidence   also write the JSON summary (public data only) to
//                      `path` (default docs/evidence-registry-testnet.json)
//
// Environment (all optional):
//   AEGIS_ANCHOR_SECRET   Secret key (S...) of the admin/deployer. If
//                         unset, an ephemeral keypair is generated in
//                         memory and funded via Friendbot. Either way the
//                         rotated-to authorizer is a fresh ephemeral
//                         keypair; its secret is never printed or stored,
//                         so after this script only the admin can rotate
//                         authorization to a new operational key.
//   AEGIS_ANCHOR_WASM     Path to aegis_anchor.wasm
//                         (default: contracts/aegis-anchor/target/
//                          wasm32v1-none/release/aegis_anchor.wasm)
//   AEGIS_EVIDENCE_HASH   64-hex evidence hash for entry 0
//                         (default: chain.head of docs/TESTNET-EVIDENCE-10.json)
//   AEGIS_EVIDENCE_HASH_2 64-hex evidence hash for entry 1 (default:
//                         sha256 of a labelled derivation from entry 0 —
//                         a registry-continuity test entry, not new
//                         evidence; see docs/CONTINUOUS-EVIDENCE-REGISTRY.md)
//   AEGIS_NETWORK_CONTEXT Network label stored with entries (default "testnet")
//   AEGIS_RPC_URL         Soroban RPC endpoint
//                         (default https://soroban-testnet.stellar.org)
//   AEGIS_HORIZON_URL     Horizon endpoint
//                         (default https://horizon-testnet.stellar.org)
//
// Testnet only: the network passphrase is pinned to Networks.TESTNET.
// Prints a JSON summary (public data only: addresses, tx hashes,
// contract ID — never secrets). Exits non-zero if any check fails.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import {
  Address,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const RPC_URL = process.env.AEGIS_RPC_URL || 'https://soroban-testnet.stellar.org';
const HORIZON_URL = (process.env.AEGIS_HORIZON_URL || 'https://horizon-testnet.stellar.org')
  .replace(/\/$/, '');
const NETWORK_PASSPHRASE = Networks.TESTNET; // pinned: testnet only
const WASM_PATH =
  process.env.AEGIS_ANCHOR_WASM ||
  join(root, 'contracts/aegis-anchor/target/wasm32v1-none/release/aegis_anchor.wasm');
const NETWORK_CONTEXT = process.env.AEGIS_NETWORK_CONTEXT || 'testnet';

let writeEvidencePath = null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--write-evidence') {
    writeEvidencePath =
      argv[i + 1] && !argv[i + 1].startsWith('--')
        ? argv[(i += 1)]
        : join(root, 'docs/evidence-registry-testnet.json');
  } else if (argv[i] === '-h' || argv[i] === '--help') {
    console.log('Usage: node scripts/deploy-aegis-anchor.mjs [--write-evidence [path]]');
    process.exit(0);
  } else {
    console.error(`deploy-aegis-anchor: unknown argument: ${argv[i]}`);
    process.exit(2);
  }
}

function evidenceHashHex() {
  if (process.env.AEGIS_EVIDENCE_HASH) return process.env.AEGIS_EVIDENCE_HASH.trim().toLowerCase();
  const doc = JSON.parse(readFileSync(join(root, 'docs/TESTNET-EVIDENCE-10.json'), 'utf8'));
  const head = doc?.chain?.head;
  if (!head) throw new Error('docs/TESTNET-EVIDENCE-10.json has no chain.head');
  return head.toLowerCase();
}

function derivedHash(label, baseHex) {
  return createHash('sha256')
    .update(`stellar-praesidium/continuous-evidence-registry/v2:${baseHex}:${label}`)
    .digest('hex');
}

const hash0Hex = evidenceHashHex();
const hash1Hex = process.env.AEGIS_EVIDENCE_HASH_2
  ? process.env.AEGIS_EVIDENCE_HASH_2.trim().toLowerCase()
  : derivedHash('entry-1', hash0Hex);
// Fresh, never-anchored hash used only to prove the old authorizer is
// rejected for authorization (not for duplication).
const freshHashHex = derivedHash('rejection-probe-never-anchored', hash0Hex);
for (const [label, h] of [['entry 0', hash0Hex], ['entry 1', hash1Hex]]) {
  if (!/^[0-9a-f]{64}$/.test(h) || /^0+$/.test(h)) {
    throw new Error(`invalid evidence hash (${label}): ${h}`);
  }
}
if (hash0Hex === hash1Hex) throw new Error('entry 0 and entry 1 hashes must differ');

const server = new rpc.Server(RPC_URL);

async function fundIfNeeded(publicKey) {
  try {
    await server.getAccount(publicKey);
    return null; // already funded
  } catch {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(publicKey)}`);
    if (!res.ok) throw new Error(`friendbot failed: HTTP ${res.status}`);
    const body = await res.json();
    return body.hash ?? null;
  }
}

async function submit(keypair, operation, label) {
  const account = await server.getAccount(keypair.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: '100000',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(180)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(keypair);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') {
    throw new Error(`${label}: send rejected ${JSON.stringify(sent.errorResult ?? sent)}`);
  }
  const deadline = Date.now() + 120_000;
  for (;;) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === 'SUCCESS') return { hash: sent.hash, ledger: got.ledger ?? null, result: got };
    if (got.status === 'FAILED') throw new Error(`${label}: tx ${sent.hash} failed on-chain`);
    if (Date.now() > deadline) throw new Error(`${label}: tx ${sent.hash} not confirmed in 120s`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function simulate(sourcePublicKey, operation) {
  const account = await server.getAccount(sourcePublicKey);
  const tx = new TransactionBuilder(account, {
    fee: '100000',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  return server.simulateTransaction(tx);
}

function nativeReturn(result) {
  return result?.returnValue ? scValToNative(result.returnValue) : null;
}

function jsonSafe(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return Buffer.from(value).toString('hex');
  }
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, jsonSafe(v)]));
  }
  return value;
}

async function horizonTx(hash) {
  // Horizon can lag RPC by a ledger or two; retry briefly.
  let lastError = null;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const res = await fetch(`${HORIZON_URL}/transactions/${hash}`);
      if (res.ok) return await res.json();
      lastError = new Error(`Horizon HTTP ${res.status}`);
      if (res.status !== 404) break;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw lastError ?? new Error(`Horizon lookup failed for ${hash}`);
}

async function main() {
  const ephemeralAdmin = !process.env.AEGIS_ANCHOR_SECRET;
  const adminKeypair = ephemeralAdmin
    ? Keypair.random()
    : Keypair.fromSecret(process.env.AEGIS_ANCHOR_SECRET.trim());
  const admin = adminKeypair.publicKey();
  // Fresh operational authorizer the admin rotates to. Ephemeral by
  // design for this testnet proof: secret stays in memory only and is
  // discarded when the process exits.
  const authorizerKeypair = Keypair.random();
  const authorizer = authorizerKeypair.publicKey();

  const adminFriendbotHash = await fundIfNeeded(admin);
  const authorizerFriendbotHash = await fundIfNeeded(authorizer);

  const wasm = readFileSync(WASM_PATH);
  const upload = await submit(adminKeypair, Operation.uploadContractWasm({ wasm }), 'upload wasm');
  const wasmHash = Buffer.from(nativeReturn(upload.result)).toString('hex');

  const create = await submit(
    adminKeypair,
    Operation.createCustomContract({
      address: Address.fromString(admin),
      wasmHash: Buffer.from(wasmHash, 'hex'),
      salt: randomBytes(32),
      constructorArgs: [new Address(admin).toScVal()],
    }),
    'create contract',
  );
  const contractId = nativeReturn(create.result);
  const contract = new Contract(contractId);
  const networkArg = () => nativeToScVal(NETWORK_CONTEXT, { type: 'symbol' });
  const hashArg = (hex) => xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'));
  const anchorOp = (who, hex) =>
    contract.call('anchor', new Address(who).toScVal(), hashArg(hex), networkArg());

  // Entry 0 by the initial authorizer (= admin, v1-style).
  const anchor0 = await submit(adminKeypair, anchorOp(admin, hash0Hex), 'anchor entry 0');
  const record0FromTx = jsonSafe(nativeReturn(anchor0.result));

  // Admin rotates authorization to the operational authorizer key.
  const rotate = await submit(
    adminKeypair,
    contract.call('rotate_authorizer', new Address(admin).toScVal(), new Address(authorizer).toScVal()),
    'rotate authorizer',
  );

  // Entry 1 appended by the NEW authorizer; indexes continue across rotation.
  const anchor1 = await submit(authorizerKeypair, anchorOp(authorizer, hash1Hex), 'anchor entry 1');
  const record1FromTx = jsonSafe(nativeReturn(anchor1.result));

  // Public verification reads (simulation only: no signature, no fee,
  // callable by anyone with any funded testnet source account).
  async function read(method, args = []) {
    const sim = await simulate(admin, contract.call(method, ...args));
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${method} simulation failed: ${sim.error}`);
    return jsonSafe(scValToNative(sim.result.retval));
  }
  const version = await read('version');
  const adminRead = await read('admin');
  const authorizerRead = await read('authorizer');
  const submitterRead = await read('submitter');
  const count = await read('count');
  const record0 = await read('get', [hashArg(hash0Hex)]);
  const record1 = await read('get', [hashArg(hash1Hex)]);
  const byIndex0 = await read('get_by_index', [nativeToScVal(0, { type: 'u64' })]);
  const byIndex1 = await read('get_by_index', [nativeToScVal(1, { type: 'u64' })]);
  const byIndex2 = await read('get_by_index', [nativeToScVal(2, { type: 'u64' })]);
  const has0 = await read('has', [hashArg(hash0Hex)]);
  const has1 = await read('has', [hashArg(hash1Hex)]);

  // Rejection proofs — simulation only, never submitted. Soroban
  // simulation assumes authorization, so these isolate the contract's
  // own authorization/duplicate checks (error codes 1 and 2).
  async function rejectionProof(source, operation, expectedCode) {
    const sim = await simulate(source, operation);
    const error = rpc.Api.isSimulationError(sim) ? String(sim.error) : null;
    return {
      method: 'rpc-simulation (not submitted)',
      expectedErrorCode: expectedCode,
      rejected: error !== null && error.includes(`Contract, #${expectedCode}`),
      simulationError: error ? error.slice(0, 300) : null,
    };
  }
  const rejectionProofs = {
    oldAuthorizerAnchorsFreshHash: await rejectionProof(admin, anchorOp(admin, freshHashHex), 1),
    duplicateEntry0ByNewAuthorizer: await rejectionProof(authorizer, anchorOp(authorizer, hash0Hex), 2),
    duplicateEntry1ByNewAuthorizer: await rejectionProof(authorizer, anchorOp(authorizer, hash1Hex), 2),
    nonAdminRotatesAuthorizer: await rejectionProof(
      authorizer,
      contract.call(
        'rotate_authorizer',
        new Address(authorizer).toScVal(),
        new Address(admin).toScVal(),
      ),
      1,
    ),
  };

  // Horizon confirmation of every submitted transaction.
  const submitted = [
    ['uploadWasm', upload, admin],
    ['createContract', create, admin],
    ['anchorEntry0', anchor0, admin],
    ['rotateAuthorizer', rotate, admin],
    ['anchorEntry1', anchor1, authorizer],
  ];
  const horizonChecks = [];
  for (const [label, tx, source] of submitted) {
    const h = await horizonTx(tx.hash);
    horizonChecks.push({
      label,
      hash: tx.hash,
      ledger: h.ledger,
      successful: h.successful === true,
      sourceAccount: h.source_account,
      matchesRpc: h.hash === tx.hash && h.ledger === tx.ledger && h.source_account === source,
    });
  }

  const recordOk = (record, hex, who, index) =>
    record?.evidence_hash === hex &&
    record?.network === NETWORK_CONTEXT &&
    record?.submitter === who &&
    record?.index === String(index);
  const verified =
    version === 2 &&
    adminRead === admin &&
    authorizerRead === authorizer &&
    submitterRead === authorizer &&
    count === '2' &&
    recordOk(record0, hash0Hex, admin, 0) &&
    recordOk(record1, hash1Hex, authorizer, 1) &&
    JSON.stringify(byIndex0) === JSON.stringify(record0) &&
    JSON.stringify(byIndex1) === JSON.stringify(record1) &&
    byIndex2 === null &&
    has0 === true &&
    has1 === true &&
    Object.values(rejectionProofs).every((p) => p.rejected) &&
    horizonChecks.every((c) => c.successful && c.matchesRpc);

  const txSummary = (tx) => ({
    hash: tx.hash,
    ledger: tx.ledger,
    explorer: `https://stellar.expert/explorer/testnet/tx/${tx.hash}`,
    horizon: `${HORIZON_URL}/transactions/${tx.hash}`,
  });
  const summary = {
    schema: 'stellar-praesidium/continuous-evidence-registry-testnet/v1',
    network: 'testnet',
    rpc: RPC_URL,
    horizon: HORIZON_URL,
    deployedAt: new Date().toISOString(),
    contractVersion: version,
    contractId,
    contractExplorer: `https://stellar.expert/explorer/testnet/contract/${contractId}`,
    admin,
    initialAuthorizer: admin,
    authorizerAfterRotation: authorizer,
    ephemeralAdmin,
    ephemeralAuthorizerAfterRotation: true,
    secretsPrintedOrStored: false,
    friendbot: { adminTx: adminFriendbotHash, authorizerTx: authorizerFriendbotHash },
    wasmPath: relative(root, WASM_PATH),
    wasmBytes: wasm.length,
    wasmHash,
    transactions: {
      uploadWasm: txSummary(upload),
      createContract: txSummary(create),
      anchorEntry0: txSummary(anchor0),
      rotateAuthorizer: txSummary(rotate),
      anchorEntry1: txSummary(anchor1),
    },
    entries: [
      {
        index: '0',
        evidenceHash: hash0Hex,
        evidenceSource: process.env.AEGIS_EVIDENCE_HASH
          ? 'AEGIS_EVIDENCE_HASH env'
          : 'docs/TESTNET-EVIDENCE-10.json chain.head',
        networkContext: NETWORK_CONTEXT,
        submitter: admin,
        tx: anchor0.hash,
        ledger: anchor0.ledger,
        recordFromTx: record0FromTx,
        verifiedRecord: record0,
      },
      {
        index: '1',
        evidenceHash: hash1Hex,
        evidenceSource: process.env.AEGIS_EVIDENCE_HASH_2
          ? 'AEGIS_EVIDENCE_HASH_2 env'
          : 'sha256("stellar-praesidium/continuous-evidence-registry/v2:'
            + '<entry0Hash>:entry-1") — registry-continuity test entry, not new evidence',
        networkContext: NETWORK_CONTEXT,
        submitter: authorizer,
        tx: anchor1.hash,
        ledger: anchor1.ledger,
        recordFromTx: record1FromTx,
        verifiedRecord: record1,
      },
    ],
    publicReads: {
      version,
      admin: adminRead,
      authorizer: authorizerRead,
      submitterLegacyAlias: submitterRead,
      count,
      getByIndex0: byIndex0,
      getByIndex1: byIndex1,
      getByIndex2PastEnd: byIndex2,
      hasEntry0: has0,
      hasEntry1: has1,
    },
    rejectionProofs,
    horizonChecks,
    verified,
    notes:
      'Testnet only. Admin and rotated-to authorizer keys were ephemeral '
      + '(Friendbot-funded, in-memory only, discarded at process exit) '
      + 'unless AEGIS_ANCHOR_SECRET supplied the admin. Anchoring proves '
      + 'commitment of a hash at a ledger, not correctness of evidence.',
  };

  console.log(JSON.stringify(summary, null, 2));
  if (writeEvidencePath) {
    writeFileSync(writeEvidencePath, `${JSON.stringify(summary, null, 2)}\n`);
    console.error(`deploy-aegis-anchor: wrote ${writeEvidencePath} (verified=${verified})`);
  }
  if (!verified) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`deploy-aegis-anchor: ${err.message}`);
  process.exit(1);
});

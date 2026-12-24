#!/usr/bin/env node
// Deploy the Aegis Soroban evidence anchor to Stellar TESTNET and anchor
// one evidence hash, then verify it back over RPC.
//
// Usage:
//   node scripts/deploy-aegis-anchor.mjs
//
// Environment (all optional):
//   AEGIS_ANCHOR_SECRET   Secret key (S...) of the deployer/authorized
//                         submitter. If unset, an ephemeral keypair is
//                         generated in memory and funded via Friendbot;
//                         the secret is never printed or written to disk.
//   AEGIS_ANCHOR_WASM     Path to aegis_anchor.wasm
//                         (default: contracts/aegis-anchor/target/
//                          wasm32v1-none/release/aegis_anchor.wasm)
//   AEGIS_EVIDENCE_HASH   64-hex evidence hash to anchor
//                         (default: chain.head of docs/TESTNET-EVIDENCE-10.json)
//   AEGIS_NETWORK_CONTEXT Network label stored with the anchor (default "testnet")
//   AEGIS_RPC_URL         Soroban RPC endpoint
//                         (default https://soroban-testnet.stellar.org)
//
// Testnet only: the network passphrase is pinned to Networks.TESTNET and
// the script refuses any other. Prints a JSON summary (public data only).

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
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
const NETWORK_PASSPHRASE = Networks.TESTNET; // pinned: testnet only
const WASM_PATH =
  process.env.AEGIS_ANCHOR_WASM ||
  join(root, 'contracts/aegis-anchor/target/wasm32v1-none/release/aegis_anchor.wasm');
const NETWORK_CONTEXT = process.env.AEGIS_NETWORK_CONTEXT || 'testnet';

function evidenceHashHex() {
  if (process.env.AEGIS_EVIDENCE_HASH) return process.env.AEGIS_EVIDENCE_HASH.trim().toLowerCase();
  const doc = JSON.parse(readFileSync(join(root, 'docs/TESTNET-EVIDENCE-10.json'), 'utf8'));
  const head = doc?.chain?.head;
  if (!head) throw new Error('docs/TESTNET-EVIDENCE-10.json has no chain.head');
  return head.toLowerCase();
}

const hashHex = evidenceHashHex();
if (!/^[0-9a-f]{64}$/.test(hashHex) || /^0+$/.test(hashHex)) {
  throw new Error(`invalid evidence hash: ${hashHex}`);
}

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
    if (got.status === 'SUCCESS') return { hash: sent.hash, result: got };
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

async function main() {
  const ephemeral = !process.env.AEGIS_ANCHOR_SECRET;
  const keypair = ephemeral
    ? Keypair.random()
    : Keypair.fromSecret(process.env.AEGIS_ANCHOR_SECRET.trim());
  const deployer = keypair.publicKey();

  const friendbotHash = await fundIfNeeded(deployer);

  const wasm = readFileSync(WASM_PATH);
  const upload = await submit(
    keypair,
    Operation.uploadContractWasm({ wasm }),
    'upload wasm',
  );
  const wasmHash = Buffer.from(nativeReturn(upload.result)).toString('hex');

  const create = await submit(
    keypair,
    Operation.createCustomContract({
      address: Address.fromString(deployer),
      wasmHash: Buffer.from(wasmHash, 'hex'),
      salt: randomBytes(32),
      constructorArgs: [new Address(deployer).toScVal()],
    }),
    'create contract',
  );
  const contractId = nativeReturn(create.result);
  const contract = new Contract(contractId);

  const hashArg = xdr.ScVal.scvBytes(Buffer.from(hashHex, 'hex'));
  const anchorOp = () =>
    contract.call(
      'anchor',
      new Address(deployer).toScVal(),
      hashArg,
      nativeToScVal(NETWORK_CONTEXT, { type: 'symbol' }),
    );
  const anchor = await submit(keypair, anchorOp(), 'anchor evidence hash');

  // Verify back over RPC (simulation = read-only, no tx, no fee).
  const getSim = await simulate(deployer, contract.call('get', hashArg));
  if (rpc.Api.isSimulationError(getSim)) throw new Error(`get simulation failed: ${getSim.error}`);
  const record = jsonSafe(scValToNative(getSim.result.retval));

  const countSim = await simulate(deployer, contract.call('count'));
  if (rpc.Api.isSimulationError(countSim)) {
    throw new Error(`count simulation failed: ${countSim.error}`);
  }
  const count = jsonSafe(scValToNative(countSim.result.retval));

  // A duplicate anchor of the same hash must be rejected (simulation only).
  const dupSim = await simulate(deployer, anchorOp());
  const duplicateRejected = rpc.Api.isSimulationError(dupSim);

  const verified =
    record?.evidence_hash === hashHex &&
    record?.network === NETWORK_CONTEXT &&
    record?.submitter === deployer &&
    count === '1' &&
    duplicateRejected;

  console.log(
    JSON.stringify(
      {
        network: 'testnet',
        rpc: RPC_URL,
        deployer,
        ephemeralDeployer: ephemeral,
        friendbotHash,
        wasmPath: WASM_PATH,
        wasmBytes: wasm.length,
        wasmHash,
        uploadTx: upload.hash,
        createTx: create.hash,
        contractId,
        evidenceHash: hashHex,
        evidenceSource: process.env.AEGIS_EVIDENCE_HASH
          ? 'AEGIS_EVIDENCE_HASH env'
          : 'docs/TESTNET-EVIDENCE-10.json chain.head',
        networkContext: NETWORK_CONTEXT,
        anchorTx: anchor.hash,
        anchorLedger: anchor.result.ledger ?? null,
        verifiedRecord: record,
        count,
        duplicateAnchorRejectedInSimulation: duplicateRejected,
        verified,
      },
      null,
      2,
    ),
  );
  if (!verified) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`deploy-aegis-anchor: ${err.message}`);
  process.exit(1);
});

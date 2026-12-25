#!/usr/bin/env node
// x402 live testnet E2E (26 Dec 2026, approved by Zul): real settle
// through the OpenZeppelin Channels facilitator on Stellar testnet,
// with Praesidium assurance around it (preflight -> validate ->
// duplicate reservation -> settle classification -> Horizon ledger
// verification). This upgrades x402 from mapping-only (see
// docs/MPP-X402-AUDIT-20261225.md) to a demonstrated facilitator
// interop on testnet — operator-run, disposable accounts, own issued
// testnet USDC bought on the testnet DEX with friendbot XLM (the
// hosted facilitator rejects other assets with unsupported_asset —
// verified 26 Dec 2026 with an own-issued SAC asset; Circle faucet
// needs a human captcha). Not production,
// not a customer pilot, pilot count stays 0.
//
// API key: generated fresh from the public testnet endpoint (or taken
// from OZ_X402_API_KEY) and held in memory only — never printed,
// never written to disk or repo. Disposable account secrets likewise
// exist only in this process.
//
// Usage: node scripts/x402-live-testnet.mjs [--write]
//   --write  also writes docs/X402-LIVE-TESTNET-20261226.json
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as StellarSdk from '@stellar/stellar-sdk';
import { ExactStellarScheme, createEd25519Signer } from '@x402/stellar';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { DuplicateGuard, MemoryGuardStore, reservePlan,
  validatePaymentInput, x402RequirementToPreflight, x402SettleToRecovery }
  from '../src/index.mjs';

export const FACILITATOR_URL = 'https://channels.openzeppelin.com/x402/testnet';
export const KEY_GEN_URL = 'https://channels.openzeppelin.com/testnet/gen';
export const HORIZON = 'https://horizon-testnet.stellar.org';
export const RPC_URL = 'https://soroban-testnet.stellar.org';
export const ASSET_CODE = 'USDC';
export const ASSET_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
export const ASSET_SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
export const AMOUNT_DECIMAL = '0.1';
export const DECIMALS = 7;

// Decimal string -> atomic units string, exact (no floats).
export function toAtomic(decimal, decimals = DECIMALS) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(decimal).trim());
  if (!m) throw new Error(`bad decimal amount: ${decimal}`);
  const frac = (m[2] || '').padEnd(decimals, '0');
  if (frac.length > decimals) throw new Error(`too many decimals: ${decimal}`);
  return (BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac || '0')).toString();
}

// Evidence must never carry secrets: strip anything that looks like an
// API key, a Stellar secret seed, or an auth header before writing.
export function redactEvidence(value) {
  if (Array.isArray(value)) return value.map(redactEvidence);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/api[-_]?key|secret|authorization|private/i.test(k)) continue;
      out[k] = redactEvidence(v);
    }
    return out;
  }
  if (typeof value === 'string' && /^S[A-Z2-7]{55}$/.test(value)) return '<redacted>';
  return value;
}

const horizon = new StellarSdk.Horizon.Server(HORIZON);
const PASSPHRASE = StellarSdk.Networks.TESTNET;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function friendbot(pub) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(pub)}`);
  if (!r.ok) throw new Error(`friendbot failed for ${pub}: HTTP ${r.status}`);
  return r.json();
}

async function submitClassic(kp, ops) {
  const account = await horizon.loadAccount(kp.publicKey());
  const builder = new StellarSdk.TransactionBuilder(account,
    { fee: StellarSdk.BASE_FEE, networkPassphrase: PASSPHRASE });
  for (const op of ops) builder.addOperation(op);
  const tx = builder.setTimeout(120).build();
  tx.sign(kp);
  return horizon.submitTransaction(tx);
}

async function assetBalance(pub) {
  const acct = await horizon.loadAccount(pub);
  const line = acct.balances.find((b) => b.asset_code === ASSET_CODE && b.asset_issuer === ASSET_ISSUER);
  return line ? line.balance : null;
}

export async function runX402Live() {
  const startedAt = new Date().toISOString();
  // 1. Facilitator API key: env or fresh public testnet key, memory only.
  let apiKey = process.env.OZ_X402_API_KEY || null;
  let keySource = 'env OZ_X402_API_KEY';
  if (!apiKey) {
    const gen = await fetch(KEY_GEN_URL);
    if (!gen.ok) throw new Error(`key generation failed: HTTP ${gen.status}`);
    apiKey = (await gen.json()).apiKey;
    if (!apiKey) throw new Error('key generation returned no apiKey');
    keySource = 'fresh public testnet key (in-memory only, not stored)';
  }
  const auth = { Authorization: `Bearer ${apiKey}` };
  const facilitator = new HTTPFacilitatorClient({
    url: FACILITATOR_URL,
    createAuthHeaders: async () => ({ verify: auth, settle: auth, supported: auth }),
  });
  const supported = await facilitator.getSupported();
  const kind = (supported.kinds || []).find((k) =>
    k.scheme === 'exact' && k.network === 'stellar:testnet' && k.x402Version === 2);
  if (!kind) throw new Error(`facilitator does not offer exact/stellar:testnet/v2: ${JSON.stringify(supported).slice(0, 300)}`);

  // 2. Disposable testnet accounts; payer buys testnet USDC on the
  //    testnet DEX with friendbot XLM (path payment, min received set).
  const payer = StellarSdk.Keypair.random();
  const payee = StellarSdk.Keypair.random();
  for (const kp of [payer, payee]) await friendbot(kp.publicKey());
  const asset = new StellarSdk.Asset(ASSET_CODE, ASSET_ISSUER);
  const sacId = ASSET_SAC;
  await submitClassic(payer, [StellarSdk.Operation.changeTrust({ asset })]);
  await submitClassic(payee, [StellarSdk.Operation.changeTrust({ asset })]);
  const buy = await submitClassic(payer, [StellarSdk.Operation.pathPaymentStrictSend({
    sendAsset: StellarSdk.Asset.native(), sendAmount: '10',
    destination: payer.publicKey(), destAsset: asset, destMin: '1', path: [] })]);
  const payeeBefore = await assetBalance(payee.publicKey());
  const payerBefore = await assetBalance(payer.publicKey());

  // 3. Praesidium assurance BEFORE any signing: map -> validate -> reserve.
  const idempotencyKey = `x402-live-${Date.now()}`;
  const preflight = x402RequirementToPreflight({
    payTo: payee.publicKey(), amount: AMOUNT_DECIMAL,
    assetCode: ASSET_CODE, assetIssuer: ASSET_ISSUER,
    memo: 'x402-live', nonce: idempotencyKey });
  const validation = validatePaymentInput(preflight);
  if (!validation.ok) throw new Error(`preflight validation failed: ${JSON.stringify(validation.errors)}`);
  const payout = { sender: payer.publicKey(), destination: payee.publicKey(),
    asset: validation.asset, amount: AMOUNT_DECIMAL, memo: 'x402-live', idempotencyKey };
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const plan = { sender: payer.publicKey(),
    steps: [{ step: 1, signer: payer.publicKey(), payments: [payout] }] };
  const reserved = reservePlan(plan, guard, 'x402-operator');
  const duplicate = reservePlan(plan, guard, 'x402-operator');
  if (!reserved.reserved || duplicate.reserved) {
    throw new Error('duplicate reservation guard did not behave exactly-once');
  }

  // 4. Real x402 exact payload (payer signs Soroban auth entry only),
  //    facilitator verify + settle.
  const requirements = {
    scheme: 'exact', network: 'stellar:testnet',
    amount: toAtomic(AMOUNT_DECIMAL), asset: sacId,
    payTo: payee.publicKey(), maxTimeoutSeconds: 300,
    extra: { areFeesSponsored: true },
  };
  const scheme = new ExactStellarScheme(createEd25519Signer(payer.secret(), 'stellar:testnet'));
  const partial = await scheme.createPaymentPayload(2, requirements);
  const paymentPayload = { x402Version: 2, accepted: requirements, payload: partial.payload };
  const verify = await facilitator.verify(paymentPayload, requirements);
  if (!verify.isValid) throw new Error(`facilitator verify rejected: ${JSON.stringify(verify).slice(0, 400)}`);
  const settle = await facilitator.settle(paymentPayload, requirements);
  const recovery = x402SettleToRecovery(settle);
  if (!settle.success || !settle.transaction) {
    throw new Error(`facilitator settle failed: ${JSON.stringify(settle).slice(0, 400)}`);
  }

  // 5. Replay the same payload: auth-entry nonce is single-use, the
  //    facilitator must refuse a second settle (recorded, not fatal
  //    to have it refused — fatal if it settles twice).
  let replay;
  try {
    const again = await facilitator.settle(paymentPayload, requirements);
    replay = { success: again.success === true, transaction: again.transaction || null,
      errorReason: again.errorReason || null };
  } catch (e) {
    replay = { success: false, transaction: null, errorReason: String(e.message || e).slice(0, 300) };
  }
  if (replay.success) throw new Error('REPLAY SETTLED TWICE — duplicate payment!');

  // 6. Independent Horizon verification of the settled hash + balance.
  let tx = null;
  for (let i = 0; i < 15 && !tx; i++) {
    const r = await fetch(`${HORIZON}/transactions/${settle.transaction}`);
    if (r.ok) tx = await r.json(); else await sleep(2000);
  }
  if (!tx) throw new Error(`settled hash not found on Horizon: ${settle.transaction}`);
  const payeeAfter = await assetBalance(payee.publicKey());
  const payerAfter = await assetBalance(payer.publicKey());

  const evidence = redactEvidence({
    kind: 'x402-live-testnet-e2e',
    classification: 'REAL TESTNET (operator-run, disposable accounts)',
    startedAt, finishedAt: new Date().toISOString(),
    facilitator: { url: FACILITATOR_URL, keySource,
      supportedKind: kind, signer: (supported.signers || {})['stellar:testnet'] || null },
    asset: { code: ASSET_CODE, issuer: ASSET_ISSUER, sacContractId: sacId,
      dexBuyTx: buy.hash,
      note: 'testnet USDC bought on testnet DEX with friendbot XLM; hosted facilitator rejected an own-issued SAC asset with unsupported_asset (26 Dec 2026)' },
    accounts: { payer: payer.publicKey(), payee: payee.publicKey() },
    assurance: { preflight, validationOk: validation.ok,
      reserved: reserved.reserved, duplicateReservationRefused: !duplicate.reserved,
      settleClassification: recovery },
    requirements,
    verify: { isValid: verify.isValid, payer: verify.payer || null },
    settle: { success: settle.success, transaction: settle.transaction,
      network: settle.network || 'stellar:testnet', payer: settle.payer || null },
    replayRefused: replay,
    horizon: { hash: tx.hash, successful: tx.successful, ledger: tx.ledger,
      createdAt: tx.created_at, sourceAccount: tx.source_account,
      feeCharged: tx.fee_charged, operationCount: tx.operation_count },
    balances: { payerBefore, payeeBefore, payeeAfter, payerAfter },
    verdict: tx.successful && payeeAfter === '0.1000000' ? 'PASS' : 'FAIL',
    limitations: [
      'Testnet only, disposable friendbot accounts, testnet USDC with no value — not mainnet, not production.',
      'Operator-run by the author; customer pilot 0, independent reviewer 0.',
      'API key and account secrets existed only in process memory; nothing stored.',
    ],
  });
  if (evidence.verdict !== 'PASS') throw new Error(`verdict FAIL: ${JSON.stringify(evidence.balances)} successful=${tx.successful}`);
  return evidence;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const evidence = await runX402Live();
  console.log(JSON.stringify(evidence, null, 2));
  if (process.argv.includes('--write')) {
    const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs',
      'X402-LIVE-TESTNET-20261226.json');
    writeFileSync(out, JSON.stringify(evidence, null, 2) + '\n');
    console.error(`wrote ${out}`);
  }
}

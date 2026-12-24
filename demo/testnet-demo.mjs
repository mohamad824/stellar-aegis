#!/usr/bin/env node
// OPERATOR testnet demo — NOT product code. Aegis product never holds keys,
// signs or submits. This script plays the operator: ephemeral testnet-only
// keypairs (never committed, worthless), receives unsigned XDR handoff,
// signs/submits OUTSIDE Aegis, then Aegis verifies settlement from Horizon.
// 5 scenarios; simulation parts labelled. Output: docs/TESTNET-EVIDENCE.json
import * as S from '@stellar/stellar-sdk';
import { writeFileSync } from 'node:fs';
import { validateAssurance } from '../src/assurance.mjs';
import { fetchHorizonSettlement, explorerTxUrl } from '../src/ledger-settlement.mjs';
import { RecoveryMachine } from '../src/recovery-machine.mjs';
import { appendEntry, verifyChain, exportChain } from '../src/chain.mjs';
import { DuplicateGuard, MemoryGuardStore, reservePlan } from '../src/engines/guard.mjs';

const H = 'https://horizon-testnet.stellar.org';
const server = new S.Horizon.Server(H);
const sender = S.Keypair.random(), dest = S.Keypair.random(), issuer = S.Keypair.random(), noTrust = S.Keypair.random();
const out = { network: 'testnet', generatedAt: new Date().toISOString(),
  note: 'Ephemeral testnet accounts; operator signing outside Aegis product; secrets never stored',
  accounts: { sender: sender.publicKey(), destination: dest.publicKey(), issuer: issuer.publicKey(), noTrustlineDest: noTrust.publicKey() },
  scenarios: [] };
let chain = [];
const record = (name, kind, detail) => { out.scenarios.push({ name, kind, ...detail });
  chain = appendEntry(chain, { type: 'testnet-scenario', payload: { name, kind, hash: detail.hash || null } });
  console.log(name, kind, detail.hash || detail.verdict || ''); };
async function fund(kp) {
  const r = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  const j = await r.json(); return j.hash || null;
}
async function accountEvidence(pub) {
  const a = await server.loadAccount(pub);
  const balances = {}; let xlm = '0';
  for (const b of a.balances) { if (b.asset_type === 'native') xlm = b.balance;
    else balances[`${b.asset_code}:${b.asset_issuer}`] = { balance: b.balance, limit: b.limit, authorized: b.is_authorized !== false }; }
  return { exists: true, sequence: a.sequence, balanceXlm: xlm, subentryCount: a.subentry_count, balances };
}
async function buildUnsigned(sourcePub, op, memo) {
  const acct = await server.loadAccount(sourcePub);
  const tx = new S.TransactionBuilder(acct, { fee: '100', networkPassphrase: S.Networks.TESTNET })
    .addOperation(op).addMemo(S.Memo.text(memo)).setTimeout(300).build();
  return tx.toXDR(); // unsigned handoff
}
// Operator step (outside Aegis): sign + submit.
async function operatorSignSubmit(xdr, kp) {
  const tx = S.TransactionBuilder.fromXDR(xdr, S.Networks.TESTNET);
  tx.sign(kp);
  try { const r = await server.submitTransaction(tx); return { hash: r.hash, successful: true, ledger: r.ledger }; }
  catch (e) { const d = e.response?.data; return { hash: d?.extras?.hash || Buffer.from(tx.hash()).toString('hex'),
    successful: false, resultCodes: d?.extras?.result_codes || String(e.message) }; }
}

for (const kp of [sender, dest, issuer, noTrust]) out.accounts[kp.publicKey()] = { friendbotHash: await fund(kp) };
const now = Date.now();
const baseInput = { sender: sender.publicKey(), destination: dest.publicKey(), asset: 'XLM', amount: '5',
  memo: 'aegis-s1', networkPassphrase: S.Networks.TESTNET, expectedNetwork: 'testnet', feeStroops: 100,
  timebounds: { minTime: 0, maxTime: Math.floor(now / 1000) + 300 }, idempotencyKey: 'testnet-s1' };

// S1 happy path
{
  const ev = { fetchedAtMs: Date.now(), senderAccount: await accountEvidence(sender.publicKey()),
    destAccount: await accountEvidence(dest.publicKey()) };
  const acct = await server.loadAccount(sender.publicKey());
  const v = validateAssurance({ ...baseInput, sequence: String(BigInt(acct.sequence) + 1n) }, ev);
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const payout = { sender: sender.publicKey(), destination: dest.publicKey(), asset: 'XLM', amount: '5.0000000', memo: 'aegis-s1', idempotencyKey: 'testnet-s1' };
  const reservation = reservePlan({ steps: [{ step: 1, signer: payout.sender, payments: [payout] }] }, guard, 'operator');
  const xdr = await buildUnsigned(sender.publicKey(),
    S.Operation.payment({ destination: dest.publicKey(), asset: S.Asset.native(), amount: '5' }), 'aegis-s1');
  const submitted = await operatorSignSubmit(xdr, sender);
  const proof = await fetchHorizonSettlement({ reservationId: reservation.reservationIds?.[0], payout },
    submitted.hash, { network: 'testnet' });
  record('S1 happy-path XLM payment', 'real testnet tx', { verdict: v.verdict, ...submitted,
    settlementProven: proof.settled, binding: proof.binding || null, explorer: explorerTxUrl(submitted.hash) });
  // S4 duplicate prevention (local guard, labelled simulation of retry)
  const dup = reservePlan({ steps: [{ step: 1, signer: payout.sender, payments: [payout] }] }, guard, 'operator-retry');
  record('S4 duplicate retry rejected', 'local guard (no second tx)', {
    duplicateRejected: !(dup.reservationIds?.length), detail: JSON.stringify(dup).slice(0, 300),
    originalHash: submitted.hash, explorer: explorerTxUrl(submitted.hash) });
}
// S2 issued asset: trustline tx + issuer payment tx
{
  const asset = new S.Asset('AEGT', issuer.publicKey());
  const trustXdr = await buildUnsigned(dest.publicKey(),
    S.Operation.changeTrust({ asset, limit: '1000' }), 'aegis-trust');
  const trust = await operatorSignSubmit(trustXdr, dest);
  const payXdr = await buildUnsigned(issuer.publicKey(),
    S.Operation.payment({ destination: dest.publicKey(), asset, amount: '25' }), 'aegis-s2');
  const pay = await operatorSignSubmit(payXdr, issuer);
  const payout = { sender: issuer.publicKey(), destination: dest.publicKey(),
    asset: `AEGT:${issuer.publicKey()}`, amount: '25.0000000', memo: 'aegis-s2' };
  const proof = await fetchHorizonSettlement({ payout }, pay.hash, { network: 'testnet' });
  record('S2 issued-asset trustline + payment', 'real testnet txs', { trustlineHash: trust.hash,
    trustlineExplorer: explorerTxUrl(trust.hash), ...pay, settlementProven: proof.settled,
    binding: proof.binding || null, explorer: explorerTxUrl(pay.hash) });
}
// S3 missing trustline: validation WILL_FAIL, operator submits anyway -> failed tx, recovery
{
  const assetLabel = `AEGT:${issuer.publicKey()}`;
  const ev = { fetchedAtMs: Date.now(), senderAccount: await accountEvidence(issuer.publicKey()),
    destAccount: await accountEvidence(noTrust.publicKey()) };
  const acct = await server.loadAccount(issuer.publicKey());
  const v = validateAssurance({ sender: issuer.publicKey(), destination: noTrust.publicKey(), asset: assetLabel,
    amount: '1', memo: 'aegis-s3', networkPassphrase: S.Networks.TESTNET, expectedNetwork: 'testnet',
    feeStroops: 100, timebounds: { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 300 },
    sequence: String(BigInt(acct.sequence) + 1n), idempotencyKey: 'testnet-s3' }, ev);
  const xdr = await buildUnsigned(issuer.publicKey(), S.Operation.payment(
    { destination: noTrust.publicKey(), asset: new S.Asset('AEGT', issuer.publicKey()), amount: '1' }), 'aegis-s3');
  const submitted = await operatorSignSubmit(xdr, issuer);
  const m = new RecoveryMachine({ id: 'testnet-s3', payout: { asset: assetLabel } });
  m.transition('SUBMITTED'); m.transition(submitted.successful ? 'CONFIRMED' : 'FAILED',
    submitted.successful ? { ledgerProven: true } : {});
  if (!submitted.successful) { m.transition('DIAGNOSED'); m.transition('REPAIR_REQUIRED'); }
  record('S3 missing trustline WILL_FAIL + failed tx + recovery', 'real testnet tx (failed)',
    { verdict: v.verdict, reasonCodes: v.reasonCodes, ...submitted, recoveryState: m.state,
      nextAction: m.nextAction(), explorer: explorerTxUrl(submitted.hash) });
}
// S5 uncertain outcome: real tx, response "lost" (labelled), UNKNOWN -> ledger proof
{
  const xdr = await buildUnsigned(sender.publicKey(),
    S.Operation.payment({ destination: dest.publicKey(), asset: S.Asset.native(), amount: '2' }), 'aegis-s5');
  const submitted = await operatorSignSubmit(xdr, sender); // response then treated as lost
  const m = new RecoveryMachine({ id: 'testnet-s5', payout: { amount: '2' } });
  m.transition('SUBMITTED'); m.transition('UNKNOWN');
  const reissueRefused = !m.transition('REISSUE_PROPOSED').ok;
  const payout = { sender: sender.publicKey(), destination: dest.publicKey(), asset: 'XLM', amount: '2.0000000', memo: 'aegis-s5' };
  const proof = await fetchHorizonSettlement({ payout }, submitted.hash, { network: 'testnet' });
  if (proof.settled) { m.transition('CONFIRMED', { ledgerProven: true });
    m.transition('SETTLEMENT_VERIFIED', { hash: submitted.hash, operationIndex: proof.binding.operationIndex }); }
  record('S5 uncertain outcome UNKNOWN -> ledger proof, no reissue', 'real testnet tx; lost-response simulated',
    { ...submitted, reissueRefusedWhileUnknown: reissueRefused, settlementProven: proof.settled,
      recoveryState: m.state, binding: proof.binding || null, explorer: explorerTxUrl(submitted.hash) });
}
out.chain = JSON.parse(exportChain(chain));
out.chainVerification = verifyChain(chain);
writeFileSync(new URL('../docs/TESTNET-EVIDENCE.json', import.meta.url), JSON.stringify(out, null, 2));
console.log('wrote docs/TESTNET-EVIDENCE.json chain ok=', out.chainVerification.ok);

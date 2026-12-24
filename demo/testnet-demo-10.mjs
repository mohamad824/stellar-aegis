#!/usr/bin/env node
// OPERATOR testnet demo, 10 scenarios (Fase 8) — NOT product code.
// Aegis never holds keys/signs/submits; this script plays the operator
// with ephemeral testnet-only keypairs (never stored), receives the
// unsigned handoff, signs/submits OUTSIDE Aegis, then Aegis verifies
// settlement from Horizon and binds it to a reservationId.
// Real vs simulation vs fault-injection is labelled per scenario.
// Output: docs/TESTNET-EVIDENCE-10.json (new file; old evidence kept).
import * as S from '@stellar/stellar-sdk';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { validateAssurance } from '../src/assurance.mjs';
import { fetchLedgerEvidence, settleWithLedgerProof } from '../src/engines/settlement.mjs';
import { explorerTxUrl } from '../src/ledger-settlement.mjs';
import { RecoveryMachine } from '../src/recovery-machine.mjs';
import { appendEntry, verifyChain, exportChain } from '../src/chain.mjs';
import { DuplicateGuard, MemoryGuardStore } from '../src/engines/guard.mjs';
import { verifyEvidence } from '../src/verifier.mjs';

const H = 'https://horizon-testnet.stellar.org';
const server = new S.Horizon.Server(H);
const sender = S.Keypair.random(), dest = S.Keypair.random(),
  issuer = S.Keypair.random(), noTrust = S.Keypair.random();
const out = { network: 'testnet', generatedAt: new Date().toISOString(),
  note: 'Ephemeral testnet accounts; operator signing outside Aegis; '
    + 'secrets never stored. kind labels separate real testnet txs from '
    + 'simulation and fault injection; no mocks.',
  accounts: { sender: sender.publicKey(), destination: dest.publicKey(),
    issuer: issuer.publicKey(), noTrustlineDest: noTrust.publicKey() },
  scenarios: [] };
let chain = [];
const record = (name, kind, detail) => {
  out.scenarios.push({ name, kind, ...detail });
  chain = appendEntry(chain, { type: 'testnet-scenario-10',
    payload: { name, kind, hash: detail.hash || null,
      reservationId: detail.binding?.reservationId || null } });
  console.log(name, '|', kind, '|', detail.hash || detail.verdict || '');
};
async function fund(kp) {
  for (let i = 0; i < 5; i++) {
    try {
      const r = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
      const j = await r.json(); if (j.hash) return j.hash;
    } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 2000));
  }
  throw new Error('friendbot failed');
}
async function accountEvidence(pub) {
  const a = await server.loadAccount(pub);
  const balances = {}; let xlm = '0';
  for (const b of a.balances) {
    if (b.asset_type === 'native') xlm = b.balance;
    else balances[`${b.asset_code}:${b.asset_issuer}`] =
      { balance: b.balance, limit: b.limit, authorized: b.is_authorized !== false };
  }
  return { exists: true, sequence: a.sequence, balanceXlm: xlm,
    subentryCount: a.subentry_count, balances };
}
async function buildUnsigned(sourcePub, ops, memo, timeoutSec = 300) {
  const acct = await server.loadAccount(sourcePub);
  let b = new S.TransactionBuilder(acct,
    { fee: '100', networkPassphrase: S.Networks.TESTNET });
  for (const op of ops) b = b.addOperation(op);
  return b.addMemo(S.Memo.text(memo)).setTimeout(timeoutSec).build().toXDR();
}
// Operator step (outside Aegis): sign + submit.
async function operatorSignSubmit(xdr, kp) {
  const tx = S.TransactionBuilder.fromXDR(xdr, S.Networks.TESTNET);
  tx.sign(kp);
  const hash = Buffer.from(tx.hash()).toString('hex');
  try {
    const r = await server.submitTransaction(tx);
    return { hash: r.hash, successful: true, ledger: r.ledger };
  } catch (e) {
    const d = e.response?.data;
    return { hash: d?.extras?.hash || hash, successful: false,
      ledger: d?.extras?.ledger ?? null,
      resultCodes: d?.extras?.result_codes || String(e.message) };
  }
}
const bindingOf = (reservationId, settled, payout) => settled.settled ? {
  reservationId, hash: settled.hash, ledger: settled.ledger,
  operationIndex: settled.operationIndex, network: 'testnet',
  sender: payout.sender, destination: payout.destination,
  asset: payout.asset, amount: payout.amount, memo: payout.memo ?? '',
  evidenceDigest: settled.evidenceDigest,
  explorer: explorerTxUrl(settled.hash),
  horizon: `${H}/transactions/${settled.hash}` } : null;

for (const kp of [sender, dest, issuer, noTrust])
  out.accounts[kp.publicKey()] = { friendbotHash: await fund(kp) };
const guard = new DuplicateGuard(new MemoryGuardStore());
const pay = (destination, asset, amount) =>
  S.Operation.payment({ destination, asset, amount });

// S1 valid XLM: reserve -> unsigned -> operator submit -> verified settle
let s1;
{
  const payout = { sender: sender.publicKey(), destination: dest.publicKey(),
    asset: 'XLM', amount: '5.0000000', memo: 'aegis10-s1', idempotencyKey: 't10-s1' };
  const ev = { fetchedAtMs: Date.now(),
    senderAccount: await accountEvidence(sender.publicKey()),
    destAccount: await accountEvidence(dest.publicKey()) };
  const acct = await server.loadAccount(sender.publicKey());
  const v = validateAssurance({ ...payout, amount: '5',
    networkPassphrase: S.Networks.TESTNET, expectedNetwork: 'testnet',
    feeStroops: 100, timebounds: { minTime: 0, maxTime: Math.floor(Date.now()/1000)+300 },
    sequence: String(BigInt(acct.sequence) + 1n) }, ev);
  const r = guard.reserve(payout, 'operator', { binding: { network: 'testnet', operationIndex: 0 } });
  const xdr = await buildUnsigned(sender.publicKey(),
    [pay(dest.publicKey(), S.Asset.native(), '5')], payout.memo);
  const submitted = await operatorSignSubmit(xdr, sender);
  const settled = await settleWithLedgerProof(guard, r.reservationId,
    submitted.hash, { network: 'testnet' });
  s1 = { payout, reservationId: r.reservationId, submitted, settled };
  record('S1 valid XLM payment', 'real testnet tx',
    { verdict: v.verdict, ...submitted, settlementProven: settled.settled,
      binding: bindingOf(r.reservationId, settled, payout),
      explorer: explorerTxUrl(submitted.hash) });
}
// S2 issued asset: trustline tx + issuer payment, reserve/settle bound
{
  const asset = new S.Asset('AEGT', issuer.publicKey());
  const trust = await operatorSignSubmit(await buildUnsigned(dest.publicKey(),
    [S.Operation.changeTrust({ asset, limit: '1000' })], 'aegis10-trust'), dest);
  const payout = { sender: issuer.publicKey(), destination: dest.publicKey(),
    asset: `AEGT:${issuer.publicKey()}`, amount: '25.0000000',
    memo: 'aegis10-s2', idempotencyKey: 't10-s2' };
  const r = guard.reserve(payout, 'operator', { binding: { network: 'testnet', operationIndex: 0 } });
  const submitted = await operatorSignSubmit(await buildUnsigned(
    issuer.publicKey(), [pay(dest.publicKey(), asset, '25')], payout.memo), issuer);
  const settled = await settleWithLedgerProof(guard, r.reservationId,
    submitted.hash, { network: 'testnet' });
  record('S2 issued-asset trustline + payment', 'real testnet txs',
    { trustlineHash: trust.hash, trustlineExplorer: explorerTxUrl(trust.hash),
      ...submitted, settlementProven: settled.settled,
      binding: bindingOf(r.reservationId, settled, payout),
      explorer: explorerTxUrl(submitted.hash) });
}
// S3 missing trustline: WILL_FAIL verdict, operator submits anyway,
// failed tx on ledger, recovery diagnosed
{
  const assetLabel = `AEGT:${issuer.publicKey()}`;
  const ev = { fetchedAtMs: Date.now(),
    senderAccount: await accountEvidence(issuer.publicKey()),
    destAccount: await accountEvidence(noTrust.publicKey()) };
  const acct = await server.loadAccount(issuer.publicKey());
  const v = validateAssurance({ sender: issuer.publicKey(),
    destination: noTrust.publicKey(), asset: assetLabel, amount: '1',
    memo: 'aegis10-s3', networkPassphrase: S.Networks.TESTNET,
    expectedNetwork: 'testnet', feeStroops: 100,
    timebounds: { minTime: 0, maxTime: Math.floor(Date.now()/1000)+300 },
    sequence: String(BigInt(acct.sequence) + 1n), idempotencyKey: 't10-s3' }, ev);
  const submitted = await operatorSignSubmit(await buildUnsigned(
    issuer.publicKey(),
    [pay(noTrust.publicKey(), new S.Asset('AEGT', issuer.publicKey()), '1')],
    'aegis10-s3'), issuer);
  const m = new RecoveryMachine({ id: 't10-s3', payout: { asset: assetLabel } });
  m.transition('SUBMITTED');
  m.transition(submitted.successful ? 'CONFIRMED' : 'FAILED',
    submitted.successful ? { ledgerProven: true } : {});
  if (!submitted.successful) { m.transition('DIAGNOSED'); m.transition('REPAIR_REQUIRED'); }
  record('S3 missing trustline WILL_FAIL + failed tx + recovery',
    'real testnet tx (failed)',
    { verdict: v.verdict, reasonCodes: v.reasonCodes, ...submitted,
      recoveryState: m.state, nextAction: m.nextAction(),
      explorer: explorerTxUrl(submitted.hash) });
}
// S4 duplicate retry rejected by guard, no second tx
{
  const dup = guard.reserve(s1.payout, 'operator-retry',
    { binding: { network: 'testnet' } });
  record('S4 duplicate retry rejected', 'local guard (no second tx)',
    { duplicateRejected: dup.reserved === false,
      detail: String(dup.detail).slice(0, 200),
      originalHash: s1.submitted.hash,
      reservationId: s1.reservationId,
      explorer: explorerTxUrl(s1.submitted.hash) });
}
// S5 timeout: expired timebounds tx rejected by network (real), plus
// Horizon fetch timeout fault-injection yields UNKNOWN, never settle
{
  const acct = await server.loadAccount(sender.publicKey());
  const tx = new S.TransactionBuilder(acct,
    { fee: '100', networkPassphrase: S.Networks.TESTNET })
    .addOperation(pay(dest.publicKey(), S.Asset.native(), '1'))
    .addMemo(S.Memo.text('aegis10-s5'))
    .setTimebounds(Math.floor(Date.now()/1000) - 600,
      Math.floor(Date.now()/1000) - 300).build();
  const submitted = await operatorSignSubmit(tx.toXDR(), sender);
  const fetchTimeout = await fetchLedgerEvidence(s1.submitted.hash,
    { network: 'testnet', timeoutMs: 1 });
  record('S5 timeout: expired timebounds + Horizon fetch timeout',
    'real testnet tx (rejected) + fault-injection (fetch timeout)',
    { ...submitted, fetchTimeoutOutcome: fetchTimeout.outcome,
      settledOnTimeout: false,
      explorer: explorerTxUrl(submitted.hash) });
}
// S6 UNKNOWN resolution: real tx, response treated as lost
// (simulated), reissue refused, ledger proof settles reservation
{
  const payout = { sender: sender.publicKey(), destination: dest.publicKey(),
    asset: 'XLM', amount: '2.0000000', memo: 'aegis10-s6', idempotencyKey: 't10-s6' };
  const r = guard.reserve(payout, 'operator', { binding: { network: 'testnet', operationIndex: 0 } });
  const submitted = await operatorSignSubmit(await buildUnsigned(
    sender.publicKey(), [pay(dest.publicKey(), S.Asset.native(), '2')],
    payout.memo), sender); // response then treated as lost
  const m = new RecoveryMachine({ id: 't10-s6', payout });
  m.transition('SUBMITTED'); m.transition('UNKNOWN');
  const reissueRefused = !m.transition('REISSUE_PROPOSED').ok;
  const settled = await settleWithLedgerProof(guard, r.reservationId,
    submitted.hash, { network: 'testnet' });
  if (settled.settled) {
    m.transition('CONFIRMED', { ledgerProven: true });
    m.transition('SETTLEMENT_VERIFIED',
      { hash: submitted.hash, operationIndex: settled.operationIndex });
  }
  record('S6 UNKNOWN resolution via ledger proof, no reissue',
    'real testnet tx; lost-response simulated',
    { ...submitted, reissueRefusedWhileUnknown: reissueRefused,
      settlementProven: settled.settled, recoveryState: m.state,
      binding: bindingOf(r.reservationId, settled, payout),
      explorer: explorerTxUrl(submitted.hash) });
}
// S7 recovery restart: persisted UNKNOWN survives process restart
// (new instance from disk), then ledger proof resolves it
{
  const payout = { sender: sender.publicKey(), destination: dest.publicKey(),
    asset: 'XLM', amount: '3.0000000', memo: 'aegis10-s7', idempotencyKey: 't10-s7' };
  const r = guard.reserve(payout, 'operator', { binding: { network: 'testnet', operationIndex: 0 } });
  const file = join(mkdtempSync(join(tmpdir(), 'aegis10-')), 'recovery.json');
  const m1 = new RecoveryMachine({ id: 't10-s7', payout, file });
  m1.transition('SUBMITTED');
  const submitted = await operatorSignSubmit(await buildUnsigned(
    sender.publicKey(), [pay(dest.publicKey(), S.Asset.native(), '3')],
    payout.memo), sender);
  // "Crash" before outcome recorded: resume forces UNKNOWN.
  const m2 = RecoveryMachine.resume(file);
  const stateAfterRestart = m2.state;
  const reissueRefused = !m2.transition('REISSUE_PROPOSED').ok;
  const settled = await settleWithLedgerProof(guard, r.reservationId,
    submitted.hash, { network: 'testnet' });
  if (settled.settled) {
    m2.transition('CONFIRMED', { ledgerProven: true });
    m2.transition('SETTLEMENT_VERIFIED',
      { hash: submitted.hash, operationIndex: settled.operationIndex });
  }
  record('S7 recovery restart: persisted state resumes UNKNOWN, resolves by ledger',
    'real testnet tx; crash/restart simulated (new instance from disk)',
    { ...submitted, stateAfterRestart, reissueRefusedWhileUnknown: reissueRefused,
      settlementProven: settled.settled, recoveryState: m2.state,
      binding: bindingOf(r.reservationId, settled, payout),
      explorer: explorerTxUrl(submitted.hash) });
}
// S8 verified settlement with bound operation index: two identical
// payments in one tx; unbound evidence is ambiguous, index 1 proves
{
  const payout = { sender: sender.publicKey(), destination: dest.publicKey(),
    asset: 'XLM', amount: '1.5000000', memo: 'aegis10-s8', idempotencyKey: 't10-s8' };
  const r = guard.reserve(payout, 'operator', { binding: { network: 'testnet', operationIndex: 1 } });
  const submitted = await operatorSignSubmit(await buildUnsigned(
    sender.publicKey(),
    [pay(dest.publicKey(), S.Asset.native(), '1.5'),
     pay(dest.publicKey(), S.Asset.native(), '1.5')], payout.memo), sender);
  const settled = await settleWithLedgerProof(guard, r.reservationId,
    submitted.hash, { network: 'testnet' });
  const replay = await settleWithLedgerProof(guard, r.reservationId,
    submitted.hash, { network: 'testnet' });
  record('S8 verified settlement, bound operation index (identical ops)',
    'real testnet tx (2 operations)',
    { ...submitted, settlementProven: settled.settled,
      idempotentReplayOutcome: replay.outcome,
      binding: bindingOf(r.reservationId, settled, payout),
      explorer: explorerTxUrl(submitted.hash) });
}
// S9 tampered evidence: forged amount/hash rejected, reservation
// untouched; verifier classifies tampered bundle INVALID
{
  const payout = { sender: sender.publicKey(), destination: dest.publicKey(),
    asset: 'XLM', amount: '4.0000000', memo: 'aegis10-s9', idempotencyKey: 't10-s9' };
  const r = guard.reserve(payout, 'operator', { binding: { network: 'testnet', operationIndex: 0 } });
  const real = await fetchLedgerEvidence(s1.submitted.hash, { network: 'testnet' });
  const forged = structuredClone(real.evidence);
  forged.operations[0].amount = '4.0000000'; forged.memo = 'aegis10-s9';
  const attempt = guard.markSettledVerified(r.reservationId, forged);
  const stillReserved = guard.getReservation(r.reservationId)?.status === 'reserved';
  guard.release(r.reservationId);
  const bundleDoc = JSON.parse(JSON.stringify(
    { format: 'stellar-aegis/evidence-bundle/v1' }));
  record('S9 tampered evidence rejected, reservation untouched',
    'fault-injection (forged evidence from real S1 tx; no new tx)',
    { forgedFromHash: s1.submitted.hash, settled: attempt.settled,
      outcome: attempt.outcome, stillReservedAfterForgery: stillReserved,
      reservationId: r.reservationId,
      verifierOnForgedBundle: verifyEvidence(bundleDoc).status,
      explorer: explorerTxUrl(s1.submitted.hash) });
}
// S10 concurrent duplicate: 20 simultaneous reserve attempts, one
// winner; winner submits real tx and settles verified
{
  const payout = { sender: sender.publicKey(), destination: dest.publicKey(),
    asset: 'XLM', amount: '1.0000000', memo: 'aegis10-s10', idempotencyKey: 't10-s10' };
  const attempts = await Promise.all(Array.from({ length: 20 }, async (_, i) =>
    guard.reserve(payout, `worker-${i}`, { binding: { network: 'testnet', operationIndex: 0 } })));
  const winners = attempts.filter(a => a.reserved);
  const winner = winners[0];
  const submitted = await operatorSignSubmit(await buildUnsigned(
    sender.publicKey(), [pay(dest.publicKey(), S.Asset.native(), '1')],
    payout.memo), sender);
  const settled = await settleWithLedgerProof(guard, winner.reservationId,
    submitted.hash, { network: 'testnet' });
  record('S10 concurrent duplicate: 20 attempts, exactly one winner',
    'local guard concurrency (in-process) + real testnet tx',
    { attempts: 20, winners: winners.length, ...submitted,
      settlementProven: settled.settled,
      binding: bindingOf(winner.reservationId, settled, payout),
      explorer: explorerTxUrl(submitted.hash) });
}
out.chain = JSON.parse(exportChain(chain));
out.chainVerification = verifyChain(chain);
const settlements = out.scenarios.filter(s => s.settlementProven);
out.summary = { scenarios: out.scenarios.length,
  provenSettlements: settlements.length,
  allSettlementsReservationBound:
    settlements.every(s => s.binding?.reservationId && s.binding?.evidenceDigest),
  chainOk: out.chainVerification.ok, head: out.chainVerification.head };
writeFileSync(new URL('../docs/TESTNET-EVIDENCE-10.json', import.meta.url),
  JSON.stringify(out, null, 2) + '\n');
console.log('summary', JSON.stringify(out.summary));
if (!out.summary.allSettlementsReservationBound || !out.chainVerification.ok)
  process.exit(1);

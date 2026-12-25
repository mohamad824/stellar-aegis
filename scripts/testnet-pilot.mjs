// Real Stellar Payment Pilot — TESTNET ONLY, operator-run.
//
// Honest scope: there is NO external operator/customer. The project
// operator runs this script against disposable friendbot-funded
// testnet accounts to prove the Praesidium flow end-to-end on a real
// ledger: validate -> reserve -> final gate -> operator signing
// (outside the product, via the wallet adapter) -> submit ->
// settlement verification via Horizon. It also fault-injects a lost
// submission response (UNKNOWN), a duplicate delivery attempt, an
// UNKNOWN-outcome recovery in a fresh process, and a missing-
// trustline failure -> recovery plan -> corrected payment.
//
// Secrets: disposable keypairs exist only in this process's memory.
// They are never printed, never written to disk, and die with the
// process. The guard/journal files in a temp dir contain payouts and
// hashes only and are deleted before evidence is written.
//
// Writes: docs/testnet-pilot-evidence.json + docs/TESTNET-PILOT-20261225.md
// Usage:  node scripts/testnet-pilot.mjs
import * as S from '@stellar/stellar-sdk';
import { HorizonProvider } from 'stellar-gatecheck';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  preflight, validatePaymentInput, KNOWN_NETWORK_PASSPHRASES,
  DuplicateGuard, reservePlan, verifyBeforeSigning, buildUnsigned,
  assetFromLabel, diagnoseTx, recoveryPlan, SubmissionTracker,
  classifySubmission, settleReservationFromLedger, fetchHorizonSettlement,
  walletAdapter, simulatePlan,
} from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HORIZON = 'https://horizon-testnet.stellar.org';
const FRIENDBOT = 'https://friendbot.stellar.org';
const TESTNET = S.Networks.TESTNET;
if (KNOWN_NETWORK_PASSPHRASES.testnet !== TESTNET) throw new Error('testnet passphrase mismatch');
const runId = Date.now().toString(36);
const startedAt = new Date().toISOString();
const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); return !!ok; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// SDK 17 tx.hash() returns Uint8Array; .toString('hex') on it ignores
// the argument and yields comma-separated bytes — wrap in Buffer.
const txHashHex = tx => Buffer.from(tx.hash()).toString('hex');

// --- disposable operator keypairs (memory only) -----------------------
const keypairs = new Map(); // publicKey -> Keypair (secret never leaves memory)
function newAccount(role) {
  const kp = S.Keypair.random();
  keypairs.set(kp.publicKey(), kp);
  return { role, publicKey: kp.publicKey() };
}
const sender = newAccount('sender');
const destination = newAccount('destination');
const issuer = newAccount('issuer (PRST test asset)');
const noTrustDest = newAccount('destination without trustline');
const ASSET_CODE = 'PRST';
const ASSET_LABEL = `${ASSET_CODE}:${issuer.publicKey}`;

// --- raw Horizon testnet reads (independent of product helpers) -------
// NOTE: src/horizon.mjs helpers (fetchTx/fetchAccountStates) are
// mainnet-pinned, so this operator script reads testnet Horizon
// directly; product settlement verification still runs through
// fetchHorizonSettlement/settleReservationFromLedger({network:'testnet'}).
async function horizonJson(path) {
  const r = await fetch(`${HORIZON}${path}`);
  const body = await r.json().catch(() => null);
  return { status: r.status, ok: r.ok, body };
}
async function accountState(pub) {
  const { ok, body } = await horizonJson(`/accounts/${pub}`);
  if (!ok) return { exists: false, xlm: 0, balances: {}, trustlines: {}, subentryCount: 0, sequence: null };
  const balances = {}, trustlines = {};
  let xlm = 0;
  for (const b of body.balances) {
    if (b.asset_type === 'native') xlm = Number(b.balance);
    else {
      const k = `${b.asset_code}:${b.asset_issuer}`;
      balances[k] = Number(b.balance);
      trustlines[k] = { limit: Number(b.limit), balance: Number(b.balance), authorized: b.is_authorized !== false };
    }
  }
  return { exists: true, xlm, balances, trustlines,
    subentryCount: body.subentry_count, sequence: body.sequence };
}
async function statesAndSequences(pubs) {
  const states = {}, currentSequences = {};
  for (const p of [...new Set(pubs)]) {
    states[p] = await accountState(p);
    if (states[p].sequence != null) currentSequences[p] = states[p].sequence;
  }
  return { states, currentSequences };
}
// Independent verification of one tx straight from Horizon (separate
// fetch from the submission response and from product evidence code).
async function verifyTxOnHorizon(hash) {
  const tx = await horizonJson(`/transactions/${hash}`);
  if (!tx.ok) return { hash, found: false, httpStatus: tx.status };
  const ops = await horizonJson(`/transactions/${hash}/operations?limit=200&order=asc`);
  const records = ops.body?._embedded?.records || [];
  return {
    hash, found: true, httpStatus: tx.status,
    successful: tx.body.successful, ledger: tx.body.ledger,
    createdAt: tx.body.created_at, source: tx.body.source_account,
    memo: tx.body.memo ?? null, memoType: tx.body.memo_type ?? null,
    feeChargedStroops: tx.body.fee_charged,
    operationCount: tx.body.operation_count,
    operations: records.map(o => ({
      type: o.type, source: o.source_account,
      ...(o.type === 'payment' ? { to: o.to, amount: o.amount,
        asset: o.asset_type === 'native' ? 'XLM' : `${o.asset_code}:${o.asset_issuer}` } : {}),
      ...(o.type === 'change_trust' ? { asset: `${o.asset_code}:${o.asset_issuer}`, limit: o.limit } : {}),
    })),
    horizon: `${HORIZON}/transactions/${hash}`,
    explorer: `https://stellar.expert/explorer/testnet/tx/${hash}`,
  };
}
async function pollTx(hash, tries = 20) {
  for (let i = 0; i < tries; i++) {
    const v = await verifyTxOnHorizon(hash);
    if (v.found) return v;
    await sleep(1500);
  }
  return verifyTxOnHorizon(hash);
}
// Count ledger transactions from an account carrying one memo — the
// exactly-one-payment proof for duplicate/UNKNOWN scenarios.
async function memoLedgerCount(account, memo) {
  const { body } = await horizonJson(
    `/accounts/${account}/transactions?limit=200&order=desc&include_failed=true`);
  const txs = (body?._embedded?.records || []).filter(t => (t.memo ?? '') === memo);
  return {
    memo, totalTransactionsWithMemo: txs.length,
    successfulTransactionsWithMemo: txs.filter(t => t.successful).length,
    failedTransactionsWithMemo: txs.filter(t => !t.successful).length,
    hashes: txs.map(t => t.hash),
  };
}
async function friendbot(pub) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(`${FRIENDBOT}?addr=${encodeURIComponent(pub)}`);
    const body = await r.json().catch(() => null);
    if (r.ok && body?.hash) {
      for (let j = 0; j < 20 && !(await accountState(pub)).exists; j++) await sleep(1500);
      return { hash: body.hash, ledger: body.ledger ?? null, httpStatus: r.status };
    }
    await sleep(3000);
  }
  throw new Error(`friendbot failed for ${pub}`);
}
// Operator signing, outside the product. Only this script's in-memory
// disposable keys sign; Praesidium itself never sees a secret.
function signXdr(xdr) {
  const tx = S.TransactionBuilder.fromXDR(xdr, TESTNET);
  const kp = keypairs.get(tx.source);
  if (!kp) throw new Error(`no disposable key for signer ${tx.source}`);
  tx.sign(kp);
  return { signedXdr: tx.toEnvelope().toXDR('base64'), hash: txHashHex(tx) };
}
const operatorWallet = walletAdapter({
  networkPassphrase: TESTNET,
  signTransaction: async xdr => signXdr(xdr).signedXdr,
});
async function submitSigned(signedXdr) {
  const r = await fetch(`${HORIZON}/transactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ tx: signedXdr }).toString(),
  });
  const body = await r.json().catch(() => null);
  return { httpStatus: r.status, hash: body?.hash ?? body?.extras?.hash ?? null,
    ledger: body?.ledger ?? null, successful: body?.successful ?? null,
    resultCodes: body?.extras?.result_codes ?? null };
}
// Submit and DELIBERATELY DISCARD the response (lost-response fault
// injection): the operator learns nothing from submission and must
// investigate by the precomputed hash. Labeled simulation — the
// request really is sent and really lands; only the response is lost.
async function submitDiscardingResponse(signedXdr) {
  await fetch(`${HORIZON}/transactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ tx: signedXdr }).toString(),
  }).catch(() => null); // response/status/body intentionally unused
  return { responseDiscarded: true };
}
function paymentPlan(payout, sequence) {
  return {
    networkPassphrase: TESTNET, memo: payout.memo,
    steps: [{
      step: 1, action: 'sender_reissues_payments', signer: payout.sender,
      signerRole: 'sender/operator', sequenceUsed: sequence, payments: [payout],
      xdr: buildUnsigned({ networkPassphrase: TESTNET, source: payout.sender,
        sequence, memo: payout.memo,
        operations: [S.Operation.payment({ destination: payout.destination,
          asset: assetFromLabel(payout.asset), amount: payout.amount })] }),
    }],
  };
}
const gateSummary = gate => ({
  ok: gate.ok, warning: gate.warning,
  simulation: gate.simulation.results.map(r => ({ step: r.step, action: r.action, predicted: r.predicted })),
  reservationsBound: gate.reservations.bound,
  xdrBound: gate.xdrBinding.bound, xdrErrors: gate.xdrBinding.errors,
  authorizationIssued: !!gate.authorization,
  authorizationDigest: gate.authorization?.digest ?? null,
});
async function reserveAndGate(plan, guard, pubs) {
  const reservation = reservePlan(plan, guard, 'testnet-pilot-operator');
  const { states, currentSequences } = await statesAndSequences(pubs);
  const gate = verifyBeforeSigning(plan, { guard,
    reservationIds: reservation.reservationIds, currentSequences, states,
    expectedNetworkPassphrase: TESTNET });
  return { reservation, gate };
}
async function validatePayout(payout, { assetCode, assetIssuer }) {
  const shape = validatePaymentInput(
    { source: payout.sender, destination: payout.destination, amount: payout.amount,
      assetCode, assetIssuer, networkPassphrase: TESTNET },
    { expectedNetwork: 'testnet' });
  const pf = await preflight(
    { source: payout.sender, destination: payout.destination, amount: payout.amount,
      assetCode, assetIssuer },
    { provider: new HorizonProvider('testnet') });
  return { shape: { ok: shape.ok, errors: shape.errors ?? [] },
    preflight: { verdict: pf.verdict, status: pf.status,
      findingCodes: (pf.findings || []).map(f => f.code),
      goIsNotGuarantee: pf.goIsNotGuarantee,
      repairActions: Array.isArray(pf.repair?.steps)
        ? pf.repair.steps.map(s => s.action ?? s.kind ?? 'step') : null } };
}

const evidence = {
  pilot: 'Stellar Praesidium — real payment pilot, TESTNET, operator-run',
  runId, startedAt, finishedAt: null,
  network: 'testnet', horizon: HORIZON,
  operator: 'project operator (this script). NO external operator/customer exists; ' +
    'external pilot count remains 0. This proves the flow on a real ledger, not adoption.',
  secrets: 'disposable keypairs generated in memory, never printed or stored, dead at process exit',
  accounts: {}, setup: [], scenarios: [], checks, limits: [],
};
const tmp = mkdtempSync(join(tmpdir(), 'praesidium-testnet-pilot-'));
const guardPath = join(tmp, 'guard.json');
const guard = new DuplicateGuard(guardPath);
let fatal = null;

try {
  // --- fund disposable accounts --------------------------------------
  for (const a of [sender, destination, issuer, noTrustDest]) {
    const fb = await friendbot(a.publicKey);
    const st = await accountState(a.publicKey);
    evidence.accounts[a.role] = { publicKey: a.publicKey,
      friendbotHash: fb.hash, friendbotLedger: fb.ledger, xlmAfterFunding: st.xlm };
    check(`friendbot funded ${a.role}`, st.exists && st.xlm > 0, `${a.publicKey} xlm=${st.xlm}`);
  }

  // --- setup (plain operator txs, NOT Praesidium-gated): sender
  // trustline for PRST + issuer funds sender with 100 PRST. -----------
  {
    const seq = (await accountState(sender.publicKey)).sequence;
    const xdr = buildUnsigned({ networkPassphrase: TESTNET, source: sender.publicKey,
      sequence: seq, memo: `pr-setup-${runId}`,
      operations: [S.Operation.changeTrust({ asset: new S.Asset(ASSET_CODE, issuer.publicKey) })] });
    const { signedXdr, hash } = signXdr(xdr);
    const sub = await submitSigned(signedXdr);
    const v = await pollTx(hash);
    evidence.setup.push({ name: 'sender adds PRST trustline (operator setup)',
      hash, submitHttpStatus: sub.httpStatus, horizon: v });
    check('setup trustline settled', v.found && v.successful, `hash=${hash} ledger=${v.ledger}`);
  }
  {
    const seq = (await accountState(issuer.publicKey)).sequence;
    const xdr = buildUnsigned({ networkPassphrase: TESTNET, source: issuer.publicKey,
      sequence: seq, memo: `pr-setup-${runId}`,
      operations: [S.Operation.payment({ destination: sender.publicKey,
        asset: new S.Asset(ASSET_CODE, issuer.publicKey), amount: '100' })] });
    const { signedXdr, hash } = signXdr(xdr);
    const sub = await submitSigned(signedXdr);
    const v = await pollTx(hash);
    evidence.setup.push({ name: 'issuer pays sender 100 PRST (operator setup)',
      hash, submitHttpStatus: sub.httpStatus, horizon: v });
    const bal = (await accountState(sender.publicKey)).balances[ASSET_LABEL];
    check('setup PRST funding settled', v.found && v.successful && bal === 100,
      `hash=${hash} ledger=${v.ledger} senderPRST=${bal}`);
  }

  // Helper: full happy-path payment through validate/reserve/gate/
  // wallet-sign, returning everything needed per scenario.
  async function gatedPayment({ id, amount, memo, key }) {
    const payout = { sender: sender.publicKey, destination: destination.publicKey,
      asset: 'XLM', amount, memo, idempotencyKey: key };
    const validation = await validatePayout(payout, { assetCode: 'XLM' });
    const seq = (await accountState(sender.publicKey)).sequence;
    const plan = paymentPlan(payout, seq);
    const { reservation, gate } = await reserveAndGate(plan, guard,
      [sender.publicKey, destination.publicKey]);
    const signed = gate.ok
      ? await operatorWallet.signUnsigned({ xdr: plan.steps[0].xdr, gate })
      : { signed: false, reason: gate.warning };
    const hash = signed.signed
      ? txHashHex(S.TransactionBuilder.fromXDR(signed.signedTxXdr, TESTNET))
      : null;
    return { id, payout, validation, plan, reservation, gate, signed, hash,
      reservationId: reservation.reservationIds?.[0] ?? null };
  }
  const gatedSummary = g => ({
    payout: g.payout, validation: g.validation,
    reservation: { reserved: g.reservation.reserved, reservationIds: g.reservation.reservationIds,
      detail: g.reservation.detail },
    gate: gateSummary(g.gate),
    walletSigning: { signed: g.signed.signed, step: g.signed.step ?? null,
      authorizationDigest: g.signed.authorizationDigest ?? null,
      reason: g.signed.reason ?? null },
    hash: g.hash,
  });

  // === S1: validate -> reserve -> gate -> sign -> submit -> settle ===
  const s1 = await gatedPayment({ id: 'S1', amount: '5',
    memo: `pr-s1-${runId}`, key: `pilot-20261225-s1-${runId}` });
  check('S1 preflight GO', s1.validation.preflight.verdict === 'GO',
    JSON.stringify(s1.validation.preflight.findingCodes));
  check('S1 reserved + gate READY + wallet signed',
    s1.reservation.reserved && s1.gate.ok && s1.signed.signed,
    `reservation=${s1.reservationId}`);
  const s1Tracker = new SubmissionTracker({ payout: s1.payout });
  s1Tracker.markSubmitted({ hash: s1.hash });
  const s1Submit = await submitSigned(s1.signed.signedTxXdr);
  const s1Horizon = await pollTx(s1.hash);
  const s1Ops = (await horizonJson(`/transactions/${s1.hash}/operations?limit=200&order=asc`))
    .body?._embedded?.records || [];
  const s1Record = (await horizonJson(`/transactions/${s1.hash}`)).body;
  const s1Confirm = s1Tracker.confirm({ record: s1Record, operations: s1Ops });
  const s1Proof = await fetchHorizonSettlement(
    { reservationId: s1.reservationId, payout: s1.payout }, s1.hash, { network: 'testnet' });
  const s1Settle = await settleReservationFromLedger(
    guard, { reservationId: s1.reservationId }, s1.hash, { network: 'testnet' });
  check('S1 settled on ledger + reservation settled from Horizon evidence',
    s1Horizon.successful && s1Confirm.ok && s1Proof.settled && s1Settle.settled,
    `hash=${s1.hash} ledger=${s1Horizon.ledger}`);
  evidence.scenarios.push({ id: 'S1', name: 'happy path: validate->reserve->gate->sign->submit->settlement verification',
    ...gatedSummary(s1),
    submission: s1Submit, tracker: { finalState: s1Tracker.state, audit: s1Tracker.audit },
    horizonIndependent: s1Horizon,
    productSettlementProof: { settled: s1Proof.settled, outcome: s1Proof.outcome, binding: s1Proof.binding ?? null },
    reservationSettlement: { settled: s1Settle.settled, outcome: s1Settle.outcome ?? null, binding: s1Settle.binding ?? null },
    ledgerMemoCount: await memoLedgerCount(sender.publicKey, s1.payout.memo) });

  // === S3 (run right after S1): duplicate delivery attempt ==========
  const dupReserve = reservePlan(s1.plan, guard, 'testnet-pilot-operator-duplicate');
  const dupTracker = s1Tracker.markSubmitted({ hash: s1.hash });
  const dupCount = await memoLedgerCount(sender.publicKey, s1.payout.memo);
  check('S3 duplicate reserve under same idempotency key rejected',
    dupReserve.reserved === false, dupReserve.detail);
  check('S3 duplicate submission refused by tracker', dupTracker.ok === false, dupTracker.reason);
  check('S3 exactly one payment on ledger for S1 memo/key',
    dupCount.successfulTransactionsWithMemo === 1 && dupCount.totalTransactionsWithMemo === 1,
    JSON.stringify(dupCount));
  evidence.scenarios.push({ id: 'S3',
    name: 'duplicate delivery attempt (same idempotency key) rejected; exactly one payment on ledger',
    idempotencyKey: s1.payout.idempotencyKey, memo: s1.payout.memo,
    duplicateReserveAttempt: { reserved: dupReserve.reserved, detail: dupReserve.detail,
      verdictDetail: dupReserve.verdict?.detail ?? null },
    duplicateSubmissionAttempt: dupTracker,
    ledgerMemoCount: dupCount, originalHash: s1.hash, originalLedger: s1Horizon.ledger });

  // === S2: lost submission response -> UNKNOWN -> investigate =======
  const s2 = await gatedPayment({ id: 'S2', amount: '3',
    memo: `pr-s2-${runId}`, key: `pilot-20261225-s2-${runId}` });
  check('S2 preflight GO + gate READY + signed',
    s2.validation.preflight.verdict === 'GO' && s2.gate.ok && s2.signed.signed, `hash=${s2.hash}`);
  const s2Tracker = new SubmissionTracker({ payout: s2.payout });
  s2Tracker.markSubmitted({ hash: s2.hash });
  const s2Submit = await submitDiscardingResponse(s2.signed.signedTxXdr);
  s2Tracker.markUnknown('submission response lost (simulated: response discarded after submit)');
  const s2Unknown = classifySubmission({ submitted: true, lookup: 'error', expectedHash: s2.hash });
  check('S2 UNKNOWN after lost response, never safe to reissue',
    s2Tracker.state === 'UNKNOWN' && s2Unknown.state === 'UNKNOWN' && s2Unknown.safeToRetry === false,
    s2Unknown.reason);
  // Investigate by hash only; no reissue is built or signed.
  const s2Horizon = await pollTx(s2.hash);
  const s2Ops = (await horizonJson(`/transactions/${s2.hash}/operations?limit=200&order=asc`))
    .body?._embedded?.records || [];
  const s2Record = (await horizonJson(`/transactions/${s2.hash}`)).body;
  const s2Confirm = s2Tracker.confirm({ record: s2Record, operations: s2Ops });
  const s2Settle = await settleReservationFromLedger(
    guard, { reservationId: s2.reservationId }, s2.hash, { network: 'testnet' });
  const s2Count = await memoLedgerCount(sender.publicKey, s2.payout.memo);
  check('S2 recovered UNKNOWN->CONFIRMED by hash investigation, settled, no duplicate',
    s2Horizon.successful && s2Confirm.ok && s2Settle.settled &&
    s2Count.successfulTransactionsWithMemo === 1,
    `hash=${s2.hash} ledger=${s2Horizon.ledger} memoCount=${JSON.stringify(s2Count)}`);
  evidence.scenarios.push({ id: 'S2',
    name: 'timeout/lost response simulation: submit, discard response, UNKNOWN, investigate by hash, no reissue',
    simulationLabel: 'response discarded after a real submit; not a real network timeout',
    ...gatedSummary(s2), submission: s2Submit,
    unknownClassification: { state: s2Unknown.state, safeToRetry: s2Unknown.safeToRetry, reason: s2Unknown.reason },
    reissueAttempted: false,
    tracker: { finalState: s2Tracker.state, audit: s2Tracker.audit },
    horizonIndependent: s2Horizon,
    reservationSettlement: { settled: s2Settle.settled, outcome: s2Settle.outcome ?? null, binding: s2Settle.binding ?? null },
    ledgerMemoCount: s2Count });

  // === S4: UNKNOWN outcome recovery in a fresh process ==============
  const s4 = await gatedPayment({ id: 'S4', amount: '2',
    memo: `pr-s4-${runId}`, key: `pilot-20261225-s4-${runId}` });
  check('S4 preflight GO + gate READY + signed',
    s4.validation.preflight.verdict === 'GO' && s4.gate.ok && s4.signed.signed, `hash=${s4.hash}`);
  await submitDiscardingResponse(s4.signed.signedTxXdr);
  const journalPath = join(tmp, 'journal.json');
  writeFileSync(journalPath, JSON.stringify(
    { payout: s4.payout, reservationId: s4.reservationId, hash: s4.hash }));
  // Fresh process: only journal + guard file survive the "restart".
  const childOut = execFileSync(process.execPath,
    [join(ROOT, 'scripts/testnet-pilot-recover.mjs'), journalPath, guardPath],
    { encoding: 'utf8', timeout: 120000 });
  const s4Recovery = JSON.parse(childOut.trim().split('\n').at(-1));
  const s4Horizon = await pollTx(s4.hash);
  const s4Count = await memoLedgerCount(sender.publicKey, s4.payout.memo);
  check('S4 fresh-process UNKNOWN recovery confirmed + settled + duplicate refused',
    s4Recovery.unknownClassification.state === 'UNKNOWN' &&
    s4Recovery.tracker.finalState === 'CONFIRMED' &&
    s4Recovery.settlement.settled === true &&
    s4Recovery.duplicateReserveAttempt.reserved === false &&
    s4Horizon.successful && s4Count.successfulTransactionsWithMemo === 1,
    `hash=${s4.hash} ledger=${s4Horizon.ledger}`);
  evidence.scenarios.push({ id: 'S4',
    name: 'UNKNOWN outcome recovery after operator restart (fresh process, journal + guard file only)',
    simulationLabel: 'restart simulated by a fresh child process; guard store is single-host file store',
    ...gatedSummary(s4), submission: { responseDiscarded: true },
    recoveryProcess: s4Recovery, horizonIndependent: s4Horizon, ledgerMemoCount: s4Count });

  // === S5: missing-trustline failure -> recovery plan -> corrected ==
  const s5Payout = { sender: sender.publicKey, destination: noTrustDest.publicKey,
    asset: ASSET_LABEL, amount: '10', memo: `pr-s5-${runId}`,
    idempotencyKey: `pilot-20261225-s5-${runId}` };
  const s5Validation = await validatePayout(s5Payout,
    { assetCode: ASSET_CODE, assetIssuer: issuer.publicKey });
  check('S5 preflight predicts WILL FAIL (missing trustline)',
    s5Validation.preflight.verdict === 'WILL FAIL',
    JSON.stringify(s5Validation.preflight.findingCodes));
  const s5Seq = (await accountState(sender.publicKey)).sequence;
  const s5Plan = paymentPlan(s5Payout, s5Seq);
  const { reservation: s5Reservation, gate: s5Gate } = await reserveAndGate(
    s5Plan, guard, [sender.publicKey, noTrustDest.publicKey]);
  const s5WalletRefusal = await operatorWallet.signUnsigned({ xdr: s5Plan.steps[0].xdr, gate: s5Gate });
  check('S5 final gate DO NOT SIGN + wallet adapter refuses',
    s5Gate.ok === false && s5WalletRefusal.signed === false,
    `simulation=${JSON.stringify(gateSummary(s5Gate).simulation)}`);
  // Fault injection: operator deliberately bypasses the gate with the
  // disposable testnet key to create a real on-chain failure. This is
  // labeled bypass, never a product path.
  const s5Signed = signXdr(s5Plan.steps[0].xdr);
  const s5Tracker = new SubmissionTracker({ payout: s5Payout });
  s5Tracker.markSubmitted({ hash: s5Signed.hash });
  const s5Submit = await submitSigned(s5Signed.signedXdr);
  const s5Horizon = await pollTx(s5Signed.hash);
  const s5Record = (await horizonJson(`/transactions/${s5Signed.hash}`)).body;
  const s5Fail = s5Tracker.fail({ record: s5Record });
  const diagnosis = diagnoseTx(s5Record);
  check('S5 payment failed on-chain with op_no_trust, tracker FAILED (safe to plan recovery)',
    s5Horizon.found && s5Horizon.successful === false && s5Fail.ok &&
    diagnosis.operations[0]?.class === 'op_no_trust',
    `hash=${s5Signed.hash} ledger=${s5Horizon.ledger} resultCodes=${JSON.stringify(s5Submit.resultCodes)}`);
  const { currentSequences: s5Seqs } = await statesAndSequences(
    [sender.publicKey, noTrustDest.publicKey]);
  const plan5 = recoveryPlan(diagnosis, { sequences: s5Seqs, networkPassphrase: TESTNET });
  // Operator enrichment: planner reissue payments carry no sender /
  // idempotency key; bind the original payout identity explicitly.
  // Envelope XDR bytes are unchanged.
  for (const step of plan5.steps) for (const p of step.payments || []) {
    p.sender = s5Payout.sender; p.idempotencyKey = s5Payout.idempotencyKey;
  }
  check('S5 recovery plan: recipient trustline step + sender reissue step, both with XDR',
    plan5.steps.length === 2 &&
    plan5.steps[0].action === 'recipient_adds_trustline' && !!plan5.steps[0].xdr &&
    plan5.steps[1].action === 'sender_reissues_payments' && !!plan5.steps[1].xdr,
    plan5.steps.map(s => s.action).join(','));
  // Release the original reservation ONLY after ledger-proven FAILED,
  // then reserve the corrected plan under the same idempotency key.
  const s5Release = guard.release(s5Reservation.reservationIds[0]);
  const { reservation: s5Reservation2, gate: s5Gate2 } = await reserveAndGate(
    plan5, guard, [sender.publicKey, noTrustDest.publicKey]);
  check('S5 corrected plan reserved (same key, after FAILED proof + release) + gate READY',
    s5Release.released && s5Reservation2.reserved && s5Gate2.ok,
    `old=${s5Reservation.reservationIds[0]} new=${s5Reservation2.reservationIds?.[0]} gate=${s5Gate2.warning}`);
  const trustSigned = await operatorWallet.signUnsigned({ xdr: plan5.steps[0].xdr, gate: s5Gate2 });
  const trustHash = txHashHex(S.TransactionBuilder.fromXDR(trustSigned.signedTxXdr, TESTNET));
  const trustSubmit = await submitSigned(trustSigned.signedTxXdr);
  const trustHorizon = await pollTx(trustHash);
  check('S5 recovery step 1 trustline settled', trustSigned.signed && trustHorizon.successful,
    `hash=${trustHash} ledger=${trustHorizon.ledger}`);
  const reissueSigned = await operatorWallet.signUnsigned({ xdr: plan5.steps[1].xdr, gate: s5Gate2 });
  const reissueHash = txHashHex(S.TransactionBuilder.fromXDR(reissueSigned.signedTxXdr, TESTNET));
  const reissueSubmit = await submitSigned(reissueSigned.signedTxXdr);
  const reissueHorizon = await pollTx(reissueHash);
  const s5Settle = await settleReservationFromLedger(guard,
    { reservationId: s5Reservation2.reservationIds[0] }, reissueHash, { network: 'testnet' });
  const s5Count = await memoLedgerCount(sender.publicKey, s5Payout.memo);
  const noTrustBal = (await accountState(noTrustDest.publicKey)).balances[ASSET_LABEL];
  check('S5 corrected payment settles exactly once (1 failed + 1 successful tx with memo)',
    reissueSigned.signed && reissueHorizon.successful && s5Settle.settled &&
    s5Count.successfulTransactionsWithMemo === 1 && s5Count.failedTransactionsWithMemo === 1 &&
    noTrustBal === 10,
    `hash=${reissueHash} ledger=${reissueHorizon.ledger} destPRST=${noTrustBal}`);
  evidence.scenarios.push({ id: 'S5',
    name: 'failed payment (missing trustline) -> diagnosis -> recovery plan -> corrected payment settles',
    payout: s5Payout, validation: s5Validation,
    originalReservation: { reserved: s5Reservation.reserved,
      reservationIds: s5Reservation.reservationIds, detail: s5Reservation.detail },
    originalGate: gateSummary(s5Gate),
    walletRefusal: s5WalletRefusal,
    faultInjection: 'operator deliberately bypassed the DO NOT SIGN gate with the disposable ' +
      'testnet key to create a real on-chain failure; labeled bypass, not a product path',
    failedTx: { hash: s5Signed.hash, submission: s5Submit, horizonIndependent: s5Horizon },
    tracker: { finalState: s5Tracker.state, audit: s5Tracker.audit },
    diagnosis: { verdict: diagnosis.verdict, failureClasses: diagnosis.failureClasses,
      operations: diagnosis.operations, findings: diagnosis.findings },
    recoveryPlan: { generatedFrom: plan5.generatedFrom, custody: plan5.custody,
      steps: plan5.steps.map(s => ({ step: s.step, action: s.action, signer: s.signer,
        signerRole: s.signerRole, asset: s.asset ?? null, payments: s.payments ?? null,
        sequenceUsed: s.sequenceUsed ?? null, hasUnsignedXdr: !!s.xdr,
        requiresHumanApproval: s.requiresHumanApproval, why: s.why })) },
    releaseOriginalReservation: s5Release,
    correctedReservation: { reserved: s5Reservation2.reserved,
      reservationIds: s5Reservation2.reservationIds, detail: s5Reservation2.detail },
    correctedGate: gateSummary(s5Gate2),
    trustlineTx: { hash: trustHash, submission: trustSubmit, horizonIndependent: trustHorizon },
    correctedTx: { hash: reissueHash, submission: reissueSubmit, horizonIndependent: reissueHorizon },
    reservationSettlement: { settled: s5Settle.settled, outcome: s5Settle.outcome ?? null, binding: s5Settle.binding ?? null },
    destinationPrstBalanceAfter: noTrustBal, ledgerMemoCount: s5Count });

  // --- limit probe: simulator cannot authorize issuer-as-sender -----
  const issuerSim = simulatePlan(
    { steps: [{ step: 1, action: 'sender_reissues_payments', signer: issuer.publicKey,
      payments: [{ destination: destination.publicKey, asset: ASSET_LABEL, amount: '1', memo: 'probe' }] }] },
    { [issuer.publicKey]: { exists: true, xlm: 10000, balances: {}, trustlines: {}, subentryCount: 0 },
      [destination.publicKey]: { exists: true, xlm: 10000, balances: {},
        trustlines: { [ASSET_LABEL]: { limit: 1e9, balance: 0, authorized: true } }, subentryCount: 1 } });
  evidence.limitProbes = [{ name: 'simulator issuer-as-sender issued-asset payment',
    safeToSign: issuerSim.safeToSign, predicted: issuerSim.results[0]?.payments?.[0]?.predicted ?? null,
    note: 'issuer needs no balance of its own asset on Stellar, but simulatePlan predicts ' +
      'op_underfunded, so the final gate cannot authorize an issuer-originated payment. ' +
      'Pilot therefore funds a non-issuer sender. Synthetic probe, no tx.' }];
} catch (e) {
  fatal = e;
  evidence.fatalError = String(e?.stack || e).slice(0, 2000);
} finally {
  rmSync(tmp, { recursive: true, force: true });
  evidence.guardAndJournalFilesDeleted = true;
}
evidence.finishedAt = new Date().toISOString();
evidence.verdict = !fatal && checks.every(c => c.ok) ? 'PASS' : 'FAIL';
evidence.limits = [
  'Operator-run only: no external operator, customer, or adoption is proven; external pilot count remains 0. Not production-ready, not mainnet.',
  'Testnet only: friendbot XLM and PRST have no value; fees, congestion, and fee-market behavior are not representative of mainnet.',
  'Lost-response scenarios are simulations: the submit request really lands and only the response is discarded (S2), and restart is a fresh child process reading the journal + single-host guard file (S4) — not a real network timeout, host crash, or multi-host failover.',
  'Duplicate protection depends on a persisted guard store and a stable idempotency key. This run uses the single-host FileGuardStore; an in-memory guard would lose reservations on restart, and multi-host use needs the transactional (SQLite/Postgres) store, not proven here.',
  'Mainnet-pinned helpers: src/horizon.mjs (HORIZON/NETWORK, fetchTx, fetchAccountStates) cannot read testnet, so the operator script reads testnet Horizon directly. diagnoseTx parses the envelope under the PUBLIC passphrase (operations/memo unaffected; hash taken from Horizon record) and recoveryPlan.generatedFrom still says "mainnet Horizon read-only diagnosis" for a testnet plan — recorded verbatim in S5 evidence.',
  'Fresh payments must reuse action sender_reissues_payments to be simulated by the final gate; other payment actions are predicted operator_action. Recovery-plan reissue payments carry no sender/idempotencyKey and needed explicit operator enrichment before reserve/gate (XDR bytes unchanged).',
  'Simulator cannot authorize issuer-as-sender issued-asset payments (predicts op_underfunded; see limitProbes), so setup funding is plain operator txs outside the gate.',
  'Release-after-FAILED is an operator decision taken only after ledger proof of failure; releasing a reservation whose outcome is UNKNOWN would reopen double-pay risk and is never done here.',
  'One run, five scenarios, small amounts, one Horizon instance as settlement-evidence source (explorer links recorded for human cross-check). No muxed accounts, path payments, claimable balances, AUTH_REQUIRED assets, multi-op batches, or fee bumps were exercised.',
  'Preflight GO is not a guarantee (product label); S5 shows preflight + gate correctly predicting/refusing a payment the operator then fault-injected anyway.',
];
evidence.checksSummary = { total: checks.length, passed: checks.filter(c => c.ok).length,
  failed: checks.filter(c => !c.ok).map(c => c.name) };

const SECRET_RE = /S[A-Z2-7]{55}/g;
let json = JSON.stringify(evidence, null, 2);
if (SECRET_RE.test(json)) { json = json.replace(SECRET_RE, '[REDACTED-SECRET]'); evidence.verdict = 'FAIL'; }
writeFileSync(join(ROOT, 'docs/testnet-pilot-evidence.json'), json + '\n');

const txLine = (label, h) => h?.hash
  ? `- ${label}: \`${h.hash}\` ledger ${h.ledger} successful=${h.successful} — ${h.explorer} · Horizon: ${h.horizon}`
  : `- ${label}: (none)`;
const md = [];
md.push('# TESTNET PILOT — 2026-12-25 (operator-run, honestly labeled)', '');
md.push(`- Verdict: **${evidence.verdict}** (${evidence.checksSummary.passed}/${evidence.checksSummary.total} checks)`);
md.push(`- Run: \`${runId}\` ${startedAt} → ${evidence.finishedAt}`);
md.push('- Network: **Stellar testnet only**. Disposable friendbot accounts; secrets in memory only, never printed/stored.');
md.push('- Operator: project operator. **No external operator/customer exists; external pilot count remains 0.** ' +
  'This proves the Praesidium flow on a real ledger, not adoption or production readiness.', '');
md.push('## Accounts', '');
for (const [role, a] of Object.entries(evidence.accounts))
  md.push(`- ${role}: \`${a.publicKey}\` friendbot \`${a.friendbotHash}\` XLM after funding ${a.xlmAfterFunding}`);
md.push('', '## Setup (plain operator txs, not Praesidium-gated)', '');
for (const s of evidence.setup) md.push(txLine(s.name, s.horizon));
md.push('', '## Scenarios', '');
for (const s of evidence.scenarios) {
  md.push(`### ${s.id} — ${s.name}`, '');
  if (s.simulationLabel) md.push(`- Simulation label: ${s.simulationLabel}`);
  if (s.faultInjection) md.push(`- Fault injection: ${s.faultInjection}`);
  if (s.payout) md.push(`- Payout: ${s.payout.amount} ${s.payout.asset} \`${s.payout.sender}\` → \`${s.payout.destination}\` memo \`${s.payout.memo}\` key \`${s.payout.idempotencyKey}\``);
  if (s.validation) md.push(`- Validate: shape ok=${s.validation.shape.ok}, preflight **${s.validation.preflight.verdict}** findings ${JSON.stringify(s.validation.preflight.findingCodes)}`);
  if (s.gate) md.push(`- Reserve+gate: reserved=${s.reservation.reserved} gate ok=${s.gate.ok} simulation=${JSON.stringify(s.gate.simulation)}`);
  if (s.unknownClassification) md.push(`- UNKNOWN: state=${s.unknownClassification.state} safeToRetry=${s.unknownClassification.safeToRetry} — ${s.unknownClassification.reason}`);
  if (s.duplicateReserveAttempt) md.push(`- Duplicate reserve attempt: reserved=${s.duplicateReserveAttempt.reserved} — ${s.duplicateReserveAttempt.detail}`);
  if (s.recoveryProcess) md.push(`- Recovery process: UNKNOWN→${s.recoveryProcess.tracker.finalState}, settlement settled=${s.recoveryProcess.settlement.settled}, duplicate reserve reserved=${s.recoveryProcess.duplicateReserveAttempt.reserved}`);
  if (s.failedTx) md.push(txLine('Failed tx', s.failedTx.horizonIndependent));
  if (s.diagnosis) md.push(`- Diagnosis: verdict=${s.diagnosis.verdict} failureClasses=${JSON.stringify(s.diagnosis.failureClasses)}`);
  if (s.recoveryPlan) md.push(`- Recovery plan steps: ${s.recoveryPlan.steps.map(x => `${x.step}:${x.action}`).join(' → ')} (generatedFrom: "${s.recoveryPlan.generatedFrom}")`);
  if (s.trustlineTx) md.push(txLine('Trustline tx', s.trustlineTx.horizonIndependent));
  if (s.correctedTx) md.push(txLine('Corrected tx', s.correctedTx.horizonIndependent));
  if (s.horizonIndependent) md.push(txLine('Tx (independent Horizon verification)', s.horizonIndependent));
  if (s.reservationSettlement) md.push(`- Reservation settlement from Horizon evidence: settled=${s.reservationSettlement.settled} ledger=${s.reservationSettlement.binding?.ledger ?? '?'}`);
  if (s.ledgerMemoCount) md.push(`- Ledger memo count: total=${s.ledgerMemoCount.totalTransactionsWithMemo} successful=${s.ledgerMemoCount.successfulTransactionsWithMemo} failed=${s.ledgerMemoCount.failedTransactionsWithMemo}`);
  md.push('');
}
md.push('## Checks', '');
for (const c of checks) md.push(`- ${c.ok ? 'PASS' : 'FAIL'} ${c.name} — ${c.detail}`);
md.push('', '## Limits', '');
for (const l of evidence.limits) md.push(`- ${l}`);
if (evidence.limitProbes) { md.push('', '## Limit probes', '');
  for (const p of evidence.limitProbes) md.push(`- ${p.name}: safeToSign=${p.safeToSign} predicted=${p.predicted}. ${p.note}`); }
md.push('', 'Machine-readable evidence: `docs/testnet-pilot-evidence.json`. ' +
  'Reproduce: `node scripts/testnet-pilot.mjs` (new disposable accounts each run; overwrites evidence).', '');
let mdText = md.join('\n');
if (SECRET_RE.test(mdText)) mdText = mdText.replace(SECRET_RE, '[REDACTED-SECRET]');
writeFileSync(join(ROOT, 'docs/TESTNET-PILOT-20261225.md'), mdText);

console.log(JSON.stringify({ verdict: evidence.verdict, runId,
  checks: evidence.checksSummary,
  scenarios: evidence.scenarios.map(s => ({ id: s.id,
    hash: s.horizonIndependent?.hash ?? s.correctedTx?.hash ?? s.originalHash ?? null,
    ledger: s.horizonIndependent?.ledger ?? s.correctedTx?.horizonIndependent?.ledger ?? s.originalLedger ?? null })),
  fatal: fatal ? String(fatal.message || fatal) : null }, null, 2));
process.exit(evidence.verdict === 'PASS' ? 0 : 1);

// Judge end-to-end testnet evidence — ONE path, four stages,
// operator-run, pilot 0 (25 Dec 2026).
//
//   1 SUCCESS    validate -> reserve -> final gate -> operator sign
//                (outside the product) -> submit -> settle ONLY on
//                dual-source (SDF + Tatum testnet) corroborated proof
//   2 DUPLICATE  same idempotency key re-reserve + re-submit refused;
//                exactly one payment on the ledger for the memo
//   3 UNKNOWN    submit, response deliberately discarded (labelled
//                simulation), UNKNOWN / safeToRetry=false, then
//                investigated by precomputed hash via dual Horizon
//                and settled — zero reissues
//   4 RECOVERY   missing-trustline payment: preflight WILL FAIL, gate
//                DO NOT SIGN, wallet refuses; operator fault-injects
//                a bypass to create a real failed tx, diagnosis ->
//                recovery plan -> trustline + corrected payment
//                settles exactly once (dual-source proof)
//
// Every transaction hash is judge-refetchable from public Horizon:
//   node scripts/verify-judge-e2e.mjs     (one line; dual-source)
//   curl -sf https://horizon-testnet.stellar.org/transactions/<hash>
// Disposable friendbot accounts; secrets exist only in this process
// memory, are never printed/stored, and die at exit. Testnet only,
// no value. NO external operator/customer: external pilot remains 0;
// this proves the flow on a real ledger, not adoption.
//
// Writes docs/judge-testnet-e2e-evidence.json +
// docs/JUDGE-TESTNET-E2E-20261225.md. Exit 0 only if all checks pass.
// Usage: node scripts/judge-testnet-e2e.mjs
import * as S from '@stellar/stellar-sdk';
import { HorizonProvider } from 'stellar-gatecheck';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  preflight, validatePaymentInput, DuplicateGuard, reservePlan,
  verifyBeforeSigning, buildUnsigned, assetFromLabel, diagnoseTx,
  recoveryPlan, SubmissionTracker, classifySubmission, walletAdapter,
  fetchDualLedgerEvidence, settleWithDualLedgerProof, LIVE_HORIZON_SOURCES,
} from '../src/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HORIZON = 'https://horizon-testnet.stellar.org';
const DUAL_SOURCES = LIVE_HORIZON_SOURCES.testnet;
const TESTNET = S.Networks.TESTNET;
const runId = Date.now().toString(36);
const startedAt = new Date().toISOString();
const baseCommit = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'],
  { encoding: 'utf8' }).trim();
const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); return !!ok; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const txHashHex = tx => Buffer.from(tx.hash()).toString('hex');

const keypairs = new Map();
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

async function horizonJson(path) {
  const r = await fetch(`${HORIZON}${path}`);
  return { status: r.status, ok: r.ok, body: await r.json().catch(() => null) };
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
    operationCount: tx.body.operation_count,
    operations: records.map(o => ({
      type: o.type, source: o.source_account,
      ...(o.type === 'payment' ? { to: o.to, amount: o.amount,
        asset: o.asset_type === 'native' ? 'XLM' : `${o.asset_code}:${o.asset_issuer}` } : {}),
      ...(o.type === 'change_trust' ? { asset: `${o.asset_code}:${o.asset_issuer}`, limit: o.limit } : {}),
    })),
    horizon: `${HORIZON}/transactions/${hash}`,
    explorer: `https://stellar.expert/explorer/testnet/tx/${hash}`,
    judgeRefetch: DUAL_SOURCES.map(s => `curl -sf ${s.baseUrl}/transactions/${hash}`),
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
async function memoLedgerCount(account, memo) {
  const { body } = await horizonJson(
    `/accounts/${account}/transactions?limit=200&order=desc&include_failed=true`);
  const txs = (body?._embedded?.records || []).filter(t => (t.memo ?? '') === memo);
  return { memo, totalTransactionsWithMemo: txs.length,
    successfulTransactionsWithMemo: txs.filter(t => t.successful).length,
    failedTransactionsWithMemo: txs.filter(t => !t.successful).length,
    hashes: txs.map(t => t.hash) };
}
async function friendbot(pub) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(pub)}`);
    const body = await r.json().catch(() => null);
    if (r.ok && body?.hash) {
      for (let j = 0; j < 20 && !(await accountState(pub)).exists; j++) await sleep(1500);
      return { hash: body.hash, ledger: body.ledger ?? null };
    }
    await sleep(3000);
  }
  throw new Error(`friendbot failed for ${pub}`);
}
function signXdr(xdr) {
  const tx = S.TransactionBuilder.fromXDR(xdr, TESTNET);
  const kp = keypairs.get(tx.source);
  if (!kp) throw new Error(`no disposable key for signer ${tx.source}`);
  tx.sign(kp);
  return { signedXdr: tx.toEnvelope().toXDR('base64'), hash: txHashHex(tx) };
}
const operatorWallet = walletAdapter({ networkPassphrase: TESTNET,
  signTransaction: async xdr => signXdr(xdr).signedXdr });
async function submitSigned(signedXdr) {
  const r = await fetch(`${HORIZON}/transactions`, { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ tx: signedXdr }).toString() });
  const body = await r.json().catch(() => null);
  return { httpStatus: r.status, hash: body?.hash ?? body?.extras?.hash ?? null,
    ledger: body?.ledger ?? null, successful: body?.successful ?? null,
    resultCodes: body?.extras?.result_codes ?? null };
}
async function submitDiscardingResponse(signedXdr) {
  await fetch(`${HORIZON}/transactions`, { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ tx: signedXdr }).toString() }).catch(() => null);
  return { responseDiscarded: true };
}
function paymentPlan(payout, sequence) {
  return { networkPassphrase: TESTNET, memo: payout.memo, steps: [{
    step: 1, action: 'sender_reissues_payments', signer: payout.sender,
    signerRole: 'sender/operator', sequenceUsed: sequence, payments: [payout],
    xdr: buildUnsigned({ networkPassphrase: TESTNET, source: payout.sender,
      sequence, memo: payout.memo,
      operations: [S.Operation.payment({ destination: payout.destination,
        asset: assetFromLabel(payout.asset), amount: payout.amount })] }),
  }] };
}
const gateSummary = gate => ({ ok: gate.ok, warning: gate.warning,
  simulation: gate.simulation.results.map(r => ({ step: r.step, action: r.action, predicted: r.predicted })),
  authorizationIssued: !!gate.authorization });
async function reserveAndGate(plan, guard, pubs) {
  const reservation = reservePlan(plan, guard, 'judge-e2e-operator');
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
    preflight: { verdict: pf.verdict,
      findingCodes: (pf.findings || []).map(f => f.code),
      goIsNotGuarantee: pf.goIsNotGuarantee } };
}
// Dual-source settlement: reservation settles ONLY if SDF + Tatum
// testnet agree exactly. Polls briefly for indexer ingest lag; a
// persistent disagreement would stay UNKNOWN and fail the check.
async function dualSettle(guard, reservationId, hash) {
  let last = null;
  for (let i = 0; i < 10; i++) {
    last = await settleWithDualLedgerProof(guard, reservationId, hash,
      { network: 'testnet', sources: DUAL_SOURCES, timeoutMs: 15000 });
    if (last.settled || last.outcome !== 'source_disagreement') break;
    await sleep(2000);
  }
  return { settled: last.settled, state: last.state ?? null, label: last.label ?? null,
    outcome: last.outcome ?? null, sources: last.sources ?? [],
    detail: last.detail ?? null };
}

const evidence = {
  title: 'Stellar Praesidium — judge end-to-end testnet path: success -> duplicate rejected -> UNKNOWN investigated -> recovery',
  validation: 'operator-run', pilot: 0, independentReviewer: 0,
  baseCommit, runId, startedAt, finishedAt: null,
  network: 'testnet', horizon: HORIZON,
  dualSources: DUAL_SOURCES,
  operator: 'project operator (this script). NO external operator/customer exists; ' +
    'external pilot count remains 0. Proves the flow on a real ledger, not adoption.',
  secrets: 'disposable keypairs generated in memory, never printed or stored, dead at process exit',
  judgeVerifyOneLine: 'node scripts/verify-judge-e2e.mjs',
  accounts: {}, setup: [], stages: [], checks,
};
const tmp = mkdtempSync(join(tmpdir(), 'praesidium-judge-e2e-'));
const guard = new DuplicateGuard(join(tmp, 'guard.json'));
let fatal = null;

try {
  for (const a of [sender, destination, issuer, noTrustDest]) {
    const fb = await friendbot(a.publicKey);
    const st = await accountState(a.publicKey);
    evidence.accounts[a.role] = { publicKey: a.publicKey,
      friendbotHash: fb.hash, friendbotLedger: fb.ledger, xlmAfterFunding: st.xlm };
    check(`friendbot funded ${a.role}`, st.exists && st.xlm > 0, `${a.publicKey} xlm=${st.xlm}`);
  }
  // Setup (plain operator txs, NOT Praesidium-gated).
  {
    const seq = (await accountState(sender.publicKey)).sequence;
    const { signedXdr, hash } = signXdr(buildUnsigned({
      networkPassphrase: TESTNET, source: sender.publicKey, sequence: seq,
      memo: `je-setup-${runId}`,
      operations: [S.Operation.changeTrust({ asset: new S.Asset(ASSET_CODE, issuer.publicKey) })] }));
    await submitSigned(signedXdr);
    const v = await pollTx(hash);
    evidence.setup.push({ name: 'sender adds PRST trustline (operator setup)', tx: v });
    check('setup trustline settled', v.found && v.successful, `hash=${hash} ledger=${v.ledger}`);
  }
  {
    const seq = (await accountState(issuer.publicKey)).sequence;
    const { signedXdr, hash } = signXdr(buildUnsigned({
      networkPassphrase: TESTNET, source: issuer.publicKey, sequence: seq,
      memo: `je-setup-${runId}`,
      operations: [S.Operation.payment({ destination: sender.publicKey,
        asset: new S.Asset(ASSET_CODE, issuer.publicKey), amount: '100' })] }));
    await submitSigned(signedXdr);
    const v = await pollTx(hash);
    evidence.setup.push({ name: 'issuer pays sender 100 PRST (operator setup)', tx: v });
    check('setup PRST funding settled', v.found && v.successful,
      `hash=${hash} ledger=${v.ledger}`);
  }
  async function gatedPayment({ amount, memo, key, dest = destination.publicKey, asset = 'XLM' }) {
    const payout = { sender: sender.publicKey, destination: dest, asset,
      amount, memo, idempotencyKey: key };
    const validation = await validatePayout(payout, { assetCode: 'XLM' });
    const seq = (await accountState(sender.publicKey)).sequence;
    const plan = paymentPlan(payout, seq);
    const { reservation, gate } = await reserveAndGate(plan, guard,
      [sender.publicKey, dest]);
    const signed = gate.ok
      ? await operatorWallet.signUnsigned({ xdr: plan.steps[0].xdr, gate })
      : { signed: false, reason: gate.warning };
    const hash = signed.signed
      ? txHashHex(S.TransactionBuilder.fromXDR(signed.signedTxXdr, TESTNET)) : null;
    return { payout, validation, plan, reservation, gate, signed, hash,
      reservationId: reservation.reservationIds?.[0] ?? null };
  }
  const gatedSummary = g => ({ payout: g.payout, validation: g.validation,
    reservation: { reserved: g.reservation.reserved,
      reservationIds: g.reservation.reservationIds, detail: g.reservation.detail },
    gate: gateSummary(g.gate),
    walletSigning: { signed: g.signed.signed, reason: g.signed.reason ?? null } });

  // === Stage 1: SUCCESS, settled on dual-source proof ==============
  const s1 = await gatedPayment({ amount: '5', memo: `je-s1-${runId}`,
    key: `judge-e2e-s1-${runId}` });
  check('stage1 preflight GO + reserved + gate READY + signed',
    s1.validation.preflight.verdict === 'GO' && s1.reservation.reserved &&
    s1.gate.ok && s1.signed.signed, `hash=${s1.hash}`);
  const s1Tracker = new SubmissionTracker({ payout: s1.payout });
  s1Tracker.markSubmitted({ hash: s1.hash });
  const s1Submit = await submitSigned(s1.signed.signedTxXdr);
  const s1Tx = await pollTx(s1.hash);
  const s1Ops = (await horizonJson(`/transactions/${s1.hash}/operations?limit=200&order=asc`))
    .body?._embedded?.records || [];
  const s1Confirm = s1Tracker.confirm({
    record: (await horizonJson(`/transactions/${s1.hash}`)).body, operations: s1Ops });
  const s1Dual = await dualSettle(guard, s1.reservationId, s1.hash);
  check('stage1 settled on ledger + dual-source (SDF+Tatum) settlement proof',
    s1Tx.successful && s1Confirm.ok && s1Dual.settled &&
    s1Dual.label === 'DUAL_SOURCE_AGREE',
    `hash=${s1.hash} ledger=${s1Tx.ledger} label=${s1Dual.label}`);
  evidence.stages.push({ stage: 1, name: 'SUCCESS: validate->reserve->gate->sign->submit->dual-source settle',
    ...gatedSummary(s1), submission: s1Submit, tx: s1Tx,
    tracker: { finalState: s1Tracker.state },
    dualSettlement: s1Dual,
    ledgerMemoCount: await memoLedgerCount(sender.publicKey, s1.payout.memo) });

  // === Stage 2: DUPLICATE rejected =================================
  const dupReserve = reservePlan(s1.plan, guard, 'judge-e2e-duplicate');
  const dupSubmit = s1Tracker.markSubmitted({ hash: s1.hash });
  const dupCount = await memoLedgerCount(sender.publicKey, s1.payout.memo);
  check('stage2 duplicate reserve (same idempotency key) rejected',
    dupReserve.reserved === false, dupReserve.detail);
  check('stage2 duplicate submission refused by tracker', dupSubmit.ok === false,
    dupSubmit.reason);
  check('stage2 exactly one payment on ledger for stage1 memo/key',
    dupCount.successfulTransactionsWithMemo === 1 &&
    dupCount.totalTransactionsWithMemo === 1, JSON.stringify(dupCount));
  evidence.stages.push({ stage: 2, name: 'DUPLICATE rejected: same idempotency key, exactly one payment on ledger',
    idempotencyKey: s1.payout.idempotencyKey, memo: s1.payout.memo,
    duplicateReserveAttempt: { reserved: dupReserve.reserved, detail: dupReserve.detail },
    duplicateSubmissionAttempt: dupSubmit, ledgerMemoCount: dupCount,
    originalTx: { hash: s1.hash, ledger: s1Tx.ledger } });

  // === Stage 3: UNKNOWN investigated, zero reissues ================
  const s3 = await gatedPayment({ amount: '3', memo: `je-s3-${runId}`,
    key: `judge-e2e-s3-${runId}` });
  check('stage3 preflight GO + gate READY + signed',
    s3.validation.preflight.verdict === 'GO' && s3.gate.ok && s3.signed.signed,
    `hash=${s3.hash}`);
  const s3Tracker = new SubmissionTracker({ payout: s3.payout });
  s3Tracker.markSubmitted({ hash: s3.hash });
  const s3Submit = await submitDiscardingResponse(s3.signed.signedTxXdr);
  s3Tracker.markUnknown('submission response lost (simulated: response discarded after submit)');
  const s3Unknown = classifySubmission({ submitted: true, lookup: 'error', expectedHash: s3.hash });
  check('stage3 UNKNOWN after lost response, never safe to reissue',
    s3Tracker.state === 'UNKNOWN' && s3Unknown.state === 'UNKNOWN' &&
    s3Unknown.safeToRetry === false, s3Unknown.reason);
  // Investigate by precomputed hash only, corroborated dual-source.
  let s3DualEvidence = null;
  for (let i = 0; i < 10; i++) {
    s3DualEvidence = await fetchDualLedgerEvidence(s3.hash,
      { network: 'testnet', sources: DUAL_SOURCES, timeoutMs: 15000 });
    if (s3DualEvidence.ok) break;
    await sleep(2000);
  }
  const s3Tx = await pollTx(s3.hash);
  const s3Ops = (await horizonJson(`/transactions/${s3.hash}/operations?limit=200&order=asc`))
    .body?._embedded?.records || [];
  const s3Confirm = s3Tracker.confirm({
    record: (await horizonJson(`/transactions/${s3.hash}`)).body, operations: s3Ops });
  const s3Dual = await dualSettle(guard, s3.reservationId, s3.hash);
  const s3Count = await memoLedgerCount(sender.publicKey, s3.payout.memo);
  check('stage3 UNKNOWN->CONFIRMED by dual-source hash investigation, settled, no duplicate',
    s3DualEvidence.ok && s3Tx.successful && s3Confirm.ok && s3Dual.settled &&
    s3Count.successfulTransactionsWithMemo === 1,
    `hash=${s3.hash} ledger=${s3Tx.ledger} memoCount=${JSON.stringify(s3Count)}`);
  evidence.stages.push({ stage: 3,
    name: 'UNKNOWN investigated: lost response, held UNKNOWN, resolved by dual-source hash proof, zero reissues',
    simulationLabel: 'response discarded after a real submit; not a real network timeout',
    ...gatedSummary(s3), submission: s3Submit,
    unknownClassification: { state: s3Unknown.state,
      safeToRetry: s3Unknown.safeToRetry, reason: s3Unknown.reason },
    reissueAttempted: false,
    dualInvestigation: { ok: s3DualEvidence.ok, label: s3DualEvidence.label ?? null,
      sources: s3DualEvidence.sources ?? [] },
    tracker: { finalState: s3Tracker.state }, tx: s3Tx,
    dualSettlement: s3Dual, ledgerMemoCount: s3Count });

  // === Stage 4: RECOVERY from a real failed payment ================
  const s4Payout = { sender: sender.publicKey, destination: noTrustDest.publicKey,
    asset: ASSET_LABEL, amount: '10', memo: `je-s4-${runId}`,
    idempotencyKey: `judge-e2e-s4-${runId}` };
  const s4Validation = await validatePayout(s4Payout,
    { assetCode: ASSET_CODE, assetIssuer: issuer.publicKey });
  check('stage4 preflight predicts WILL FAIL (missing trustline)',
    s4Validation.preflight.verdict === 'WILL FAIL',
    JSON.stringify(s4Validation.preflight.findingCodes));
  const s4Seq = (await accountState(sender.publicKey)).sequence;
  const s4Plan = paymentPlan(s4Payout, s4Seq);
  const { reservation: s4Reservation, gate: s4Gate } = await reserveAndGate(
    s4Plan, guard, [sender.publicKey, noTrustDest.publicKey]);
  const s4Refusal = await operatorWallet.signUnsigned({ xdr: s4Plan.steps[0].xdr, gate: s4Gate });
  check('stage4 final gate DO NOT SIGN + wallet adapter refuses',
    s4Gate.ok === false && s4Refusal.signed === false,
    `simulation=${JSON.stringify(gateSummary(s4Gate).simulation)}`);
  const s4Signed = signXdr(s4Plan.steps[0].xdr); // labelled gate bypass
  const s4Tracker = new SubmissionTracker({ payout: s4Payout });
  s4Tracker.markSubmitted({ hash: s4Signed.hash });
  const s4Submit = await submitSigned(s4Signed.signedXdr);
  const s4Tx = await pollTx(s4Signed.hash);
  const s4Fail = s4Tracker.fail({
    record: (await horizonJson(`/transactions/${s4Signed.hash}`)).body });
  const diagnosis = diagnoseTx((await horizonJson(`/transactions/${s4Signed.hash}`)).body);
  check('stage4 payment failed on-chain op_no_trust, tracker FAILED',
    s4Tx.found && s4Tx.successful === false && s4Fail.ok &&
    diagnosis.operations[0]?.class === 'op_no_trust',
    `hash=${s4Signed.hash} ledger=${s4Tx.ledger}`);
  const { currentSequences: s4Seqs } = await statesAndSequences(
    [sender.publicKey, noTrustDest.publicKey]);
  const plan4 = recoveryPlan(diagnosis, { sequences: s4Seqs, networkPassphrase: TESTNET });
  for (const step of plan4.steps) for (const p of step.payments || []) {
    p.sender = s4Payout.sender; p.idempotencyKey = s4Payout.idempotencyKey;
  }
  check('stage4 recovery plan: trustline step + reissue step, both unsigned XDR',
    plan4.steps.length === 2 &&
    plan4.steps[0].action === 'recipient_adds_trustline' && !!plan4.steps[0].xdr &&
    plan4.steps[1].action === 'sender_reissues_payments' && !!plan4.steps[1].xdr,
    plan4.steps.map(s => s.action).join(','));
  const s4Release = guard.release(s4Reservation.reservationIds[0]);
  const { reservation: s4Reservation2, gate: s4Gate2 } = await reserveAndGate(
    plan4, guard, [sender.publicKey, noTrustDest.publicKey]);
  check('stage4 corrected plan reserved (same key after FAILED proof) + gate READY',
    s4Release.released && s4Reservation2.reserved && s4Gate2.ok,
    `gate=${s4Gate2.warning}`);
  const trustSigned = await operatorWallet.signUnsigned({ xdr: plan4.steps[0].xdr, gate: s4Gate2 });
  const trustHash = txHashHex(S.TransactionBuilder.fromXDR(trustSigned.signedTxXdr, TESTNET));
  await submitSigned(trustSigned.signedTxXdr);
  const trustTx = await pollTx(trustHash);
  const reissueSigned = await operatorWallet.signUnsigned({ xdr: plan4.steps[1].xdr, gate: s4Gate2 });
  const reissueHash = txHashHex(S.TransactionBuilder.fromXDR(reissueSigned.signedTxXdr, TESTNET));
  await submitSigned(reissueSigned.signedTxXdr);
  const reissueTx = await pollTx(reissueHash);
  const s4Dual = await dualSettle(guard, s4Reservation2.reservationIds[0], reissueHash);
  const s4Count = await memoLedgerCount(sender.publicKey, s4Payout.memo);
  const destBal = (await accountState(noTrustDest.publicKey)).balances[ASSET_LABEL];
  check('stage4 recovery settles exactly once (1 failed + 1 successful, dual-source proof)',
    trustTx.successful && reissueTx.successful && s4Dual.settled &&
    s4Count.successfulTransactionsWithMemo === 1 &&
    s4Count.failedTransactionsWithMemo === 1 && destBal === 10,
    `hash=${reissueHash} ledger=${reissueTx.ledger} destPRST=${destBal}`);
  evidence.stages.push({ stage: 4,
    name: 'RECOVERY: missing-trustline failure -> diagnosis -> recovery plan -> corrected payment settles once',
    payout: s4Payout, validation: s4Validation,
    originalGate: gateSummary(s4Gate), walletRefusal: s4Refusal,
    faultInjection: 'operator deliberately bypassed the DO NOT SIGN gate with the disposable ' +
      'testnet key to create a real on-chain failure; labelled bypass, not a product path',
    failedTx: s4Tx, tracker: { finalState: s4Tracker.state },
    diagnosis: { verdict: diagnosis.verdict, failureClasses: diagnosis.failureClasses },
    recoveryPlanSteps: plan4.steps.map(s => ({ step: s.step, action: s.action,
      signer: s.signer, hasUnsignedXdr: !!s.xdr })),
    correctedGate: gateSummary(s4Gate2),
    trustlineTx: trustTx, correctedTx: reissueTx,
    dualSettlement: s4Dual, destinationPrstBalanceAfter: destBal,
    ledgerMemoCount: s4Count });
} catch (e) {
  fatal = e;
  evidence.fatalError = String(e?.stack || e).slice(0, 2000);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
evidence.finishedAt = new Date().toISOString();
evidence.verdict = !fatal && checks.every(c => c.ok) ? 'PASS' : 'FAIL';
evidence.checksSummary = { total: checks.length,
  passed: checks.filter(c => c.ok).length,
  failed: checks.filter(c => !c.ok).map(c => c.name) };
evidence.limits = [
  'Operator-run only: no external operator, customer, or adoption proven; external pilot count remains 0. Not production-ready, not mainnet.',
  'Testnet only: friendbot XLM/PRST have no value; mainnet fees/congestion not represented.',
  'Lost-response stage is a labelled simulation: the submit really lands, only the response is discarded. Recovery failure is a labelled operator gate-bypass fault injection.',
  'Settlement in every stage required dual-source agreement (SDF + Tatum testnet); disagreement would have left the reservation UNKNOWN/unsettled (see docs/DUAL-HORIZON-LIVE-20261225.md).',
  'One run, four stages, small amounts, single-host file guard. Judge refetch proves the recorded transactions exist with the recorded fields; duplicate/UNKNOWN/gate refusals are recorded operator evidence, not independently witnessed.',
];
const SECRET_RE = /S[A-Z2-7]{55}/g;
let json = JSON.stringify(evidence, null, 2);
if (SECRET_RE.test(json)) { json = json.replace(SECRET_RE, '[REDACTED-SECRET]'); evidence.verdict = 'FAIL'; }
writeFileSync(join(ROOT, 'docs/judge-testnet-e2e-evidence.json'), json + '\n');

const txLine = (label, t) => t?.hash
  ? `- ${label}: \`${t.hash}\` ledger ${t.ledger} successful=${t.successful} memo \`${t.memo}\` — ${t.explorer}`
  : `- ${label}: (none)`;
const md = [];
md.push('# JUDGE TESTNET E2E — 2026-12-25 (operator-run, pilot 0)', '');
md.push('<!-- docs-consistency: v1');
md.push('status: current');
md.push(`commit: ${baseCommit}`);
md.push(`timestamp: ${evidence.finishedAt}`);
md.push('reproduction: node scripts/judge-testnet-e2e.mjs && node scripts/verify-judge-e2e.mjs');
md.push(`result: ${evidence.verdict} ${evidence.checksSummary.passed}/${evidence.checksSummary.total} checks; success->duplicate rejected->UNKNOWN investigated->recovery on testnet, dual-source settlement; pilot 0, independent reviewer 0`);
md.push('validation: operator-run');
md.push('-->', '');
md.push(`- Verdict: **${evidence.verdict}** (${evidence.checksSummary.passed}/${evidence.checksSummary.total} checks)`);
md.push(`- Run \`${runId}\`: ${startedAt} → ${evidence.finishedAt} · base commit \`${baseCommit}\``);
md.push('- **Operator-run, testnet only, pilot 0**, independent reviewer 0, not production-ready. ' +
  'Disposable friendbot accounts; secrets in memory only.', '');
md.push('## Judge verification (one line)', '');
md.push('```sh');
md.push('node scripts/verify-judge-e2e.mjs   # refetches every hash below from SDF + Tatum testnet, exit 0 = all match');
md.push('```', '');
md.push('Or per transaction: `curl -sf https://horizon-testnet.stellar.org/transactions/<hash>` ' +
  '(second source: `https://stellar-testnet.gateway.tatum.io/transactions/<hash>`).', '');
md.push('## Accounts', '');
for (const [role, a] of Object.entries(evidence.accounts))
  md.push(`- ${role}: \`${a.publicKey}\` friendbot \`${a.friendbotHash}\``);
md.push('', '## Stages', '');
for (const s of evidence.stages) {
  md.push(`### Stage ${s.stage} — ${s.name}`, '');
  if (s.simulationLabel) md.push(`- Simulation label: ${s.simulationLabel}`);
  if (s.faultInjection) md.push(`- Fault injection: ${s.faultInjection}`);
  if (s.payout) md.push(`- Payout: ${s.payout.amount} ${s.payout.asset} memo \`${s.payout.memo}\` key \`${s.payout.idempotencyKey}\``);
  if (s.validation) md.push(`- Preflight: **${s.validation.preflight.verdict}** ${JSON.stringify(s.validation.preflight.findingCodes)}`);
  if (s.gate) md.push(`- Gate ok=${s.gate.ok} (${s.gate.warning})`);
  if (s.duplicateReserveAttempt) md.push(`- Duplicate reserve: reserved=${s.duplicateReserveAttempt.reserved} — ${s.duplicateReserveAttempt.detail}`);
  if (s.unknownClassification) md.push(`- UNKNOWN: safeToRetry=${s.unknownClassification.safeToRetry} — ${s.unknownClassification.reason}; reissue attempted: ${s.reissueAttempted}`);
  if (s.diagnosis) md.push(`- Diagnosis: ${s.diagnosis.verdict} ${JSON.stringify(s.diagnosis.failureClasses)}; plan: ${s.recoveryPlanSteps.map(x => x.action).join(' -> ')}`);
  if (s.failedTx) md.push(txLine('Failed tx', s.failedTx));
  if (s.trustlineTx) md.push(txLine('Trustline tx', s.trustlineTx));
  if (s.correctedTx) md.push(txLine('Corrected tx', s.correctedTx));
  if (s.tx) md.push(txLine('Tx', s.tx));
  if (s.originalTx) md.push(`- Original tx: \`${s.originalTx.hash}\` ledger ${s.originalTx.ledger}`);
  if (s.dualSettlement) md.push(`- Dual-source settlement: settled=${s.dualSettlement.settled} label=${s.dualSettlement.label} sources=${s.dualSettlement.sources.map(x => x.name).join('+')}`);
  if (s.ledgerMemoCount) md.push(`- Ledger memo count: total=${s.ledgerMemoCount.totalTransactionsWithMemo} successful=${s.ledgerMemoCount.successfulTransactionsWithMemo} failed=${s.ledgerMemoCount.failedTransactionsWithMemo}`);
  md.push('');
}
md.push('## Checks', '');
for (const c of checks) md.push(`- ${c.ok ? 'PASS' : 'FAIL'} ${c.name} — ${c.detail}`);
md.push('', '## Limits', '');
for (const l of evidence.limits) md.push(`- ${l}`);
md.push('', 'Machine-readable evidence: `docs/judge-testnet-e2e-evidence.json`. ' +
  'Reproduce (new disposable accounts, overwrites evidence): `node scripts/judge-testnet-e2e.mjs`.', '');
let mdText = md.join('\n');
if (SECRET_RE.test(mdText)) mdText = mdText.replace(SECRET_RE, '[REDACTED-SECRET]');
writeFileSync(join(ROOT, 'docs/JUDGE-TESTNET-E2E-20261225.md'), mdText);

console.log(JSON.stringify({ verdict: evidence.verdict, runId, baseCommit,
  checks: evidence.checksSummary,
  stages: evidence.stages.map(s => ({ stage: s.stage,
    hash: s.tx?.hash ?? s.correctedTx?.hash ?? s.originalTx?.hash ?? null,
    ledger: s.tx?.ledger ?? s.correctedTx?.ledger ?? s.originalTx?.ledger ?? null })),
  fatal: fatal ? String(fatal.message || fatal) : null }, null, 2));
process.exit(evidence.verdict === 'PASS' ? 0 : 1);

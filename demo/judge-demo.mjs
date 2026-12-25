// Judge demo — 9 scenarios in one short run (target: well under the
// 3-minute judge window; scenario 9 network timeout is capped).
//
//   1 GO                  valid payment validated + reserved
//   2 WILL FAIL           destination has no trustline for the asset
//   3 duplicate blocked   exact replay + 120-way concurrent race
//   4 XDR modified        envelope swapped after validation: DO NOT SIGN
//   5 UNKNOWN             outcome uncertain: held, never blind-retried
//   6 recovery ledger     UNKNOWN resolved only by ledger proof
//   7 receipt             sealed receipt + evidence bundle verified
//   8 tamper rejected     forged receipt/bundle/proof/certificate
//   9 testnet anchor      existing Soroban anchor read back live
//
// Every scenario runs the REAL production engines in src/ (assurance,
// guard, sentinel, planner/signing-gate, recovery autopilot + machine,
// ledger settlement, evidence receipt, verifier, proof network,
// certificate). Nothing here is a mock of Aegis logic.
//
// HONEST LABELS, per scenario:
//   1-8  offline, deterministic fixture evidence (labelled simulated
//        where account/ledger evidence is fixture data). Nothing is
//        signed, submitted, or settled; no payment is claimed. A
//        receipt here binds a validated decision, not a settlement.
//        Real testnet counterparts of 1/2/3/5/6/8 are in
//        docs/TESTNET-EVIDENCE-10.json (S1/S3/S4+S10/S5+S6/S6+S7/S9).
//   9    the only network scenario: read-only verification of the
//        EXISTING Soroban testnet anchor (docs/TESTNET-DEPLOYMENT.md)
//        via Soroban RPC simulation + Horizon. If the network is
//        unreachable the scenario reports UNVERIFIED (never PASS)
//        and the local reference is labelled offline/unverified.
//        `--offline` skips the network entirely (same UNVERIFIED
//        label; only local hash consistency is checked).
//
// Exit code: 0 when no scenario FAILs (UNVERIFIED anchor does not fail
// the run, but is printed as UNVERIFIED, not PASS). 1 on any FAIL.
import { readFile } from 'node:fs/promises';
import * as S from '@stellar/stellar-sdk';
import { validateAssurance } from '../src/assurance.mjs';
import { DuplicateGuard, MemoryGuardStore, reservePlan }
  from '../src/engines/guard.mjs';
import { buildUnsigned, verifyBeforeSigning } from '../src/engines/planner.mjs';
import { evaluateSentinel } from '../src/sentinel.mjs';
import { RecoveryAutopilot, issueCertificate, verifyCertificate }
  from '../src/top5.mjs';
import { RecoveryMachine } from '../src/recovery-machine.mjs';
import { generateOperatorKeyPair } from '../src/operator-auth.mjs';
import { fetchHorizonSettlement } from '../src/ledger-settlement.mjs';
import { sealReceipt, verifyReceipt } from '../src/evidence-receipt.mjs';
import { buildEvidenceBundle, verifyEvidence } from '../src/verifier.mjs';
import { buildProofBatch, getProof, verifyProof, ProofNetworkRegistry }
  from '../src/proof-network.mjs';
import { analyzeStaleReservations, reconcileAfterFailover }
  from '../src/recovery-intelligence.mjs';
import { fetchWithTimeout, HORIZON_UNAVAILABLE_LABEL } from '../src/horizon.mjs';

// Existing testnet anchor, copied from docs/TESTNET-DEPLOYMENT.md
// (deployed 2026-12-25T00:54:14Z). This demo never deploys or anchors;
// it only reads this reference back.
export const ANCHOR_REFERENCE = Object.freeze({
  contractId: 'CACBB7KUJKL4H35I62ZIMQ6UGHADGXKEC7RNZSMH2EQ5RS4BHMQ77UGB',
  submitter: 'GBLBBXENHRLQ4PPEZUF6M6QQVST2YHBIWM53M6EFIWHC7HDKGAEV2MEY',
  anchorTx: '721c6ec55f7e6d77474a21fdf866c130f1a785eaca3643b9947f51350f1b3c44',
  anchoredHash:
    '39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467',
  ledger: 6427279,
  index: 0,
  network: 'testnet',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
});

const enc = b => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, b));
export const JUDGE_FIXTURE = Object.freeze({
  source: enc(21), destination: enc(22), attacker: enc(23), issuer: enc(24),
  amount: '25', asset: 'XLM', memo: 'judge-demo',
  idempotencyKey: 'judge-demo-1', sequence: '101',
  networkPassphrase: S.Networks.TESTNET,
  nowMs: 1766534400000, // fixed clock: deterministic offline scenarios
});

const check = (cond, msg) => { if (!cond) throw new Error(msg); };
const short = h => `${String(h).slice(0, 12)}…`;

function fixtureContext() {
  const f = JUDGE_FIXTURE;
  const acct = { exists: true, sequence: '100', balanceXlm: '1000',
    subentryCount: 0, balances: {} };
  const input = { sender: f.source, destination: f.destination,
    asset: f.asset, amount: f.amount, memo: f.memo,
    networkPassphrase: f.networkPassphrase, expectedNetwork: 'testnet',
    feeStroops: 100, sequence: f.sequence,
    timebounds: { minTime: 0, maxTime: f.nowMs / 1000 + 300 },
    idempotencyKey: f.idempotencyKey };
  // Fixture account evidence (simulated): no Horizon read in 1-8.
  const evidence = { fetchedAtMs: f.nowMs, senderAccount: acct,
    destAccount: acct };
  const payout = { sender: f.source, destination: f.destination,
    asset: f.asset, amount: f.amount, memo: f.memo,
    idempotencyKey: f.idempotencyKey };
  const event = { id: f.idempotencyKey, sender: f.source,
    destination: f.destination, asset: f.asset, amount: f.amount,
    memo: f.memo, idempotencyKey: f.idempotencyKey, status: 'PROPOSED',
    network: 'testnet', atMs: f.nowMs };
  return { f, input, evidence, payout, event,
    guard: new DuplicateGuard(new MemoryGuardStore()) };
}

// 1. GO: valid payment validated, sentinel-clean, reserved exactly once.
//    GO is a snapshot verdict, not a guarantee and not a settlement.
function scenario1(ctx) {
  const { f } = ctx;
  const verdict = validateAssurance(ctx.input, ctx.evidence,
    { nowMs: f.nowMs });
  check(verdict.verdict === 'GO',
    `validateAssurance must GO, got ${verdict.verdict} (${verdict.reasonCodes})`);
  check(verdict.goIsNotGuarantee === true, 'GO must carry goIsNotGuarantee');
  const sentinel = evaluateSentinel([ctx.event],
    { nowMs: f.nowMs, expectedNetwork: 'testnet' });
  check(sentinel.decision === 'ALLOW',
    `sentinel must ALLOW clean event, got ${sentinel.decision}`);
  const reservation = ctx.guard.reserve(ctx.payout, 'judge-demo');
  check(reservation.reserved, 'first reservation must succeed');
  ctx.reservation = reservation;
  return `validate=GO sentinel=ALLOW reserved=${short(reservation.reservationId)} `
    + '(simulated account evidence; unsigned, not submitted/settled; '
    + 'GO is not a guarantee)';
}

// 2. WILL FAIL trustline: sender can pay the issued asset, destination
//    has no trustline, so the payment cannot land. Caught pre-signing,
//    with the repair named (recipient adds trustline, then re-validate).
function scenario2(ctx) {
  const { f } = ctx;
  const asset = `USDC:${f.issuer}`;
  const evidence = { fetchedAtMs: f.nowMs,
    senderAccount: { exists: true, sequence: '100', balanceXlm: '1000',
      subentryCount: 1,
      balances: { [asset]: { balance: '100', limit: '1000', authorized: true } } },
    destAccount: { exists: true, sequence: '7', balanceXlm: '10',
      subentryCount: 0, balances: {} } };
  const verdict = validateAssurance(
    { ...ctx.input, asset, idempotencyKey: 'judge-demo-trustline' },
    evidence, { nowMs: f.nowMs });
  check(verdict.verdict === 'WILL_FAIL',
    `missing trustline must WILL_FAIL, got ${verdict.verdict} (${verdict.reasonCodes})`);
  check(verdict.reasonCodes.includes('DESTINATION_NO_TRUSTLINE'),
    `reason must name DESTINATION_NO_TRUSTLINE, got ${verdict.reasonCodes}`);
  check(!verdict.reasonCodes.includes('SENDER_NO_TRUSTLINE'),
    'sender trustline is present; only the destination may be blamed');
  const repair = verdict.remediation
    .find(r => r.code === 'DESTINATION_NO_TRUSTLINE')?.action ?? '';
  check(/trustline/.test(repair), 'remediation must name the trustline repair');
  return `validate=WILL_FAIL(DESTINATION_NO_TRUSTLINE) repair="${repair}" `
    + '(simulated account evidence; nothing signed — real testnet '
    + 'counterpart: TESTNET-EVIDENCE-10 S3)';
}

// 3. Duplicate blocked: the same payment again is rejected on every
//    surface, and a 120-way concurrent race (20 mutated-economics
//    attempts under the same idempotency key) yields exactly one winner.
async function scenario3(ctx) {
  const { f } = ctx;
  const dup = ctx.guard.reserve(ctx.payout, 'judge-demo');
  check(!dup.reserved && dup.blocked, 'duplicate reservation must block');
  const verdict = validateAssurance(ctx.input,
    { ...ctx.evidence, duplicate: { seen: true } }, { nowMs: f.nowMs });
  check(verdict.verdict === 'WILL_FAIL'
    && verdict.reasonCodes.includes('DUPLICATE_SEEN'),
    `duplicate validate must WILL_FAIL/DUPLICATE_SEEN, got ${verdict.verdict}`);
  const sentinel = evaluateSentinel([ctx.event, { ...ctx.event }],
    { nowMs: f.nowMs, expectedNetwork: 'testnet' });
  check(sentinel.decision === 'HOLD'
    && sentinel.findings.some(x => x.code === 'DUPLICATE_EXACT'),
    'sentinel must HOLD exact replay');

  const guard = new DuplicateGuard(new MemoryGuardStore());
  const legit = { sender: f.source, destination: f.destination,
    asset: f.asset, amount: f.amount, memo: f.memo,
    idempotencyKey: 'judge-demo-concurrent' };
  const mutated = { ...legit, destination: f.attacker, amount: '2500' };
  const attempts = [legit,
    ...Array.from({ length: 20 }, () => mutated),
    ...Array.from({ length: 99 }, () => legit)];
  const results = await Promise.all(attempts.map(payout => (async () => {
    await new Promise(r => setImmediate(r));
    return guard.reserve(payout, 'judge-demo-race');
  })()));
  const winners = results.filter(r => r.reserved);
  check(winners.length === 1,
    `exactly one winner required, got ${winners.length}`);
  check(results.filter(r => r.blocked).length === attempts.length - 1,
    'every losing attempt must be blocked');
  const held = guard.getReservation(winners[0].reservationId);
  check(held.payout.destination === f.destination
    && held.payout.amount === f.amount,
    'winner must be the legit payout, not a mutated one');
  const conflict = evaluateSentinel([
    { id: 'race-1', ...legit, status: 'PROPOSED', network: 'testnet',
      atMs: f.nowMs },
    { id: 'race-2', ...mutated, status: 'PROPOSED', network: 'testnet',
      atMs: f.nowMs },
  ], { nowMs: f.nowMs, expectedNetwork: 'testnet' });
  check(conflict.decision === 'HOLD'
    && conflict.findings.some(x => x.code === 'CONFLICT_IDEMPOTENCY'),
    'sentinel must HOLD idempotency-key economics conflict');
  return 'guard=BLOCKED validate=WILL_FAIL(DUPLICATE_SEEN) '
    + 'sentinel=HOLD(DUPLICATE_EXACT) 120 concurrent attempts '
    + '(20 mutated) -> winners=1 blocked=119 winner=legit '
    + '(single-process in-memory store; PG arbiter race is CI-proven separately)';
}

// 4. XDR modified: the envelope is swapped after validation (attacker
//    destination, 100x amount). The final gate re-binds the XDR bytes
//    to the reserved plan and refuses: DO NOT SIGN, no authorization.
//    The untouched envelope passes the same gate as control.
let xdrRun = 0;
function scenario4(ctx) {
  const { f } = ctx;
  // Fresh sequence/key per run: a passed gate burns its envelope in the
  // process-wide duplicate-signing registry, by design.
  const n = ++xdrRun;
  const sequence = String(3000 + n * 10);
  const plan = { memo: f.memo, networkPassphrase: f.networkPassphrase,
    steps: [{ step: 1, action: 'sender_reissues_payments', signer: f.source,
      sequenceUsed: sequence,
      xdr: buildUnsigned({ source: f.source, sequence, memo: f.memo,
        networkPassphrase: f.networkPassphrase,
        operations: [S.Operation.payment({ destination: f.destination,
          asset: S.Asset.native(), amount: f.amount })] }),
      payments: [{ destination: f.destination, asset: f.asset,
        amount: f.amount, memo: f.memo, sender: f.source,
        idempotencyKey: `judge-demo-xdr-${n}` }] }] };
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const res = reservePlan(plan, guard, 'judge-demo');
  check(res.reserved, 'XDR scenario plan must reserve');
  const states = {
    [f.source]: { exists: true, xlm: 1000, balances: { XLM: 1000 },
      trustlines: {}, subentryCount: 0 },
    [f.destination]: { exists: true, xlm: 100, balances: {},
      trustlines: {}, subentryCount: 0 },
  };
  const gateArgs = { guard, reservationIds: res.reservationIds,
    currentSequences: { [f.source]: sequence }, states,
    expectedNetworkPassphrase: f.networkPassphrase,
    nowSeconds: f.nowMs / 1000 };
  const modified = { ...plan, steps: [{ ...plan.steps[0],
    xdr: buildUnsigned({ source: f.source, sequence, memo: f.memo,
      networkPassphrase: f.networkPassphrase,
      operations: [S.Operation.payment({ destination: f.attacker,
        asset: S.Asset.native(), amount: '2500' })] }) }] };
  const blocked = verifyBeforeSigning(modified, gateArgs);
  check(blocked.ok === false && blocked.authorization === null
    && blocked.xdrBinding.bound === false
    && /DO NOT SIGN/.test(blocked.warning),
    `modified XDR must be refused, got ok=${blocked.ok} "${blocked.warning}"`);
  const control = verifyBeforeSigning(plan, gateArgs);
  check(control.ok === true && control.xdrBinding.bound === true
    && control.authorization,
    `untouched XDR must pass the gate, got "${control.warning}"`);
  return 'modified-xdr(destination+amount)=DO_NOT_SIGN authorization=none '
    + 'xdrBinding=unbound control-xdr=READY_FOR_HUMAN_SIGNING '
    + '(unsigned handoff; Aegis never signs)';
}

// 5. UNKNOWN outcome: held, never blind-retried or blind-reissued.
async function scenario5(ctx) {
  const { f } = ctx;
  const autopilot = new RecoveryAutopilot({ lookup: async () => null });
  autopilot.track(f.idempotencyKey, { hash: 'ab'.repeat(32) });
  const reconciled = await autopilot.reconcile(f.idempotencyKey);
  check(reconciled.state === 'UNKNOWN'
    && reconciled.action === 'WAIT_NO_RETRY',
    `autopilot must hold UNKNOWN/WAIT_NO_RETRY, got ${reconciled.state}/${reconciled.action}`);
  const stale = analyzeStaleReservations([{
    id: 'res-unknown', idempotencyKey: f.idempotencyKey, status: 'unknown',
    submitted: true, ownerNodeId: 'n0', expiresAtMs: f.nowMs - 1000,
  }], { nowMs: f.nowMs, fencedNodeIds: ['n0'] });
  check(stale.rows[0].class === 'expired_unknown_may_settle'
    && stale.reclaimableIds.length === 0,
    'expired UNKNOWN reservation must never be reclaimable on expiry alone');
  const recon = reconcileAfterFailover(
    [{ idempotencyKey: f.idempotencyKey, destination: f.destination,
       asset: f.asset, amount: f.amount }],
    [], { nowMs: f.nowMs, ledgerCheckedAtMs: null,
      reservations: [{ idempotencyKey: f.idempotencyKey, status: 'unknown',
        submitted: true, expiresAtMs: f.nowMs - 1000 }] });
  check(recon.rows[0].status === 'unknown'
    && recon.reissueEligibleKeys.length === 0,
    'stale/missing ledger evidence must keep UNKNOWN, zero reissue-eligible');
  return 'autopilot=UNKNOWN/WAIT_NO_RETRY expired-unknown=not-reclaimable reissue-eligible=0';
}

// 6. Recovery by ledger: UNKNOWN cannot be reissued and cannot be
//    confirmed on assertion; forged ledger evidence is rejected; only
//    Horizon evidence bound to the reservation (hash, success, ledger,
//    operation index, sender/destination/asset/amount/memo) resolves it.
async function scenario6(ctx) {
  const { f } = ctx;
  const machine = new RecoveryMachine(
    { id: 'judge-demo-recovery', payout: ctx.payout, nowMs: f.nowMs });
  check(machine.transition('SUBMITTED', {}, f.nowMs).ok, 'submit transition');
  check(machine.transition('UNKNOWN', {}, f.nowMs).ok, 'unknown transition');
  check(machine.transition('REISSUE_PROPOSED', {}, f.nowMs).ok === false,
    'UNKNOWN must have no reissue path');
  check(machine.transition('CONFIRMED', {}, f.nowMs).ok === false,
    'CONFIRMED without ledger proof must be refused');

  const hash = 'cd'.repeat(32);
  const reservation = { reservationId: ctx.reservation.reservationId,
    payout: { sender: f.source, destination: f.destination, asset: f.asset,
      amount: '25.0000000', memo: f.memo } };
  const horizonFixture = opAmount => async url => ({ ok: true, status: 200,
    json: async () => url.includes('/operations')
      ? { _embedded: { records: [{ type: 'payment', to: f.destination,
            from: f.source, source_account: f.source,
            asset_type: 'native', amount: opAmount }] }, _links: {} }
      : { hash, successful: true, ledger: 123456, operation_count: 1,
          source_account: f.source, memo: f.memo, memo_type: 'text',
          created_at: new Date(f.nowMs - 60000).toISOString() } });
  const forged = await fetchHorizonSettlement(reservation, hash,
    { network: 'testnet', fetchFn: horizonFixture('2500.0000000'),
      nowMs: f.nowMs });
  check(forged.settled === false,
    'ledger evidence with wrong amount must not settle');
  const proven = await fetchHorizonSettlement(reservation, hash,
    { network: 'testnet', fetchFn: horizonFixture('25.0000000'),
      nowMs: f.nowMs });
  check(proven.settled === true && proven.binding.operationIndex === 0
    && proven.binding.ledger === 123456,
    `bound ledger evidence must prove settlement, got ${proven.outcome}`);
  check(machine.transition('CONFIRMED', { ledgerProven: true }, f.nowMs).ok,
    'ledger-proven CONFIRMED must pass');
  check(machine.transition('SETTLEMENT_VERIFIED',
    { hash, operationIndex: proven.binding.operationIndex }, f.nowMs).ok,
    'SETTLEMENT_VERIFIED with hash+operationIndex must pass');
  return 'UNKNOWN->reissue=REFUSED confirm-without-ledger=REFUSED '
    + 'forged-ledger-evidence=REJECTED ledger-proof=SETTLEMENT_VERIFIED '
    + 'op=0 (simulated Horizon evidence; real testnet counterpart: '
    + 'TESTNET-EVIDENCE-10 S6/S7)';
}

// 7. Receipt: sealed receipt + evidence bundle, independently verified.
//    Status UNKNOWN / not_proven: nothing was submitted, so the receipt
//    binds the validated decision and claims no settlement.
function scenario7(ctx) {
  const { f } = ctx;
  ctx.receipt = sealReceipt({
    paymentId: f.idempotencyKey, sender: f.source,
    destination: f.destination, asset: f.asset, amount: f.amount,
    memo: f.memo, idempotencyKey: f.idempotencyKey,
    preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
    status: 'UNKNOWN', transactionHash: null, operationIndex: null,
    ledger: null, ledgerVerificationResult: 'not_proven',
    recoveryActions: [], reconciliationResult: 'unknown_not_submitted',
    issuedAtMs: f.nowMs, evidenceFetchedAtMs: f.nowMs,
    evidenceFreshnessMs: 600000,
  });
  const receiptVerdict = verifyReceipt(ctx.receipt);
  check(receiptVerdict.ok, `receipt must verify: ${receiptVerdict.detail}`);
  ctx.bundle = buildEvidenceBundle([ctx.receipt],
    { network: 'testnet', exportedAtMs: f.nowMs });
  const bundleVerdict = verifyEvidence(ctx.bundle,
    { nowMs: f.nowMs, expectedHead: ctx.bundle.headDigest,
      expectedCount: 1, expectedNetwork: 'testnet' });
  check(bundleVerdict.status === 'VERIFIED',
    `bundle must VERIFY, got ${bundleVerdict.status}`);
  return `receipt=${short(ctx.receipt.integrityDigest)} bundle=VERIFIED `
    + 'status=UNKNOWN/not_proven (binds the decision; claims no settlement)';
}

// 8. Tamper rejected: forged receipt / bundle / proof / certificate.
function scenario8(ctx) {
  const { f } = ctx;
  const forgedReceipt = { ...ctx.receipt, amount: '2500' };
  check(!verifyReceipt(forgedReceipt).ok,
    'forged receipt amount must fail verifyReceipt');
  const forgedBundle = structuredClone(ctx.bundle);
  forgedBundle.receipts[0].receipt.amount = '2500.0000000';
  const bundleVerdict = verifyEvidence(forgedBundle,
    { nowMs: f.nowMs, expectedHead: ctx.bundle.headDigest, expectedCount: 1 });
  check(bundleVerdict.status === 'INVALID',
    `forged bundle must be INVALID, got ${bundleVerdict.status}`);
  const batch = buildProofBatch(
    [{ subjectId: f.idempotencyKey, payload: { receipt: ctx.receipt.integrityDigest } },
     { subjectId: 'judge-demo-2', payload: { receipt: 'cd'.repeat(32) } }],
    { batchId: 'judge-demo', network: 'testnet', createdAtMs: f.nowMs });
  check(batch.ok, 'proof batch must build');
  const proof = getProof(batch, 0);
  check(verifyProof(proof, { expectedBatchRoot: batch.batchRoot }).ok,
    'genuine proof must verify against published root');
  const forgedProof = { ...proof, payloadDigest: 'ef'.repeat(32) };
  check(verifyProof(forgedProof,
    { expectedBatchRoot: batch.batchRoot }).status === 'INVALID',
    'forged proof payload must be INVALID');
  const registry = new ProofNetworkRegistry();
  check(registry.registerBatch(batch).ok, 'batch must register');
  check(registry.verifyAndRegisterProof(proof,
    { expectedBatchRoot: batch.batchRoot }).ok, 'first proof use must pass');
  check(registry.verifyAndRegisterProof(proof,
    { expectedBatchRoot: batch.batchRoot }).status === 'REPLAY',
    'second presentation of same proof must be REPLAY');
  const operator = generateOperatorKeyPair(); // ephemeral demo key
  const cert = issueCertificate({
    txHash: null, network: 'testnet-passphrase-simulated-not-submitted',
    ledger: null, reservationId: ctx.reservation.reservationId,
    asset: f.asset, amount: f.amount, destination: f.destination,
    status: 'READY_FOR_HUMAN_SIGNING_NOT_SETTLED',
    evidenceHash: ctx.bundle.headDigest,
  }, { signer: { issuerId: 'judge-demo-operator',
    privateKey: operator.privateKeyPem } });
  const trustedIssuers = { 'judge-demo-operator': operator.publicKeyHex };
  check(verifyCertificate(cert, { trustedIssuers }).result === 'VERIFIED',
    'genuine signed certificate must verify');
  check(verifyCertificate({ ...cert, amount: '2500' },
    { trustedIssuers }).result === 'INVALID',
    'forged certificate must be INVALID');
  return 'receipt=REJECTED bundle=INVALID proof=INVALID proof-replay=REPLAY certificate=INVALID';
}

// 9. Existing Soroban testnet anchor, read back live when possible.
async function scenario9({ checkAnchor, rpcUrl, horizonUrl, timeoutMs }) {
  const a = ANCHOR_REFERENCE;
  // Local consistency (always): anchored hash == evidence chain head.
  let local = 'local evidence file unreadable';
  try {
    const doc = JSON.parse(await readFile(
      new URL('../docs/TESTNET-EVIDENCE-10.json', import.meta.url), 'utf8'));
    const head = doc.chain?.head ?? doc.summary?.head;
    check(head === a.anchoredHash,
      `anchored hash != TESTNET-EVIDENCE-10 chain head (${head})`);
    local = 'anchored hash == TESTNET-EVIDENCE-10 chain.head';
  } catch (e) {
    if (/anchored hash !=/.test(e.message)) throw e;
  }
  if (!checkAnchor) {
    return { status: 'UNVERIFIED',
      detail: `offline mode: ${local}; contract=${short(a.contractId)} `
        + `hash=${short(a.anchoredHash)} ledger=${a.ledger} `
        + '(reference only, NOT verified against testnet in this run)' };
  }
  // timeoutMs is the TOTAL network budget for this scenario (Horizon +
  // every RPC call share it), so a slow Horizon/RPC cannot stack
  // per-call timeouts past the judge window. Exhaustion degrades to
  // UNVERIFIED with the unavailable/stale label — never PASS, never
  // substituted data.
  const deadlineMs = performance.now() + timeoutMs;
  const remaining = () => {
    const left = deadlineMs - performance.now();
    if (left <= 0) { const e = new Error(`network budget ${timeoutMs}ms exhausted`);
      e.name = 'TimeoutError'; e.code = 'horizon_timeout'; throw e; }
    return left;
  };
  try {
    const hz = await fetchWithTimeout(fetch,
      `${horizonUrl}/transactions/${a.anchorTx}`, { timeoutMs: remaining() });
    check(hz.ok, `Horizon HTTP ${hz.status}`);
    const tx = await hz.json();
    check(tx.successful === true && tx.ledger === a.ledger,
      `anchor tx successful=${tx.successful} ledger=${tx.ledger}, expected true/${a.ledger}`);
    const server = new S.rpc.Server(rpcUrl,
      { allowHttp: rpcUrl.startsWith('http://') });
    const contract = new S.Contract(a.contractId);
    const hashArg = S.xdr.ScVal.scvBytes(Buffer.from(a.anchoredHash, 'hex'));
    const account = await Promise.race([
      server.getAccount(a.submitter),
      new Promise((_, reject) => setTimeout(
        () => reject(new Error(`RPC timeout (network budget ${timeoutMs}ms)`)), remaining())),
    ]);
    const simulate = async (method, args) => {
      const built = new S.TransactionBuilder(account,
        { fee: '100000', networkPassphrase: S.Networks.TESTNET })
        .addOperation(contract.call(method, ...args))
        .setTimeout(60).build();
      const sim = await Promise.race([
        server.simulateTransaction(built),
        new Promise((_, reject) => setTimeout(
          () => reject(new Error(`RPC timeout (network budget ${timeoutMs}ms)`)), remaining())),
      ]);
      if (sim.error) throw new Error(`RPC simulate ${method}: ${sim.error}`);
      return S.scValToNative(sim.result.retval);
    };
    const record = await simulate('get', [hashArg]);
    check(record, 'anchor get() returned no record');
    const recordHash = Buffer.from(record.evidence_hash).toString('hex');
    check(recordHash === a.anchoredHash
      && Number(record.index) === a.index
      && record.ledger === a.ledger
      && record.network === a.network
      && record.submitter === a.submitter,
      `anchor record mismatch: hash=${recordHash} index=${record.index} `
      + `ledger=${record.ledger} network=${record.network}`);
    const count = Number(await simulate('count', []));
    const has = await simulate('has', [hashArg]);
    const submitter = await simulate('submitter', []);
    check(count >= 1 && has === true && submitter === a.submitter,
      `count=${count} has=${has} submitter=${submitter}`);
    return { status: 'PASS',
      detail: `testnet RPC get/count/has/submitter + Horizon verified: contract=${short(a.contractId)} `
        + `hash=${short(a.anchoredHash)} index=${a.index} ledger=${a.ledger} count=${count}; ${local} `
        + '(testnet only; anchor proves commitment, not correctness)' };
  } catch (e) {
    // Network failure is UNVERIFIED, never PASS and never fabricated.
    // A genuine mismatch (check() above) is a FAIL, distinguished here
    // only when it came from a reachable endpoint's data.
    if (/mismatch|successful=|returned no record|count=|anchored hash !=/
      .test(e.message)) throw e;
    return { status: 'UNVERIFIED',
      detail: `${HORIZON_UNAVAILABLE_LABEL}: network check failed (${String(e.message).slice(0, 120)}); `
        + `${local}; contract=${short(a.contractId)} hash=${short(a.anchoredHash)} `
        + '(stale/unavailable, offline/unverified in this run, no data substituted — do not cite as verified)' };
  }
}

export async function runJudgeDemo({
  log = () => {}, checkAnchor = true,
  rpcUrl = ANCHOR_REFERENCE.rpcUrl,
  horizonUrl = ANCHOR_REFERENCE.horizonUrl,
  timeoutMs = 8000, // total scenario-9 network budget, not per call
} = {}) {
  const ctx = fixtureContext();
  const defs = [
    ['GO — valid payment validated + reserved', () => scenario1(ctx)],
    ['WILL FAIL — missing trustline', () => scenario2(ctx)],
    ['duplicate blocked (incl. concurrent race)', () => scenario3(ctx)],
    ['XDR modified — signing gate refuses', () => scenario4(ctx)],
    ['UNKNOWN — no blind retry/reissue', () => scenario5(ctx)],
    ['recovery resolved by ledger proof', () => scenario6(ctx)],
    ['receipt sealed + bundle verified', () => scenario7(ctx)],
    ['tamper rejected (receipt/bundle/proof/certificate)',
      () => scenario8(ctx)],
    ['testnet anchor verified read-only',
      () => scenario9({ checkAnchor, rpcUrl, horizonUrl, timeoutMs })],
  ];
  log('Stellar Praesidium judge demo — 9 scenarios, production engines.');
  log('Offline fixture scenarios sign/submit/settle nothing; scenario 9 '
    + 'is read-only testnet verification of an existing anchor.');
  const scenarios = [];
  const started = performance.now();
  for (let i = 0; i < defs.length; i++) {
    const [name, fn] = defs[i];
    const t0 = performance.now();
    let status = 'PASS', detail;
    try {
      const out = await fn();
      if (out && typeof out === 'object') ({ status, detail } = out);
      else detail = out;
    } catch (e) {
      status = 'FAIL';
      detail = String(e.message || e);
    }
    const ms = performance.now() - t0;
    scenarios.push({ n: i + 1, name, status, ms: Math.round(ms * 10) / 10,
      detail });
    log(`[${i + 1}/9] ${status.padEnd(10)} ${name} (${ms.toFixed(1)}ms) — ${detail}`);
  }
  const totalMs = performance.now() - started;
  const counts = { PASS: 0, FAIL: 0, UNVERIFIED: 0 };
  for (const s of scenarios) counts[s.status]++;
  const ok = counts.FAIL === 0;
  log(`Result: ${counts.PASS} PASS, ${counts.UNVERIFIED} UNVERIFIED, `
    + `${counts.FAIL} FAIL in ${(totalMs / 1000).toFixed(2)}s `
    + '(judge window 3min). Pilot 0, reviewer 0, traction 0 — '
    + 'this proves controls compose, not market adoption.');
  return { demo: 'stellar-aegis judge demo (9 scenarios)', ok, counts,
    totalMs: Math.round(totalMs * 10) / 10, scenarios,
    anchor: ANCHOR_REFERENCE,
    signed: false, submitted: false, settled: false,
    networkContacted: checkAnchor };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const json = process.argv.includes('--json');
  runJudgeDemo({ log: json ? () => {} : console.log,
    checkAnchor: !process.argv.includes('--offline') })
    .then(r => {
      if (json) console.log(JSON.stringify(r, null, 2));
      process.exit(r.ok ? 0 : 1);
    })
    .catch(e => { console.error(e.message); process.exit(1); });
}

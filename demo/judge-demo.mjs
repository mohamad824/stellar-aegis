// Judge demo — 7 scenarios in one short run (target: well under the
// 3-minute judge window; scenario 6 network timeout is capped).
//
// Every scenario runs the REAL production engines in src/ (validate,
// guard, sentinel, autopilot, recovery-intelligence, verifier,
// proof-network, certificate). Nothing here is a mock of Aegis logic.
//
// HONEST LABELS, per scenario:
//   1-3,5,7  offline, deterministic fixture evidence (labelled
//            simulated where account evidence is fixture data).
//            Nothing is signed, submitted, or settled; no payment is
//            claimed. A receipt here binds a validated decision.
//   4        SIMULATION of cluster decision logic on one host — no
//            real cluster, no real failover happened.
//   6        the only network scenario: read-only verification of the
//            EXISTING Soroban testnet anchor (docs/SOROBAN-ANCHOR.md)
//            via Soroban RPC simulation + Horizon. If the network is
//            unreachable the scenario reports UNVERIFIED (never PASS)
//            and the local reference is labelled offline/unverified.
//            `--offline` skips the network entirely (same UNVERIFIED
//            label; only local hash consistency is checked).
//
// Exit code: 0 when no scenario FAILs (UNVERIFIED anchor does not fail
// the run, but is printed as UNVERIFIED, not PASS). 1 on any FAIL.
import { readFile } from 'node:fs/promises';
import * as S from '@stellar/stellar-sdk';
import { validateAssurance } from '../src/assurance.mjs';
import { DuplicateGuard, MemoryGuardStore } from '../src/engines/guard.mjs';
import { evaluateSentinel } from '../src/sentinel.mjs';
import { RecoveryAutopilot, issueCertificate, verifyCertificate }
  from '../src/top5.mjs';
import { sealReceipt, verifyReceipt } from '../src/evidence-receipt.mjs';
import { buildEvidenceBundle, verifyEvidence } from '../src/verifier.mjs';
import { buildProofBatch, getProof, verifyProof, ProofNetworkRegistry }
  from '../src/proof-network.mjs';
import {
  FencingAuthority, assessFailoverSafety, planFailover,
  analyzeStaleReservations, reconcileAfterFailover,
  buildRecoveryEvidence, verifyRecoveryEvidence,
} from '../src/recovery-intelligence.mjs';

// Existing testnet anchor, copied from docs/SOROBAN-ANCHOR.md
// (deployed 2026-12-24T21:55:04Z). This demo never deploys or anchors;
// it only reads this reference back.
export const ANCHOR_REFERENCE = Object.freeze({
  contractId: 'CCXOM627Y7ZQSOPPMMUPNAVW5TVWOFBTSSUKFAM2R3U37BSEKHLV7XHI',
  submitter: 'GB2F2B6LNFH4DV4B6JK6YXQ4PZVTXJBAM7T2KAN3PZ4GMIFCRIYOKHR3',
  anchorTx: '18f36595457f6452d15da366ab0d2b16f2799a541c6681b66008f48903ce2e4c',
  anchoredHash:
    '39acb1c496c3f2c4d022d4ad58405c48b802c20b9c949bf29bfb70a3bca29467',
  ledger: 6425129,
  index: 0,
  network: 'testnet',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
});

const enc = b => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, b));
export const JUDGE_FIXTURE = Object.freeze({
  source: enc(21), destination: enc(22), attacker: enc(23),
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
  // Fixture account evidence (simulated): no Horizon read in 1-5,7.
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

// 1. Valid payment decision + sealed receipt, independently verified.
function scenario1(ctx) {
  const { f } = ctx;
  const verdict = validateAssurance(ctx.input, ctx.evidence,
    { nowMs: f.nowMs });
  check(verdict.verdict === 'GO',
    `validateAssurance must GO, got ${verdict.verdict} (${verdict.reasonCodes})`);
  const sentinel = evaluateSentinel([ctx.event],
    { nowMs: f.nowMs, expectedNetwork: 'testnet' });
  check(sentinel.decision === 'ALLOW',
    `sentinel must ALLOW clean event, got ${sentinel.decision}`);
  const reservation = ctx.guard.reserve(ctx.payout, 'judge-demo');
  check(reservation.reserved, 'first reservation must succeed');
  ctx.reservation = reservation;
  // Status UNKNOWN / not_proven: nothing was submitted, so the receipt
  // binds the validated decision and claims no settlement.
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
  return `validate=GO sentinel=ALLOW reserved=${short(reservation.reservationId)} `
    + `receipt=${short(ctx.receipt.integrityDigest)} bundle=VERIFIED `
    + '(simulated account evidence; unsigned, not submitted/settled)';
}

// 2. The same payment again is rejected on every surface.
function scenario2(ctx) {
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
  return 'guard=BLOCKED validate=WILL_FAIL(DUPLICATE_SEEN) sentinel=HOLD(DUPLICATE_EXACT)';
}

// 3. UNKNOWN outcome: held, never blind-retried or blind-reissued.
async function scenario3(ctx) {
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

// 4. Primary crash: safe promotion only when fenced + quorum + complete
//    replica; unsafe variants HOLD. SIMULATION (one host, decision
//    logic only — no real cluster or failover).
function scenario4() {
  const NOW = JUDGE_FIXTURE.nowMs;
  const node = (id, role, extra = {}) => ({ id, role, epoch: 3, voter: true,
    appliedLsn: 100, reachable: role !== 'primary',
    lastHeartbeatMs: role === 'primary' ? NOW - 60000 : NOW,
    clockOffsetMs: 0, ...extra });
  const crashed = {
    fetchedAtMs: NOW, committedLsn: 100, highestSeenEpoch: 3,
    nodes: [node('n0', 'primary', { fenced: true }), node('n1', 'standby'),
      node('n2', 'standby'), node('n3', 'standby'), node('n4', 'standby')],
    fencing: { primaryId: 'n0', token: 4,
      acknowledgedBy: ['n1', 'n2', 'n3'], issuedAtMs: NOW },
    reservations: [], ledgerEvidence: null,
  };
  const plan = planFailover(crashed, { nowMs: NOW });
  check(plan.verdict === 'PROMOTE' && plan.promoteNodeId === 'n1'
    && plan.newEpoch === 4,
    `fenced crash + quorum must PROMOTE n1@4, got ${plan.verdict}/${plan.promoteNodeId}`);
  const evidence = buildRecoveryEvidence(plan.assessment, { nowMs: NOW });
  check(verifyRecoveryEvidence(evidence).ok,
    'recovery evidence must verify standalone');
  // Same crash, primary actually alive and unfenced: never promote.
  const alive = structuredClone(crashed);
  alive.fencing = null;
  alive.nodes[0] = { ...alive.nodes[0], reachable: true, fenced: false,
    lastHeartbeatMs: NOW };
  const held = assessFailoverSafety(alive, { nowMs: NOW });
  check(held.verdict === 'HOLD' && held.promoteNodeId === null
    && held.blockers.some(b => b.code === 'PRIMARY_ALIVE_UNFENCED'),
    'alive unfenced primary must HOLD (split-brain prevention)');
  // Stale primary writes die at the fencing authority.
  const authority = new FencingAuthority();
  const oldToken = authority.issue('n0');
  authority.fence('n0');
  const newToken = authority.issue('n1');
  check(!authority.validateWrite({ nodeId: 'n0', token: oldToken }).ok
    && authority.validateWrite({ nodeId: 'n1', token: newToken }).ok,
    'stale-primary write must be rejected, new holder accepted');
  return 'SIMULATION: fenced-crash=PROMOTE(n1,epoch4) alive-unfenced=HOLD '
    + 'stale-write=REJECTED evidence=VERIFIED (no real cluster)';
}

// 5. Forged receipt / bundle / proof / certificate: all rejected.
function scenario5(ctx) {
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
  const cert = issueCertificate({
    txHash: null, network: 'testnet-passphrase-simulated-not-submitted',
    ledger: null, reservationId: ctx.reservation.reservationId,
    asset: f.asset, amount: f.amount, destination: f.destination,
    status: 'READY_FOR_HUMAN_SIGNING_NOT_SETTLED',
    evidenceHash: ctx.bundle.headDigest,
  });
  check(verifyCertificate(cert).result === 'VERIFIED',
    'genuine certificate must verify');
  check(verifyCertificate({ ...cert, amount: '2500' }).result === 'INVALID',
    'forged certificate must be INVALID');
  return 'receipt=REJECTED bundle=INVALID proof=INVALID proof-replay=REPLAY certificate=INVALID';
}

// 6. Existing Soroban testnet anchor, read back live when possible.
async function scenario6({ checkAnchor, rpcUrl, horizonUrl, timeoutMs }) {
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
  try {
    const hz = await fetch(`${horizonUrl}/transactions/${a.anchorTx}`,
      { signal: AbortSignal.timeout(timeoutMs) });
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
        () => reject(new Error(`RPC timeout ${timeoutMs}ms`)), timeoutMs)),
    ]);
    const simulate = async (method, args) => {
      const built = new S.TransactionBuilder(account,
        { fee: '100000', networkPassphrase: S.Networks.TESTNET })
        .addOperation(contract.call(method, ...args))
        .setTimeout(60).build();
      const sim = await Promise.race([
        server.simulateTransaction(built),
        new Promise((_, reject) => setTimeout(
          () => reject(new Error(`RPC timeout ${timeoutMs}ms`)), timeoutMs)),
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
    check(count >= 1 && has === true, `count=${count} has=${has}`);
    return { status: 'PASS',
      detail: `testnet RPC get/count/has + Horizon verified: contract=${short(a.contractId)} `
        + `hash=${short(a.anchoredHash)} index=${a.index} ledger=${a.ledger} count=${count}; ${local} `
        + '(testnet only; anchor proves commitment, not correctness)' };
  } catch (e) {
    // Network failure is UNVERIFIED, never PASS and never fabricated.
    // A genuine mismatch (check() above) is a FAIL, distinguished here
    // only when it came from a reachable endpoint's data.
    if (/mismatch|successful=|returned no record|count=|anchored hash !=/
      .test(e.message)) throw e;
    return { status: 'UNVERIFIED',
      detail: `network check failed (${String(e.message).slice(0, 120)}); `
        + `${local}; contract=${short(a.contractId)} hash=${short(a.anchoredHash)} `
        + '(offline/unverified in this run — do not cite as verified)' };
  }
}

// 7. Concurrent malicious requests cannot bypass exactly-once.
async function scenario7() {
  const f = JUDGE_FIXTURE;
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const legit = { sender: f.source, destination: f.destination,
    asset: f.asset, amount: f.amount, memo: f.memo,
    idempotencyKey: 'judge-demo-concurrent' };
  const mutated = { ...legit, destination: f.attacker, amount: '2500' };
  // 1 legit + 20 mutated-economics + 99 legit duplicates, all racing.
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
  const sentinel = evaluateSentinel([
    { id: 'race-1', ...legit, status: 'PROPOSED', network: 'testnet',
      atMs: f.nowMs },
    { id: 'race-2', ...mutated, status: 'PROPOSED', network: 'testnet',
      atMs: f.nowMs },
  ], { nowMs: f.nowMs, expectedNetwork: 'testnet' });
  check(sentinel.decision === 'HOLD'
    && sentinel.findings.some(x => x.code === 'CONFLICT_IDEMPOTENCY'),
    'sentinel must HOLD idempotency-key economics conflict');
  return `120 concurrent attempts (20 mutated) -> winners=1 blocked=119 `
    + 'winner=legit sentinel=HOLD(CONFLICT_IDEMPOTENCY) '
    + '(single-process in-memory store; PG arbiter race is CI-proven separately)';
}

export async function runJudgeDemo({
  log = () => {}, checkAnchor = true,
  rpcUrl = ANCHOR_REFERENCE.rpcUrl,
  horizonUrl = ANCHOR_REFERENCE.horizonUrl,
  timeoutMs = 10000,
} = {}) {
  const ctx = fixtureContext();
  const defs = [
    ['valid payment + receipt', () => scenario1(ctx)],
    ['duplicate rejected', () => scenario2(ctx)],
    ['UNKNOWN: no blind retry', () => scenario3(ctx)],
    ['primary crash recovery (simulation)', () => scenario4()],
    ['forged receipt rejected by verifier', () => scenario5(ctx)],
    ['Soroban anchor (testnet reference)',
      () => scenario6({ checkAnchor, rpcUrl, horizonUrl, timeoutMs })],
    ['concurrent malicious requests', () => scenario7()],
  ];
  log('Stellar Aegis judge demo — 7 scenarios, production engines.');
  log('Offline fixture scenarios sign/submit/settle nothing; scenario 6 '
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
    log(`[${i + 1}/7] ${status.padEnd(10)} ${name} (${ms.toFixed(1)}ms) — ${detail}`);
  }
  const totalMs = performance.now() - started;
  const counts = { PASS: 0, FAIL: 0, UNVERIFIED: 0 };
  for (const s of scenarios) counts[s.status]++;
  const ok = counts.FAIL === 0;
  log(`Result: ${counts.PASS} PASS, ${counts.UNVERIFIED} UNVERIFIED, `
    + `${counts.FAIL} FAIL in ${(totalMs / 1000).toFixed(2)}s `
    + '(judge window 3min). Pilot 0, reviewer 0, traction 0 — '
    + 'this proves controls compose, not market adoption.');
  return { demo: 'stellar-aegis judge demo (7 scenarios)', ok, counts,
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

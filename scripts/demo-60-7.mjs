// Demo 60-7 — final judge demo: ONE flow, seven steps, <60 seconds:
// PROBLEM (a payout replayed, or submitted with an UNKNOWN outcome,
// double-pays if retried blindly) -> PROTECTION (validate, reserve
// once, duplicate blocked) -> RECOVERY (UNKNOWN held, blind retry
// refused, resolved by ledger proof, never by reissue) ->
// SETTLEMENT PROOF (reservation-bound ledger evidence, mismatched
// evidence rejected, sealed receipt verified, tampered rejected).
//
// One command:
//
//   npm run demo:60-7              offline SIMULATION (default)
//   npm run demo:60-7 -- --json    machine-readable
//   npm run demo:60-7 -- --testnet also read the EXISTING testnet
//                                  anchor tx back (read-only, TESTNET
//                                  label; network failure = UNVERIFIED,
//                                  never PASS, never substituted data)
//
//   1 valid passes            GO verdict + reserved exactly once
//   2 duplicate blocked       same payment identity refused
//   3 UNKNOWN                 submitted outcome uncertain: held
//   4 blind retry refused     UNKNOWN never reissued/re-reserved
//   5 ledger evidence check   fixture Horizon evidence bound to the
//                             reservation proves settlement (SIMULATION)
//   6 valid receipt verified  sealed receipt verifies intact
//   7 tampered receipt rejected  amount edited after sealing: refused
//
// Steps run the real production engines (assurance, duplicate guard,
// recovery autopilot, ledger settlement binding, evidence receipt)
// over deterministic fixture evidence. That is SIMULATION: nothing
// is signed, submitted, or settled, and step 5's "ledger" is a
// fixture Horizon response. The only live network action is the
// optional read-only anchor read-back; it deploys/anchors/signs
// nothing.
import * as S from '@stellar/stellar-sdk';
import { validateAssurance, lifecycleTransition }
  from '../src/assurance.mjs';
import { DuplicateGuard, MemoryGuardStore }
  from '../src/engines/guard.mjs';
import { RecoveryAutopilot } from '../src/top5.mjs';
import { fetchHorizonSettlement } from '../src/ledger-settlement.mjs';
import { sealReceipt, verifyReceipt } from '../src/evidence-receipt.mjs';
import { classifySdpOutcome } from '../src/ecosystem.mjs';
import { ANCHOR_REFERENCE } from '../demo/judge-demo.mjs';

const enc = b => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, b));
export const DEMO_60_7_FIXTURE = Object.freeze({
  source: enc(51), destination: enc(52), amount: '25',
  memo: 'demo-60-7', idempotencyKey: 'demo-60-7-1', sequence: '101',
  networkPassphrase: S.Networks.TESTNET, nowMs: 1766534400000,
  hash: 'ef'.repeat(32), ledger: 123456,
});
const check = (cond, msg) => { if (!cond) throw new Error(msg); };

export async function runDemo607({ testnet = false, fetchFn = fetch,
  horizonUrl = ANCHOR_REFERENCE.horizonUrl, timeoutMs = 8000 } = {}) {
  const started = performance.now();
  const f = DEMO_60_7_FIXTURE;
  const acct = { exists: true, sequence: '100', balanceXlm: '1000',
    subentryCount: 0, balances: {} };
  const input = { sender: f.source, destination: f.destination,
    asset: 'XLM', amount: f.amount, memo: f.memo,
    networkPassphrase: f.networkPassphrase, expectedNetwork: 'testnet',
    feeStroops: 100, sequence: f.sequence,
    timebounds: { minTime: 0, maxTime: f.nowMs / 1000 + 300 },
    idempotencyKey: f.idempotencyKey };
  const evidence = { fetchedAtMs: f.nowMs, senderAccount: acct,
    destAccount: acct };
  const payout = { sender: f.source, destination: f.destination,
    asset: 'XLM', amount: f.amount, memo: f.memo,
    idempotencyKey: f.idempotencyKey };
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const steps = [];
  const step = (n, phase, name, outcome, reason, extra = {}) =>
    steps.push({ step: n, phase, name, outcome, reason,
      label: 'SIMULATION', ...extra });

  // 1 valid passes
  const go = validateAssurance(input, evidence, { nowMs: f.nowMs });
  check(go.verdict === 'GO' && go.goIsNotGuarantee === true,
    `step 1 must GO, got ${go.verdict}`);
  const first = guard.reserve(payout, 'demo-60-7');
  check(first.reserved, 'step 1 reservation must succeed');
  step(1, 'PROTECTION', 'valid passes', 'GO + RESERVED',
    'valid payout validated and reserved once; GO is a snapshot '
    + 'verdict, not a guarantee and not a settlement',
    { verdict: go.verdict, reserved: true });

  // 2 duplicate blocked
  const dup = guard.reserve(payout, 'demo-60-7');
  check(!dup.reserved && dup.blocked, 'step 2 duplicate must be blocked');
  step(2, 'PROTECTION', 'duplicate blocked', 'BLOCKED',
    'same sender + idempotency key reserved again: refused, the '
    + 'seller cannot be paid twice by replay',
    { reserved: false, blocked: true });

  // 3 UNKNOWN
  const autopilot = new RecoveryAutopilot({ lookup: async () => null });
  autopilot.track(f.idempotencyKey, { hash: f.hash });
  const unknown = await autopilot.reconcile(f.idempotencyKey);
  check(unknown.state === 'UNKNOWN'
    && unknown.action === 'WAIT_NO_RETRY',
    `step 3 must hold UNKNOWN, got ${unknown.state}/${unknown.action}`);
  step(3, 'RECOVERY', 'UNKNOWN outcome held', 'UNKNOWN',
    'no ledger proof yet: outcome is UNKNOWN, held for investigation '
    + 'by hash instead of being assumed failed or settled',
    { state: unknown.state, action: unknown.action });

  // 4 blind retry refused
  const retry = guard.reserve(payout, 'demo-60-7-retry');
  const reissue = lifecycleTransition('UNKNOWN', 'DRAFT');
  const sdp = classifySdpOutcome({ status: 'PENDING' });
  check(!retry.reserved && retry.blocked,
    'step 4 blind retry must be refused by the guard');
  check(reissue.ok === false,
    'step 4 UNKNOWN -> DRAFT reissue must be an illegal transition');
  check(sdp.safeToRetry === false,
    'step 4 in-flight outcome must not be safe to retry');
  step(4, 'RECOVERY', 'blind retry refused', 'REFUSED',
    'while UNKNOWN, re-reserving is blocked, UNKNOWN -> DRAFT '
    + 'reissue is an illegal lifecycle transition, and an in-flight '
    + 'external status is never safe to blind-retry',
    { blindRetry: false, retryBlocked: true,
      reissueTransition: 'UNKNOWN->DRAFT illegal',
      externalOutcome: sdp.outcome, safeToRetry: false });

  // 5 ledger evidence check (fixture Horizon response, SIMULATION)
  const reservation = { reservationId: first.reservationId,
    payout: { sender: f.source, destination: f.destination,
      asset: 'XLM', amount: '25.0000000', memo: f.memo } };
  const horizonFixture = amount => async url => ({ ok: true, status: 200,
    json: async () => url.includes('/operations')
      ? { _embedded: { records: [{ type: 'payment', to: f.destination,
            from: f.source, source_account: f.source,
            asset_type: 'native', amount }] }, _links: {} }
      : { hash: f.hash, successful: true, ledger: f.ledger,
          operation_count: 1, source_account: f.source, memo: f.memo,
          memo_type: 'text',
          created_at: new Date(f.nowMs - 60000).toISOString() } });
  // Negative first: evidence for the WRONG amount must not settle
  // this reservation — a bare successful hash proves nothing.
  const mismatched = await fetchHorizonSettlement(reservation, f.hash,
    { network: 'testnet', fetchFn: horizonFixture('2500.0000000'),
      nowMs: f.nowMs });
  check(mismatched.settled === false,
    'step 5 mismatched-amount evidence must not settle');
  const settled = await fetchHorizonSettlement(reservation, f.hash,
    { network: 'testnet', fetchFn: horizonFixture('25.0000000'),
      nowMs: f.nowMs });
  check(settled.settled === true && settled.binding.operationIndex === 0,
    `step 5 must settle on bound evidence, got ${settled.outcome}`);
  step(5, 'SETTLEMENT_PROOF', 'ledger evidence check', 'SETTLED (fixture evidence)',
    'ledger evidence matches sender/destination/asset/amount/memo '
    + 'and operation index, so settlement is proven against the '
    + 'reservation (fixture Horizon response — SIMULATION, no real '
    + 'payment; use --testnet for a read-only read-back of the '
    + 'existing anchor hash)',
    { settled: true, ledger: settled.binding.ledger,
      operationIndex: settled.binding.operationIndex,
      mismatchedEvidenceRejected: true,
      mismatchedOutcome: mismatched.outcome });

  // 6 valid receipt verified
  const receipt = sealReceipt({
    paymentId: f.idempotencyKey, sender: f.source,
    destination: f.destination, asset: 'XLM', amount: f.amount,
    memo: f.memo, idempotencyKey: f.idempotencyKey,
    preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
    status: 'VERIFIED', transactionHash: f.hash, operationIndex: 0,
    ledger: f.ledger, ledgerVerificationResult: 'proven',
    recoveryActions: [], reconciliationResult: 'settled_verified',
    issuedAtMs: f.nowMs, evidenceFetchedAtMs: f.nowMs,
    evidenceFreshnessMs: 600000 });
  const verified = verifyReceipt(receipt);
  check(verified.ok, 'step 6 genuine receipt must verify');
  step(6, 'SETTLEMENT_PROOF', 'valid receipt verified', 'VERIFIED',
    'sealed receipt integrity digest matches its contents exactly',
    { receiptVerified: true });

  // 7 tampered receipt rejected
  const tampered = verifyReceipt({ ...receipt, amount: '2500' });
  check(!tampered.ok, 'step 7 tampered receipt must be rejected');
  step(7, 'SETTLEMENT_PROOF', 'tampered receipt rejected', 'REJECTED',
    'amount edited 25 -> 2500 after sealing: integrity digest '
    + 'mismatch, receipt refused',
    { tamperedRejected: true, detail: tampered.detail });

  let testnetReadback = null;
  if (testnet) {
    // Read-only verification of the EXISTING anchor transaction.
    // Failure is UNVERIFIED with the reason, never a fabricated PASS.
    try {
      const res = await fetchFn(
        `${horizonUrl}/transactions/${ANCHOR_REFERENCE.anchorTx}`,
        { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`Horizon HTTP ${res.status}`);
      const tx = await res.json();
      const ok = tx.successful === true
        && tx.ledger === ANCHOR_REFERENCE.ledger;
      testnetReadback = { label: 'TESTNET',
        provesSettlementOfDemoPayment: false,
        status: ok ? 'VERIFIED' : 'UNVERIFIED',
        anchorTx: ANCHOR_REFERENCE.anchorTx,
        detail: ok
          ? `existing anchor tx successful at ledger ${tx.ledger} `
            + '(read-only; anchor proves commitment, not correctness)'
          : `anchor tx mismatch: successful=${tx.successful} `
            + `ledger=${tx.ledger}, expected true/${ANCHOR_REFERENCE.ledger}` };
    } catch (e) {
      testnetReadback = { label: 'TESTNET', status: 'UNVERIFIED',
        provesSettlementOfDemoPayment: false,
        anchorTx: ANCHOR_REFERENCE.anchorTx,
        detail: `network check failed (${String(e.message).slice(0, 120)}); `
          + 'no data substituted, do not cite as verified' };
    }
  }

  return { demo: 'stellar-praesidium demo 60-7', ok: true,
    flow: [
      { phase: 'PROBLEM', detail: 'a payout replayed, or submitted '
        + 'with an UNKNOWN outcome, double-pays the seller if it is '
        + 'retried blindly' },
      { phase: 'PROTECTION', steps: [1, 2], detail: 'validate, '
        + 'reserve exactly once, duplicate blocked' },
      { phase: 'RECOVERY', steps: [3, 4], detail: 'UNKNOWN held, '
        + 'blind retry/reissue refused; resolution only by proof' },
      { phase: 'SETTLEMENT_PROOF', steps: [5, 6, 7],
        detail: 'reservation-bound ledger evidence (mismatch rejected), '
        + 'sealed receipt verified, tampered receipt rejected' }],
    verdict: 'duplicate prevented, UNKNOWN recovered by ledger '
      + 'proof with zero reissues, settlement evidence verified '
      + '— SIMULATION; the optional TESTNET read-back is a '
      + 'separate existing anchor and proves commitment only, '
      + 'not settlement of this demo payment',
    label: 'SIMULATION (7 offline steps over fixture evidence; '
      + 'nothing signed, submitted, or settled)',
    steps, testnetReadback,
    elapsedMs: Math.round(performance.now() - started),
    signed: false, submitted: false, settled: false,
    pilot: 0, independentReviewer: 0 };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const json = process.argv.includes('--json');
  runDemo607({ testnet: process.argv.includes('--testnet') })
    .then(r => {
      if (json) { console.log(JSON.stringify(r, null, 2)); return; }
      console.log(`Stellar Praesidium demo 60-7 — ${r.label}`);
      console.log(`[PROBLEM] ${r.flow[0].detail}`);
      for (const s of r.steps)
        console.log(`[${s.step}][${s.phase}] ${s.name}: ${s.outcome} `
          + `(${s.label}) — ${s.reason}`);
      console.log(`Verdict: ${r.verdict}`);
      if (r.testnetReadback)
        console.log(`[testnet] ${r.testnetReadback.status} `
          + `(${r.testnetReadback.label}) ${r.testnetReadback.detail}`);
      console.log(`Done in ${r.elapsedMs} ms (budget 60 s). `
        + 'Pilot 0, independent reviewer 0, not production-ready.');
    })
    .catch(e => { console.error(`FAIL demo 60-7: ${e.message}`);
      process.exit(1); });
}

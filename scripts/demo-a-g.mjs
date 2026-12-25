// Demo A-G — one command, seven labelled outcomes:
//
//   npm run demo:a-g              offline SIMULATION (default)
//   npm run demo:a-g -- --json    machine-readable
//   npm run demo:a-g -- --testnet also read the existing testnet
//                                 anchor back (read-only, TESTNET
//                                 label; network failure = UNVERIFIED,
//                                 never PASS, never substituted data)
//
//   A GO          valid payout validates + reserves exactly once
//   B RISKY       suspicious destination: manual review, do not sign yet
//   C WILL FAIL   destination has no trustline: cannot land, repair named
//   D BLOCKED     duplicate payout attempt refused by the guard
//   E UNKNOWN     submitted outcome uncertain: held, never blind-retried
//   F SETTLED     ledger evidence bound to the reservation proves it
//   G REJECTED + UNVERIFIED
//                 tampered receipt rejected; receipt without ledger
//                 evidence stays UNVERIFIED (not settled, not safe)
//
// A-G run the real production engines (assurance, duplicate guard,
// recovery autopilot, ledger settlement binding, evidence receipt)
// over deterministic fixture evidence. That is SIMULATION: nothing is
// signed, submitted, or settled, and F's "ledger" is a fixture
// Horizon response. Real testnet counterparts already recorded:
// docs/TESTNET-EVIDENCE-10.json and docs/pilot-validation-evidence.json
// (operator-run). The only live network action here is the optional
// read-only anchor read-back; it deploys/anchors/signs nothing.
import * as S from '@stellar/stellar-sdk';
import { validateAssurance } from '../src/assurance.mjs';
import { DuplicateGuard, MemoryGuardStore } from '../src/engines/guard.mjs';
import { RecoveryAutopilot } from '../src/top5.mjs';
import { fetchHorizonSettlement } from '../src/ledger-settlement.mjs';
import { sealReceipt, verifyReceipt } from '../src/evidence-receipt.mjs';
import { ANCHOR_REFERENCE } from '../demo/judge-demo.mjs';

const enc = b => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, b));
export const DEMO_AG_FIXTURE = Object.freeze({
  source: enc(31), destination: enc(32), issuer: enc(33),
  amount: '25', memo: 'demo-a-g', idempotencyKey: 'demo-a-g-1',
  sequence: '101', networkPassphrase: S.Networks.TESTNET,
  nowMs: 1766534400000,
});
const check = (cond, msg) => { if (!cond) throw new Error(msg); };

function fixture() {
  const f = DEMO_AG_FIXTURE;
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
  return { f, input, evidence, payout,
    guard: new DuplicateGuard(new MemoryGuardStore()) };
}

export async function runDemoAG({ testnet = false, fetchFn = fetch,
  horizonUrl = ANCHOR_REFERENCE.horizonUrl, timeoutMs = 8000 } = {}) {
  const ctx = fixture();
  const { f } = ctx;
  const rows = [];
  const row = (id, outcome, detail, extra = {}) => rows.push(
    { id, outcome, label: 'SIMULATION', detail, ...extra });

  // A GO
  const go = validateAssurance(ctx.input, ctx.evidence, { nowMs: f.nowMs });
  check(go.verdict === 'GO' && go.goIsNotGuarantee === true,
    `A must GO, got ${go.verdict}`);
  const first = ctx.guard.reserve(ctx.payout, 'demo-a-g');
  check(first.reserved, 'A reservation must succeed');
  ctx.reservation = first;
  row('A', 'GO', 'valid payout validated and reserved once; '
    + 'GO is a snapshot verdict, not a guarantee and not a settlement',
    { verdict: go.verdict, reserved: true });

  // B RISKY
  const risky = validateAssurance(
    { ...ctx.input, idempotencyKey: 'demo-a-g-risky' },
    { ...ctx.evidence, suspiciousDestination: true }, { nowMs: f.nowMs });
  check(risky.verdict === 'RISKY'
    && risky.reasonCodes.includes('DESTINATION_SUSPICIOUS'),
    `B must RISKY, got ${risky.verdict} ${risky.reasonCodes}`);
  row('B', 'RISKY', 'destination flagged suspicious: manual review '
    + 'before signing; RISKY never proceeds to signing automatically',
    { verdict: risky.verdict, reasonCodes: risky.reasonCodes });

  // C WILL FAIL
  const asset = `USDC:${f.issuer}`;
  const willFail = validateAssurance(
    { ...ctx.input, asset, idempotencyKey: 'demo-a-g-trustline' },
    { fetchedAtMs: f.nowMs,
      senderAccount: { exists: true, sequence: '100', balanceXlm: '1000',
        subentryCount: 1,
        balances: { [asset]: { balance: '100', limit: '1000',
          authorized: true } } },
      destAccount: { exists: true, sequence: '7', balanceXlm: '10',
        subentryCount: 0, balances: {} } },
    { nowMs: f.nowMs });
  check(willFail.verdict === 'WILL_FAIL'
    && willFail.reasonCodes.includes('DESTINATION_NO_TRUSTLINE'),
    `C must WILL_FAIL, got ${willFail.verdict} ${willFail.reasonCodes}`);
  row('C', 'WILL FAIL', 'destination has no trustline for the asset; '
    + 'repair: recipient adds trustline, then re-validate',
    { verdict: willFail.verdict, reasonCodes: willFail.reasonCodes });

  // D BLOCKED (duplicate)
  const dup = ctx.guard.reserve(ctx.payout, 'demo-a-g');
  check(!dup.reserved && dup.blocked, 'D duplicate must be blocked');
  row('D', 'BLOCKED', 'same payment identity reserved again: refused, '
    + 'the seller cannot be paid twice by replay',
    { reserved: false, blocked: true });

  // E UNKNOWN
  const autopilot = new RecoveryAutopilot({ lookup: async () => null });
  autopilot.track(f.idempotencyKey, { hash: 'ab'.repeat(32) });
  const unknown = await autopilot.reconcile(f.idempotencyKey);
  check(unknown.state === 'UNKNOWN' && unknown.action === 'WAIT_NO_RETRY',
    `E must hold UNKNOWN, got ${unknown.state}/${unknown.action}`);
  row('E', 'UNKNOWN', 'no ledger proof yet: held for investigation by '
    + 'hash, never blind-retried or blind-reissued',
    { state: unknown.state, action: unknown.action, blindRetry: false });

  // F SETTLED (simulated ledger evidence bound to the reservation)
  const hash = 'cd'.repeat(32);
  const reservation = { reservationId: first.reservationId,
    payout: { sender: f.source, destination: f.destination, asset: 'XLM',
      amount: '25.0000000', memo: f.memo } };
  const horizonFixture = async url => ({ ok: true, status: 200,
    json: async () => url.includes('/operations')
      ? { _embedded: { records: [{ type: 'payment', to: f.destination,
            from: f.source, source_account: f.source,
            asset_type: 'native', amount: '25.0000000' }] }, _links: {} }
      : { hash, successful: true, ledger: 123456, operation_count: 1,
          source_account: f.source, memo: f.memo, memo_type: 'text',
          created_at: new Date(f.nowMs - 60000).toISOString() } });
  const settled = await fetchHorizonSettlement(reservation, hash,
    { network: 'testnet', fetchFn: horizonFixture, nowMs: f.nowMs });
  check(settled.settled === true && settled.binding.operationIndex === 0,
    `F must settle on bound evidence, got ${settled.outcome}`);
  row('F', 'SETTLED', 'ledger evidence matches sender/destination/'
    + 'asset/amount/memo and operation index: settlement proven '
    + '(fixture Horizon response — SIMULATION, no real payment)',
    { settled: true, ledger: settled.binding.ledger,
      operationIndex: settled.binding.operationIndex });

  // G REJECTED + UNVERIFIED
  const receipt = sealReceipt({
    paymentId: f.idempotencyKey, sender: f.source,
    destination: f.destination, asset: 'XLM', amount: f.amount,
    memo: f.memo, idempotencyKey: f.idempotencyKey,
    preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
    status: 'UNKNOWN', transactionHash: null, operationIndex: null,
    ledger: null, ledgerVerificationResult: 'not_proven',
    recoveryActions: [], reconciliationResult: 'unknown_not_submitted',
    issuedAtMs: f.nowMs, evidenceFetchedAtMs: f.nowMs,
    evidenceFreshnessMs: 600000 });
  check(verifyReceipt(receipt).ok, 'G genuine receipt must verify');
  const tampered = verifyReceipt({ ...receipt, amount: '2500' });
  check(!tampered.ok, 'G tampered receipt must be rejected');
  const stale = validateAssurance(ctx.input,
    { ...ctx.evidence, fetchedAtMs: f.nowMs - 3600_000 },
    { nowMs: f.nowMs });
  check(stale.verdict === 'UNVERIFIED',
    `G stale evidence must be UNVERIFIED, got ${stale.verdict}`);
  row('G', 'REJECTED + UNVERIFIED', 'tampered receipt (amount '
    + '25 -> 2500) rejected; stale account evidence is UNVERIFIED, '
    + 'never upgraded to GO/SETTLED',
    { tamperedRejected: true, staleVerdict: stale.verdict });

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
        status: ok ? 'VERIFIED' : 'UNVERIFIED',
        detail: ok
          ? `existing anchor tx successful at ledger ${tx.ledger} `
            + '(read-only; anchor proves commitment, not correctness)'
          : `anchor tx mismatch: successful=${tx.successful} `
            + `ledger=${tx.ledger}, expected true/${ANCHOR_REFERENCE.ledger}` };
    } catch (e) {
      testnetReadback = { label: 'TESTNET', status: 'UNVERIFIED',
        detail: `network check failed (${String(e.message).slice(0, 120)}); `
          + 'no data substituted, do not cite as verified' };
    }
  }

  return { demo: 'stellar-praesidium demo A-G', ok: true,
    label: 'SIMULATION (A-G offline fixture evidence; nothing signed, '
      + 'submitted, or settled)',
    testnetCounterparts: ['docs/TESTNET-EVIDENCE-10.json',
      'docs/pilot-validation-evidence.json'],
    rows, testnetReadback,
    signed: false, submitted: false, settled: false,
    pilot: 0, independentReviewer: 0 };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const json = process.argv.includes('--json');
  runDemoAG({ testnet: process.argv.includes('--testnet') })
    .then(r => {
      if (json) { console.log(JSON.stringify(r, null, 2)); return; }
      console.log(`Stellar Praesidium demo A-G — ${r.label}`);
      for (const s of r.rows)
        console.log(`[${s.id}] ${s.outcome.padEnd(22)} (${s.label}) ${s.detail}`);
      if (r.testnetReadback)
        console.log(`[testnet] ${r.testnetReadback.status} `
          + `(${r.testnetReadback.label}) ${r.testnetReadback.detail}`);
      console.log('Real testnet counterparts (operator-run, recorded): '
        + r.testnetCounterparts.join(', ')
        + '. Pilot 0, independent reviewer 0, not production-ready.');
    })
    .catch(e => { console.error(`FAIL demo A-G: ${e.message}`);
      process.exit(1); });
}

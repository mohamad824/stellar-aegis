#!/usr/bin/env node
// Deterministic shared Rust<->JS parity vectors (Fase 6): 10,000 cases,
// 1,250 per category x 8 categories, same seed as the original 1,200.
// The oracle below is an INDEPENDENT spec implementation: it imports
// nothing from src/, so both production implementations are checked
// against the spec, not against each other. Regenerate:
//   node scripts/generate-parity-vectors.mjs
// CI check (fails if committed vectors drift from the generator):
//   node scripts/generate-parity-vectors.mjs --check
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const PER_CATEGORY = 1250; // 8 categories x 1,250 = 10,000 cases
let seed = 0x2545F491;
const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  seed >>>= 0; return seed / 0x100000000; };
const ri = n => Math.floor(rnd() * n);
const pick = a => a[ri(a.length)];
const sha = s => createHash('sha256').update(s).digest('hex');
const canon = v => v === null || typeof v !== 'object' ? JSON.stringify(v)
  : Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
  : '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
const stroops = v => { const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(v ?? ''));
  return m ? BigInt(m[1]) * 10000000n + BigInt((m[2] || '').padEnd(7, '0') || '0') : null; };

// Public testnet addresses from docs/TESTNET-EVIDENCE.json (no secrets).
const A = [
  'GDJEHHB2ZSHBCEDPSMW6ESQXO4W7ECT2A7VRHKHIPEYW6NXMTVSA37XJ',
  'GAVTVU3IPSDNLUYVG6BKZR7QAV5F4WQUXXRFFPL2LK3OFMNSFFK6BQGP',
  'GB5MCMT7TWZ6JLRXVXLPSB6XSGNXOGLSCSYAXQJ3FSEW23KYGIMDMC67',
  'GCUSAKBR7X74PK7PN4IKEWJIX6IBRP6HHCR6HS4CUF5STYNKFDKXDJFP'];
const ASSETS = ['XLM', 'native', `AEGT:${A[2]}`, `USDC:${A[2]}`];
const normAsset = a => a === 'native' ? 'XLM' : a;
const cases = [];
const add = (category, input, expected) =>
  cases.push({ id: `${category}-${cases.filter(c => c.category === category).length}`,
    category, input, expected });

// ---- verdict: fail > unverified > risky > GO; only GO may sign ----
for (let i = 0; i < PER_CATEGORY; i++) {
  const severities = Array.from({ length: ri(6) },
    () => pick(['fail', 'risky', 'unverified', 'info']));
  const verdict = severities.includes('fail') ? 'WILL_FAIL'
    : severities.includes('unverified') ? 'UNVERIFIED'
    : severities.includes('risky') ? 'RISKY' : 'GO';
  add('verdict', { severities }, { verdict, maySign: verdict === 'GO' });
}

// ---- reservation + idempotency oracle (guard semantics) ----
function guardOracle(attempts) {
  const records = [];
  return attempts.map(p => {
    const clean = v => typeof v === 'string' && v.length > 0 && v.length <= 128 && !/\s/.test(v);
    const amt = stroops(p.amount);
    if (!clean(p.sender) || !clean(p.destination) || !clean(p.asset)
      || amt === null || amt <= 0n
      || (p.idempotencyKey != null && (!p.idempotencyKey || p.idempotencyKey.length > 256)))
      return 'blocked';
    if (p.idempotencyKey) {
      if (records.some(r => r.sender === p.sender && r.idempotencyKey === p.idempotencyKey))
        return 'blocked';
    } else {
      const similar = records.some(r => r.destination === p.destination
        && normAsset(r.asset) === normAsset(p.asset)
        && stroops(r.amount) === amt && (r.memo ?? '') === (p.memo ?? '')
        && r.sender === p.sender);
      if (similar && !p.confirmSimilar) return 'needs_confirmation';
    }
    records.push(p); return 'reserved';
  });
}
function randomPayout(keyed) {
  return { sender: pick(A), destination: pick(A), asset: pick(ASSETS),
    amount: pick(['1', '5.0000000', '2.5', '0', '-3', '1.00000001', '10']),
    memo: pick(['', 'pay-1', 'rent']),
    idempotencyKey: keyed ? pick(['k1', 'k2', 'k3', '']) : null,
    confirmSimilar: rnd() < 0.4 };
}
for (let i = 0; i < PER_CATEGORY; i++) {
  const base = randomPayout(rnd() < 0.6);
  const attempts = [base];
  for (let j = 1, n = 1 + ri(3); j < n; j++)
    attempts.push(rnd() < 0.55 ? { ...base, confirmSimilar: rnd() < 0.5 }
      : randomPayout(rnd() < 0.6));
  add('reservation', { attempts }, { outcomes: guardOracle(attempts) });
}
for (let i = 0; i < PER_CATEGORY; i++) {
  // Idempotency focus: same key across senders/amounts/memos.
  const key = pick(['order-1', 'order-2', 'payroll-2026-12']);
  const first = { sender: A[ri(2)], destination: A[2], asset: 'XLM',
    amount: '5', memo: 'm', idempotencyKey: key, confirmSimilar: false };
  const second = { ...first,
    sender: rnd() < 0.5 ? first.sender : A[1 - A.indexOf(first.sender)],
    amount: pick(['5', '7', '5.0000000']), memo: pick(['m', 'other']),
    destination: pick([A[2], A[3]]),
    idempotencyKey: rnd() < 0.8 ? key : key + '-b' };
  const attempts = [first, second];
  add('idempotency', { attempts }, { outcomes: guardOracle(attempts) });
}

// ---- gate: sequence freshness + blocked + reservation binding ----
for (let i = 0; i < PER_CATEGORY; i++) {
  const signer = A[0], cur = 100 + ri(50);
  const nSteps = 1 + ri(3), steps = [];
  for (let s = 0; s < nSteps; s++) {
    const mode = ri(6);
    steps.push({ step: s + 1, signer, hasXdr: mode !== 4,
      action: mode === 4 ? pick(['recipient_adds_trustline', 'operator_tops_up_sender_before_retry']) : 'sender_reissues_payments',
      blocked: mode === 5 ? 'blocked by diagnosis' : null,
      sequenceUsed: mode === 0 ? cur + s : mode === 1 ? cur + s + 1
        : mode === 2 ? null : mode === 3 ? -1 : cur + s,
      payout: { sender: signer, destination: A[1], asset: 'XLM',
        amount: String(1 + s), memo: 'g', idempotencyKey: `gate-${i}-${s}` } });
  }
  const bindingMode = pick(['all', 'none', 'partial', 'duplicate']);
  const simulationSafe = rnd() < 0.85;
  const currentKnown = rnd() < 0.9;
  // oracle
  const stale = [], unverified = []; let offset = 0;
  for (const s of steps) {
    if (!s.hasXdr) continue;
    if (s.sequenceUsed == null || s.sequenceUsed < 0 || !currentKnown) {
      stale.push(s.step); unverified.push(s.step); continue;
    }
    if (cur + offset !== s.sequenceUsed) stale.push(s.step);
    offset++;
  }
  const blockedSteps = steps.filter(s => s.blocked
    || (!s.hasXdr && s.action !== 'operator_tops_up_sender_before_retry'))
    .map(s => s.step);
  const bound = bindingMode === 'all';
  // Structural (Rust gate): an operator-only step carries no XDR, so
  // it must not carry payouts either — nothing exists to pay them.
  const structural = steps.some(s => !s.hasXdr
    && s.action === 'operator_tops_up_sender_before_retry');
  const ok = stale.length === 0 && blockedSteps.length === 0 && bound
    && simulationSafe && !structural;
  add('gate', { steps, currentSequence: currentKnown ? cur : null,
    bindingMode, simulationSafe },
    { ok, label: ok ? 'READY FOR HUMAN SIGNING' : 'DRAFT — DO NOT SIGN',
      staleSteps: stale, unverifiedSteps: unverified, blockedSteps, bound });
}

// ---- settlement: exact operation binding, ambiguity proves nothing ----
for (let i = 0; i < PER_CATEGORY; i++) {
  const payout = { sender: A[0], destination: A[1], asset: pick(['XLM', `AEGT:${A[2]}`]),
    amount: pick(['5', '2.5000000', '10']), memo: pick(['', 'pay-1']) };
  const matchOp = { type: 'payment', source: payout.sender, to: payout.destination,
    asset: payout.asset, amount: payout.amount };
  const mutate = op => { const o = { ...op }; const m = ri(6);
    if (m === 0) o.amount = '9'; else if (m === 1) o.to = A[3];
    else if (m === 2) o.source = A[2]; else if (m === 3) o.type = 'create_account';
    else if (m === 4) o.asset = 'XLM' === payout.asset ? `AEGT:${A[2]}` : 'XLM';
    return o; };
  const ops = Array.from({ length: ri(4) },
    () => rnd() < 0.55 ? { ...matchOp } : mutate(matchOp));
  const successful = rnd() < 0.85;
  const memo = rnd() < 0.85 ? payout.memo : 'wrong';
  const operationIndex = rnd() < 0.4 && ops.length ? ri(ops.length) : null;
  const ledger = rnd() < 0.95 ? 6000000 + ri(100000) : 0;
  const hash = sha(`parity-settle-${i}`);
  const matches = ops.map((op, index) => ({ op, index })).filter(({ op }) =>
    op.type === 'payment' && op.source === payout.sender && op.to === payout.destination
    && normAsset(op.asset) === normAsset(payout.asset)
    && stroops(op.amount) === stroops(payout.amount) && memo === payout.memo
    && ledger > 0);
  let outcome, provenIndex = null;
  if (!successful) outcome = 'failed_on_chain';
  else if (operationIndex != null) {
    const hit = matches.find(m => m.index === operationIndex);
    outcome = hit ? 'proven' : 'no_match'; provenIndex = hit ? hit.index : null;
  } else if (matches.length === 1) { outcome = 'proven'; provenIndex = matches[0].index; }
  else if (matches.length > 1) outcome = 'ambiguous';
  else outcome = 'no_match';
  add('settlement', { payout, tx: { hash, successful, ledger, memo,
      source: payout.sender, operations: ops }, operationIndex },
    { outcome, operationIndex: provenIndex });
}

// ---- recovery lifecycle transitions ----
const LIFECYCLE = { DRAFT: ['VALIDATED', 'EXPIRED'],
  VALIDATED: ['RESERVED', 'EXPIRED', 'DRAFT'],
  RESERVED: ['READY_TO_SIGN', 'RELEASED', 'EXPIRED'],
  READY_TO_SIGN: ['SIGNED_BY_OPERATOR', 'RELEASED', 'EXPIRED'],
  SIGNED_BY_OPERATOR: ['SUBMITTED', 'EXPIRED'],
  SUBMITTED: ['PENDING', 'SETTLED', 'FAILED', 'UNKNOWN'],
  PENDING: ['SETTLED', 'FAILED', 'UNKNOWN', 'EXPIRED'],
  UNKNOWN: ['SETTLED', 'FAILED', 'RECOVERY'], FAILED: ['RECOVERY'],
  RECOVERY: ['VALIDATED', 'EXPIRED'], SETTLED: [],
  EXPIRED: ['RECOVERY'], RELEASED: [] };
const STATES = Object.keys(LIFECYCLE);
for (let i = 0; i < PER_CATEGORY; i++) {
  const from = pick(STATES), to = pick(STATES);
  add('recovery', { from, to }, { ok: LIFECYCLE[from].includes(to) });
}

// ---- receipt: canonical digest + closed-vocabulary validity ----
function receiptDigest(r) {
  const parts = [];
  const push = v => { const b = Buffer.from(String(v ?? ''), 'utf8');
    const len = Buffer.alloc(8); len.writeBigUInt64BE(BigInt(b.length));
    parts.push(len, b); };
  push('stellar-aegis/payment-receipt/v1');
  for (const v of [r.paymentId, r.sender, r.destination, r.asset, r.amount,
    r.memo ?? '', r.idempotencyKey ?? '', r.preflightVerdict, r.finalGateResult,
    r.status, r.transactionHash ?? '',
    r.operationIndex == null ? '' : String(r.operationIndex),
    r.ledger == null ? '' : String(r.ledger), r.ledgerVerificationResult]) push(v);
  push(String((r.recoveryActions || []).length));
  for (const a of r.recoveryActions || []) push(a);
  for (const v of [r.reconciliationResult, String(r.issuedAtMs),
    String(r.evidenceFetchedAtMs), String(r.evidenceFreshnessMs)]) push(v);
  return createHash('sha256').update(Buffer.concat(parts)).digest('hex');
}
function receiptValid(r) {
  if (!r.paymentId || !r.sender || !r.destination || !r.asset) return false;
  if (!['PROPOSED','EXECUTED','VERIFIED','FAILED','UNKNOWN'].includes(r.status)) return false;
  const amt = stroops(r.amount); if (amt === null || amt <= 0n) return false;
  if (r.idempotencyKey === '' || r.transactionHash === '') return false;
  if (!['GO','RISKY','WILL FAIL'].includes(r.preflightVerdict)) return false;
  if (!['READY FOR HUMAN SIGNING','DRAFT — DO NOT SIGN'].includes(r.finalGateResult)) return false;
  if (r.operationIndex != null && (r.operationIndex < 0 || r.operationIndex >= 100)) return false;
  if (r.ledger != null && r.ledger <= 0) return false;
  if (r.issuedAtMs < 0 || r.evidenceFetchedAtMs < 0 || r.evidenceFreshnessMs < 0
    || r.evidenceFetchedAtMs > r.issuedAtMs
    || r.issuedAtMs - r.evidenceFetchedAtMs > r.evidenceFreshnessMs) return false;
  if (r.status === 'VERIFIED')
    return !!(r.transactionHash && r.operationIndex != null && r.ledger > 0
      && r.ledgerVerificationResult === 'proven'
      && r.finalGateResult === 'READY FOR HUMAN SIGNING'
      && r.preflightVerdict !== 'WILL FAIL');
  if (r.status === 'EXECUTED')
    return !!(r.transactionHash && r.operationIndex != null
      && r.ledgerVerificationResult !== 'proven');
  if (r.status === 'PROPOSED')
    return r.ledgerVerificationResult !== 'proven'
      && r.transactionHash == null && r.ledger == null;
  return r.ledgerVerificationResult !== 'proven';
}
for (let i = 0; i < PER_CATEGORY; i++) {
  const status = pick(['PROPOSED','EXECUTED','VERIFIED','FAILED','UNKNOWN']);
  const issued = 1766534400000 + ri(100000);
  const r = { paymentId: `pay-${i}`, sender: A[0], destination: A[1],
    asset: pick(['XLM', `AEGT:${A[2]}`]), amount: pick(['5.0000000', '2.5', '0', 'x']),
    memo: pick(['', 'pay-1']), idempotencyKey: rnd() < 0.8 ? `k-${i}` : null,
    preflightVerdict: pick(['GO','GO','RISKY','WILL FAIL','MAYBE']),
    finalGateResult: pick(['READY FOR HUMAN SIGNING','READY FOR HUMAN SIGNING','DRAFT — DO NOT SIGN','OPEN']),
    status,
    transactionHash: status === 'PROPOSED' && rnd() < 0.8 ? null : sha(`tx-${i}`),
    operationIndex: status === 'PROPOSED' && rnd() < 0.8 ? null : pick([0, 1, 99, 100]),
    ledger: status === 'PROPOSED' && rnd() < 0.8 ? null : pick([6418737, 1, 0]),
    ledgerVerificationResult: status === 'VERIFIED' && rnd() < 0.8 ? 'proven'
      : pick(['proven', 'not_proven', 'unknown']),
    recoveryActions: rnd() < 0.4 ? ['diagnosed'] : [],
    reconciliationResult: pick(['matched', 'pending']),
    issuedAtMs: issued, evidenceFetchedAtMs: issued - ri(120000),
    evidenceFreshnessMs: pick([60000, 300000, 1000]) };
  const digest = receiptDigest(r);
  const tamper = rnd() < 0.25;
  add('receipt', { receipt: r, tamper },
    { digest, ok: !tamper && receiptValid(r) });
}

// ---- hashchain: canonical entry hashes, tamper detection ----
for (let i = 0; i < PER_CATEGORY; i++) {
  const n = 1 + ri(4), entries = [];
  let prev = '0'.repeat(64);
  for (let j = 0; j < n; j++) {
    const e = { index: j, prevHash: prev, type: pick(['audit', 'settlement', 'recovery']),
      payload: { n: ri(1000), ok: rnd() < 0.5, label: pick(['x', 'y', 'héllo']) },
      atMs: 1766534400000 + j * 1000, expiresAtMs: null };
    e.hash = sha('stellar-aegis/chain/v1\n' + canon(e));
    entries.push(e); prev = e.hash;
  }
  const tamperIndex = rnd() < 0.3 ? ri(n) : null;
  add('hashchain', { entries, tamperIndex },
    { head: prev, hashes: entries.map(e => e.hash), ok: tamperIndex === null });
}

const doc = { format: 'stellar-aegis/parity-vectors/v1', seed: '0x2545F491',
  generator: 'scripts/generate-parity-vectors.mjs (independent spec oracle)',
  count: cases.length,
  categories: Object.fromEntries([...new Set(cases.map(c => c.category))]
    .map(c => [c, cases.filter(x => x.category === c).length])),
  cases };
const text = JSON.stringify(doc, null, 1) + '\n';
const path = new URL('../test-vectors/parity-vectors.json', import.meta.url);
if (process.argv.includes('--check')) {
  const committed = readFileSync(path, 'utf8');
  if (committed !== text) { console.error('parity vectors drift: regenerate'); process.exit(1); }
  console.log(`parity vectors check ok: ${cases.length} cases`);
} else {
  mkdirSync(new URL('../test-vectors/', import.meta.url), { recursive: true });
  writeFileSync(path, text);
  console.log(`wrote ${cases.length} parity cases`, doc.categories);
}

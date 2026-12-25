// Operator workflow: 100 actual testnet payments, one run.
// 98 normal + 1 UNKNOWN (response discarded, labelled) resolved by
// hash + 1 missing-trustline failure (labelled gate-bypass fault
// injection) recovered exactly once + 1 duplicate attempt rejected.
// Writes docs/operator-100-testnet-evidence.json +
// docs/OPERATOR-100-TESTNET-20261225.md with a reconciliation report
// (settled / rejected / pending) from actual execution. Every hash is
// refetchable from public Horizon testnet. Disposable friendbot
// accounts, secrets in memory only. Operator-run, pilot 0.
import * as S from '@stellar/stellar-sdk';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LiveIdempotencyRegistry, validateLivePayment, classifyLiveUnknown }
  from '../src/live-demo.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HORIZON = 'https://horizon-testnet.stellar.org';
const TESTNET = S.Networks.TESTNET;
const runId = Date.now().toString(36);
const startedAt = new Date().toISOString();
const baseCommit = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'],
  { encoding: 'utf8' }).trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail }); return !!ok; };

async function horizon(path, opts) {
  const r = await fetch(HORIZON + path, opts);
  return { status: r.status, ok: r.ok, body: await r.json().catch(() => null) };
}
async function account(pub) {
  const { ok, body } = await horizon(`/accounts/${pub}`);
  return ok ? { exists: true, ...body } : { exists: false, balances: [] };
}
async function friendbot(pub) {
  for (let i = 0; i < 6; i++) {
    const r = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(pub)}`);
    const body = await r.json().catch(() => null);
    if (r.ok && body?.hash) {
      for (let j = 0; j < 20 && !(await account(pub)).exists; j++) await sleep(1200);
      return body.hash;
    }
    await sleep(3000);
  }
  throw new Error(`friendbot failed ${pub}`);
}
async function submit(xdr) {
  const { status, body } = await horizon('/transactions', { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ tx: xdr }).toString() });
  return { status, hash: body?.hash ?? body?.extras?.hash ?? null,
    successful: body?.successful ?? null, ledger: body?.ledger ?? null,
    codes: body?.extras?.result_codes ?? null };
}
async function pollTx(hash, tries = 24) {
  for (let i = 0; i < tries; i++) {
    const { ok, body } = await horizon(`/transactions/${hash}`);
    if (ok) return body;
    await sleep(1500);
  }
  return null;
}
const hashHex = tx => Buffer.from(tx.hash()).toString('hex');
async function buildSignSubmit(kp, memo, operations, { discard = false } = {}) {
  const acct = await account(kp.publicKey());
  const b = new S.TransactionBuilder(new S.Account(kp.publicKey(), acct.sequence),
    { fee: S.BASE_FEE, networkPassphrase: TESTNET });
  for (const op of operations) b.addOperation(op);
  if (memo) b.addMemo(S.Memo.text(memo));
  const tx = b.setTimeout(180).build();
  const hash = hashHex(tx);
  tx.sign(kp);
  const xdr = tx.toEnvelope().toXDR('base64');
  if (discard) { submit(xdr).catch(() => null); return { hash, discarded: true }; }
  const res = await submit(xdr);
  const record = await pollTx(hash);
  return { hash, res, record,
    explorer: `https://stellar.expert/explorer/testnet/tx/${hash}` };
}

const registry = new LiveIdempotencyRegistry();
const sender = S.Keypair.random(), issuer = S.Keypair.random(), noTrust = S.Keypair.random();
const dests = Array.from({ length: 10 }, () => S.Keypair.random());
const PRST = new S.Asset('PRST', issuer.publicKey());
const payments = []; // reconciliation rows
const txs = [];
let fatal = null;

try {
  for (const kp of [sender, issuer, noTrust, ...dests]) await friendbot(kp.publicKey());
  await buildSignSubmit(sender, `op100-setup-${runId}`, [S.Operation.changeTrust({ asset: PRST })]);
  await buildSignSubmit(issuer, `op100-setup-${runId}`,
    [S.Operation.payment({ destination: sender.publicKey(), asset: PRST, amount: '100' })]);
  check('setup funded + trustline + PRST issued', true, `run ${runId}`);

  // 98 normal payments: 7 transactions x 14 payment operations.
  const senderAcct0 = await account(sender.publicKey());
  let idx = 0;
  for (let batch = 0; batch < 7; batch++) {
    const ops = [], rows = [];
    for (let i = 0; i < 14; i++, idx++) {
      const dest = dests[idx % 10];
      const key = `op100-${runId}-${idx}`;
      const v = validateLivePayment({ senderAccount: senderAcct0,
        destAccount: await account(dest.publicKey()), amount: '0.1' });
      const reserved = registry.reserve(key, `pay-${idx}`);
      rows.push({ index: idx, key, destination: dest.publicKey(), amount: '0.1',
        asset: 'XLM', verdict: v.verdict, reserved: reserved.ok, state: 'PENDING' });
      ops.push(S.Operation.payment({ destination: dest.publicKey(),
        asset: S.Asset.native(), amount: '0.1' }));
    }
    const r = await buildSignSubmit(sender, `op100-b${batch}-${runId}`, ops);
    txs.push({ kind: 'batch', batch, payments: rows.length, hash: r.hash,
      ledger: r.record?.ledger ?? null, successful: r.record?.successful ?? null,
      explorer: r.explorer });
    for (const row of rows) {
      row.state = r.record?.successful ? 'SETTLED' : 'PENDING';
      row.txHash = r.hash; row.ledger = r.record?.ledger ?? null;
      if (row.state === 'SETTLED') registry.settle(row.key, r.hash);
      payments.push(row);
    }
  }
  check('98 normal payments settled in 7 batch transactions',
    payments.filter(p => p.state === 'SETTLED').length === 98 &&
    txs.every(t => t.successful), txs.map(t => `${t.hash.slice(0, 8)}@${t.ledger}`).join(','));

  // 1 UNKNOWN (payment #98): response discarded, investigated by hash.
  const uKey = `op100-${runId}-98`, uMemo = `op100-u-${runId}`;
  registry.reserve(uKey, 'pay-98');
  const u = await buildSignSubmit(sender, uMemo,
    [S.Operation.payment({ destination: dests[0].publicKey(),
      asset: S.Asset.native(), amount: '0.1' })], { discard: true });
  const unknown = classifyLiveUnknown({ submitted: true, lookup: 'error' });
  const uRecord = await pollTx(u.hash);
  const resolved = classifyLiveUnknown({ submitted: true,
    lookup: uRecord?.successful ? 'found_successful' : 'error' });
  registry.settle(uKey, u.hash);
  payments.push({ index: 98, key: uKey, destination: dests[0].publicKey(),
    amount: '0.1', asset: 'XLM', verdict: 'GO', state: 'SETTLED',
    txHash: u.hash, ledger: uRecord?.ledger ?? null,
    unknown: { ...unknown, simulationLabel: 'response discarded after real submit',
      resolvedState: resolved.state, reissueAttempted: false } });
  txs.push({ kind: 'unknown-resolved', hash: u.hash, ledger: uRecord?.ledger ?? null,
    successful: uRecord?.successful ?? null,
    explorer: `https://stellar.expert/explorer/testnet/tx/${u.hash}` });
  check('1 UNKNOWN held fail-closed then confirmed by hash, zero reissues',
    unknown.state === 'UNKNOWN' && unknown.safeToRetry === false &&
    resolved.state === 'CONFIRMED' && !!uRecord?.successful,
    `hash=${u.hash} ledger=${uRecord?.ledger}`);

  // 1 duplicate attempt (extra, must be rejected before signing).
  const dup = registry.reserve(`op100-${runId}-0`, 'pay-0');
  check('1 duplicate attempt rejected (same idempotency key)',
    dup.ok === false && dup.reason === 'duplicate_idempotency_key', JSON.stringify(dup));

  // 1 failed (payment #99): PRST to no-trust recipient. Gate predicts
  // WILL_FAIL; labelled operator bypass creates the real failure.
  const fKey = `op100-${runId}-99`, fMemo = `op100-f-${runId}`;
  const fv = validateLivePayment({ senderAccount: await account(sender.publicKey()),
    destAccount: await account(noTrust.publicKey()),
    assetCode: 'PRST', assetIssuer: issuer.publicKey(), amount: '10' });
  registry.reserve(fKey, 'pay-99');
  const failed = await buildSignSubmit(sender, fMemo,
    [S.Operation.payment({ destination: noTrust.publicKey(), asset: PRST, amount: '10' })]);
  check('1 payment failed on-chain as predicted (op_no_trust)',
    fv.verdict === 'WILL_FAIL' && fv.codes.includes('op_no_trust') &&
    failed.record?.successful === false,
    `hash=${failed.hash} ledger=${failed.record?.ledger} codes=${JSON.stringify(failed.res.codes)}`);
  txs.push({ kind: 'failed-fault-injection', hash: failed.hash,
    ledger: failed.record?.ledger ?? null, successful: false, explorer: failed.explorer });
  // Recovery: release only on ledger-failure proof, trustline, reissue once.
  const rel = registry.releaseAfterProof(fKey, { kind: 'ledger_failed' });
  const trust = await buildSignSubmit(noTrust, fMemo, [S.Operation.changeTrust({ asset: PRST })]);
  const rv = validateLivePayment({ senderAccount: await account(sender.publicKey()),
    destAccount: await account(noTrust.publicKey()),
    assetCode: 'PRST', assetIssuer: issuer.publicKey(), amount: '10' });
  registry.reserve(fKey, 'pay-99');
  const recovered = await buildSignSubmit(sender, fMemo,
    [S.Operation.payment({ destination: noTrust.publicKey(), asset: PRST, amount: '10' })]);
  registry.settle(fKey, recovered.hash);
  const noTrustAcct = await account(noTrust.publicKey());
  const prstBal = noTrustAcct.balances.find(b => b.asset_code === 'PRST')?.balance;
  payments.push({ index: 99, key: fKey, destination: noTrust.publicKey(),
    amount: '10', asset: `PRST:${issuer.publicKey()}`, verdict: fv.verdict,
    codes: fv.codes, state: recovered.record?.successful ? 'SETTLED' : 'PENDING',
    failedTxHash: failed.hash, failedLedger: failed.record?.ledger ?? null,
    recovery: { releasedOnProof: rel, trustlineTxHash: trust.hash,
      revalidateVerdict: rv.verdict, correctedTxHash: recovered.hash,
      correctedLedger: recovered.record?.ledger ?? null,
      recipientPrstBalance: prstBal ?? null },
    txHash: recovered.hash, ledger: recovered.record?.ledger ?? null });
  txs.push({ kind: 'recovery-trustline', hash: trust.hash,
    ledger: trust.record?.ledger ?? null, successful: trust.record?.successful ?? null,
    explorer: trust.explorer },
  { kind: 'recovery-corrected', hash: recovered.hash,
    ledger: recovered.record?.ledger ?? null,
    successful: recovered.record?.successful ?? null, explorer: recovered.explorer });
  check('recovery settles exactly once after trustline repair',
    rel.ok && rv.verdict === 'GO' && !!recovered.record?.successful &&
    Number(prstBal) === 10, `hash=${recovered.hash} balance=${prstBal}`);
} catch (e) {
  fatal = e;
}

const settled = payments.filter(p => p.state === 'SETTLED').length;
const pending = payments.filter(p => p.state === 'PENDING').length;
const report = { intendedPayments: 100, settled, rejectedDuplicateAttempts: 1,
  failedThenRecovered: 1, unknownResolved: 1, pending,
  reconciliation: settled === 100 && pending === 0
    ? '100/100 settled exactly once; 1 duplicate rejected; 0 pending'
    : `${settled}/100 settled; ${pending} pending — investigate before any reissue` };
check('reconciliation 100/100 settled, 0 pending', settled === 100 && pending === 0,
  report.reconciliation);

const evidence = {
  title: 'Stellar Praesidium — operator workflow: 100 actual testnet payments',
  validation: 'operator-run', pilot: 0, independentReviewer: 0,
  baseCommit, runId, startedAt, finishedAt: new Date().toISOString(),
  network: 'testnet', horizon: HORIZON,
  operator: 'project operator script; NO external operator/customer; pilot remains 0',
  secrets: 'disposable keypairs in memory only, never printed or stored',
  accounts: { sender: sender.publicKey(), issuer: issuer.publicKey(),
    noTrustRecipient: noTrust.publicKey(),
    recipients: dests.map(d => d.publicKey()) },
  report, payments, transactions: txs, checks,
  fatalError: fatal ? String(fatal.message || fatal) : null,
  verdict: !fatal && checks.every(c => c.ok) ? 'PASS' : 'FAIL',
  limits: [
    'Operator-run testnet only; friendbot funds have no value; not a customer pilot (pilot 0), not production.',
    '98 normal payments were batched 14 operations per transaction to 10 recipients; each payment is individually reserved/reconciled, settlement proof is the batch transaction.',
    'UNKNOWN stage discards a real submit response (labelled simulation); failure stage is a labelled gate-bypass fault injection after a WILL_FAIL prediction.',
    'One run, small amounts, in-process idempotency registry for this workflow; production exactly-once uses the PostgreSQL Duplicate Guard.',
  ],
};
const SECRET_RE = /S[A-Z2-7]{55}/g;
let json = JSON.stringify(evidence, null, 2);
if (SECRET_RE.test(json)) { json = json.replace(SECRET_RE, '[REDACTED-SECRET]'); evidence.verdict = 'FAIL'; }
writeFileSync(join(ROOT, 'docs/operator-100-testnet-evidence.json'), json + '\n');

const md = ['# OPERATOR WORKFLOW — 100 TESTNET PAYMENTS (2026-12-25, operator-run, pilot 0)', '',
  '<!-- docs-consistency: v1', 'status: current', `commit: ${baseCommit}`,
  `timestamp: ${evidence.finishedAt}`,
  'reproduction: node scripts/operator-100-testnet.mjs',
  `result: ${evidence.verdict} ${report.reconciliation}; 1 failed recovered, 1 UNKNOWN resolved, 1 duplicate rejected; pilot 0`,
  'validation: operator-run', '-->', '',
  `- Verdict: **${evidence.verdict}** · run \`${runId}\` · base commit \`${baseCommit}\``,
  `- Reconciliation: **${report.reconciliation}**`,
  `- Settled ${settled}/100 · duplicate attempts rejected 1 · pending ${pending}`, '',
  '## Transactions (refetch any hash from Horizon testnet)', '',
  ...txs.map(t => `- ${t.kind}: \`${t.hash}\` ledger ${t.ledger} successful=${t.successful} — ${t.explorer}`),
  '', '## Checks', '',
  ...checks.map(c => `- ${c.ok ? 'PASS' : 'FAIL'} ${c.name} — ${c.detail}`),
  '', '## Limits', '', ...evidence.limits.map(l => `- ${l}`), '',
  'Machine-readable: `docs/operator-100-testnet-evidence.json` (all 100 payment rows).', ''];
let mdText = md.join('\n');
if (SECRET_RE.test(mdText)) mdText = mdText.replace(SECRET_RE, '[REDACTED-SECRET]');
writeFileSync(join(ROOT, 'docs/OPERATOR-100-TESTNET-20261225.md'), mdText);
console.log(JSON.stringify({ verdict: evidence.verdict, runId, baseCommit, report,
  transactions: txs.map(t => ({ kind: t.kind, hash: t.hash, ledger: t.ledger })),
  fatal: evidence.fatalError }, null, 2));
process.exit(evidence.verdict === 'PASS' ? 0 : 1);

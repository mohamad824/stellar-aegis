// Multi-process child for registerReceipt races (hardening 9/10).
// Modes (argv: tag variant mode [barrierFile]):
//   payment      different receipts, SAME paymentId (default; the
//                original critical race — exactly one may succeed)
//   same         the IDENTICAL receipt in every process (replay
//                storm: one ok, the rest replay-rejected)
//   operation    different payments, SAME ledger operation
//   idempotency  different payments, SAME sender+idempotency key
//   barrier      like payment, but waits for barrierFile to appear
//                before registering (32-process synchronized start)
//   crash-mid    opens a transaction, claims one receipt identity,
//                writes barrierFile as the ready signal, then sleeps
//                until killed — the parent SIGKILLs it mid-transaction
//                and asserts rollback left no partial rows.
// Timestamps are fixed so `same` receipts are byte-identical across
// processes (identical integrityDigest).
import pg from 'pg';
import { existsSync, writeFileSync } from 'node:fs';
import { PostgresSecurityRegistries }
  from '../src/stores/postgres-registries.mjs';
import { sealReceipt } from '../src/evidence-receipt.mjs';

const [tag, variant, mode = 'payment', barrierFile = null]
  = process.argv.slice(2);
const SRC = 'G' + 'A'.repeat(55), DST = 'G' + 'B'.repeat(55);
const hashOf = s => { let h = ''; for (let i = 0; i < 64; i++)
  h += '0123456789abcdef'[(s.charCodeAt(i % s.length) + i) % 16]; return h; };
const NOW = 1700000000000;
const fields = {
  payment: { paymentId: `${tag}-race-pay`, memo: `race-${variant}`,
    idempotencyKey: `${tag}-race-idem-${variant}`,
    transactionHash: hashOf(`${tag}-race-tx-${variant}`) },
  same: { paymentId: `${tag}-same-pay`, memo: 'same',
    idempotencyKey: `${tag}-same-idem`,
    transactionHash: hashOf(`${tag}-same-tx`) },
  operation: { paymentId: `${tag}-op-pay-${variant}`, memo: `op-${variant}`,
    idempotencyKey: `${tag}-op-idem-${variant}`,
    transactionHash: hashOf(`${tag}-op-tx`) },
  idempotency: { paymentId: `${tag}-idem-pay-${variant}`,
    memo: `idem-${variant}`, idempotencyKey: `${tag}-idem-shared`,
    transactionHash: hashOf(`${tag}-idem-tx-${variant}`) },
  'payment-e': { paymentId: `${tag}-race-e-pay`, memo: `race-e-${variant}`,
    idempotencyKey: `${tag}-race-e-idem-${variant}`,
    transactionHash: hashOf(`${tag}-race-e-tx-${variant}`) },
  barrier: { paymentId: `${tag}-barrier-pay`, memo: `barrier-${variant}`,
    idempotencyKey: `${tag}-barrier-idem-${variant}`,
    transactionHash: hashOf(`${tag}-barrier-tx-${variant}`) },
  'crash-mid': { paymentId: `${tag}-crash-pay`, memo: 'crash',
    idempotencyKey: `${tag}-crash-idem`,
    transactionHash: hashOf(`${tag}-crash-tx`) },
}[mode];
if (!fields) { console.error(`unknown mode ${mode}`); process.exit(2); }
const receipt = sealReceipt({ sender: SRC, destination: DST,
  asset: 'XLM', amount: '1.0000000',
  preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
  status: 'VERIFIED', operationIndex: 0, ledger: 424244,
  ledgerVerificationResult: 'proven', recoveryActions: [],
  reconciliationResult: 'SETTLED', issuedAtMs: NOW,
  evidenceFetchedAtMs: NOW, evidenceFreshnessMs: 60000, ...fields });

const pool = new pg.Pool({ connectionString: process.env.AEGIS_PG_URL, max: 1 });
if (mode === 'crash-mid') {
  const client = await pool.connect();
  await client.query('BEGIN');
  await client.query(
    `INSERT INTO praesidium_security_registry
       (namespace, registry_key, record, created_at_ms)
     VALUES ('receipt-digest', $1, $2, $3)`,
    [receipt.integrityDigest,
     JSON.stringify({ owner: receipt.paymentId }), NOW]);
  if (barrierFile) writeFileSync(barrierFile, 'ready');
  await new Promise(r => setTimeout(r, 60000));
  process.exit(0);
}
const reg = await new PostgresSecurityRegistries(pool).init();
if (mode === 'barrier' && barrierFile) {
  const deadline = Date.now() + 30000;
  while (!existsSync(barrierFile)) {
    if (Date.now() > deadline) { console.error('barrier timeout'); process.exit(3); }
    await new Promise(r => setTimeout(r, 5));
  }
}
const out = await reg.registerReceipt(receipt);
console.log(JSON.stringify({ ok: out.ok, detail: out.detail ?? null,
  digest: receipt.integrityDigest, paymentId: receipt.paymentId,
  idempotencyKey: receipt.idempotencyKey,
  transactionHash: receipt.transactionHash }));
await pool.end();

// Multi-process child for the registerReceipt race (critical finding
// 26 Dec 2026): every child registers a DIFFERENT receipt (different
// integrityDigest, transaction hash and idempotency key) for the SAME
// paymentId. Exactly one child may succeed; every other must be
// rejected — never two ok:true for one payment.
import pg from 'pg';
import { PostgresSecurityRegistries }
  from '../src/stores/postgres-registries.mjs';
import { sealReceipt } from '../src/evidence-receipt.mjs';

const [tag, variant] = process.argv.slice(2);
const SRC = 'G' + 'A'.repeat(55), DST = 'G' + 'B'.repeat(55);
const hashOf = s => { let h = ''; for (let i = 0; i < 64; i++)
  h += '0123456789abcdef'[(s.charCodeAt(i % s.length) + i) % 16]; return h; };
const now = Date.now();
const receipt = sealReceipt({ paymentId: `${tag}-race-pay`, sender: SRC,
  destination: DST, asset: 'XLM', amount: '1.0000000',
  memo: `race-${variant}`, idempotencyKey: `${tag}-race-idem-${variant}`,
  preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
  status: 'VERIFIED', transactionHash: hashOf(`${tag}-race-tx-${variant}`),
  operationIndex: 0, ledger: 424244,
  ledgerVerificationResult: 'proven', recoveryActions: [],
  reconciliationResult: 'SETTLED', issuedAtMs: now,
  evidenceFetchedAtMs: now, evidenceFreshnessMs: 60000 });
const pool = new pg.Pool({ connectionString: process.env.AEGIS_PG_URL, max: 2 });
const reg = await new PostgresSecurityRegistries(pool).init();
const out = await reg.registerReceipt(receipt);
console.log(JSON.stringify({ ok: out.ok, detail: out.detail ?? null,
  digest: receipt.integrityDigest }));
await pool.end();

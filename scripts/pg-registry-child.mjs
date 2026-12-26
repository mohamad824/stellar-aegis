// Multi-process child for the PostgreSQL security-registries race:
// every child claims the same approval nonce, burn key, intent id and
// signing-authorization consumption; exactly one child may win each.
import pg from 'pg';
import { PostgresSecurityRegistries }
  from '../src/stores/postgres-registries.mjs';

const [tag, nonce, fingerprint] = process.argv.slice(2);
const pool = new pg.Pool({ connectionString: process.env.AEGIS_PG_URL, max: 2 });
const reg = await new PostgresSecurityRegistries(pool).init();
const approval = { approverId: 'alice', nonce: `${tag}-approval` };
const out = {
  approval: await reg.approvalReplay.record(approval),
  burn: await reg.signingBurn.burn(`${tag}-burn`),
  intent: (await reg.intentReplay.consume(`${tag}-intent`)).ok,
  authorization: (await reg.signingAuthorizations.consume(
    { nonce, txFingerprint: fingerprint })).ok,
};
console.log(JSON.stringify(out));
await pool.end();

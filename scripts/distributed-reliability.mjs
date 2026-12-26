// Distributed reliability — machine-readable summary of what is and
// is not proven, aggregated from committed evidence only.
//
//   npm run reliability:distributed            print JSON
//   npm run reliability:distributed -- --write regenerate
//     docs/DISTRIBUTED-RELIABILITY.json + docs/DISTRIBUTED-RELIABILITY.md
//
// This script runs no chaos itself and invents no numbers: every
// figure is copied from docs/INDEPENDENT-VALIDATION.json (the sync
// companion) or named as a pointer to the report that recorded it.
// If the companion stops stating a figure, this aggregator fails
// closed instead of carrying a stale copy forward.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const readJson = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));

export function buildDistributedReliability({ companion } = {}) {
  const doc = companion ?? readJson('docs/INDEPENDENT-VALIDATION.json');
  const pg = doc.honestStatus?.postgresEvidence ?? '';
  const need = (re, label) => {
    const m = pg.match(re);
    if (!m) throw new Error(
      `INDEPENDENT-VALIDATION.json postgresEvidence no longer states `
      + `${label}; refusing to carry a stale distributed claim`);
    return m[1];
  };
  const runId = need(/run (\d+)/, 'two-VM run id');
  const verdict = need(/verdict (\d+\/\d+)/, 'two-VM verdict');
  const duplicate = need(/duplicate=(\d+)/, 'duplicate count');
  const lostAcked = need(/lostAcked=(\d+\/\d+)/, 'lostAcked');
  const lostSyncAcked = need(/lostSyncAcked=(\d+\/\d+)/, 'lostSyncAcked');
  const reports = [
    'docs/PHYSICAL-MULTIHOST-CHAOS-20261225.md',
    'docs/MULTIHOST-CHAOS-20261225.md',
    'docs/TWO-RUNNER-CHAOS-20261225.md',
    'docs/POSTGRESQL-CHAOS-REPORT.md',
    'docs/DISTRIBUTED2-SENTINEL-OUTCOMES.md',
  ];
  for (const r of reports)
    if (!existsSync(new URL(r, root)))
      throw new Error(`distributed report missing: ${r}`);
  let commit = 'unknown';
  try { commit = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim(); }
  catch { /* recorded unknown */ }
  return {
    kind: 'stellar-praesidium/distributed-reliability',
    generatedAt: new Date().toISOString(), commit,
    source: 'docs/INDEPENDENT-VALIDATION.json honestStatus.postgresEvidence '
      + '(operator-run; aggregated, not re-run by this script)',
    proven: [
      { claim: 'physical two-VM PostgreSQL chaos (two separate GitHub '
          + 'Actions runner VMs)',
        status: 'PROVEN_OPERATOR_RUN', runId, verdict,
        duplicate: Number(duplicate), lostAcked, lostSyncAcked,
        limits: 'chassis/AZ anti-affinity NOT guaranteed by GitHub; '
          + 'not a production multi-server deployment; '
          + 'async-replication failover can lose a committed reservation' },
      { claim: 'PostgreSQL multi-client reservation races in CI '
          + '(8/32/100/200 clients, one server)',
        status: 'PROVEN_IN_CI', report: 'docs/POSTGRESQL-CHAOS-REPORT.md',
        limits: 'one PostgreSQL server; not partition/failover proof' },
      { claim: 'network-namespace isolation chaos on one VM/kernel',
        status: 'PROVEN_OPERATOR_RUN',
        report: 'docs/PHYSICAL-MULTIHOST-CHAOS-20261225.md',
        limits: 'one VM, one kernel: boundary proof, explicitly not '
          + 'physical multi-host' },
      { claim: 'duplicate-signing burn + signed authorization '
          + 'consumption shared cross-process (file form) and across '
          + 'hosts sharing one PostgreSQL database (PostgreSQL form)',
        status: 'PROVEN_OPERATOR_RUN',
        limits: 'A. In-memory unsigned authorization is single-process '
          + 'only. B. File-backed signed authorization and the file burn '
          + 'registry are cross-process on one host/shared filesystem, '
          + 'not multi-host. C. PostgreSQL-backed signed authorization '
          + 'and the PostgreSQL burn registry are shared across hosts '
          + 'using the same PostgreSQL database; not proof of '
          + 'production HA' },
    ],
    notProven: [
      'production multi-host/multi-server deployment',
      'chassis/AZ anti-affinity of the two CI runner VMs',
      'production HA / real multi-host orchestrator proof for the '
        + 'PostgreSQL-backed burn/authorization registries',
      'async-replication failover without committed-reservation loss',
      'customer pilot (0), independent reviewer (0), security audit',
    ],
    reports,
    pilot: 0, independentReviewer: 0, productionReady: false,
  };
}

export function renderDistributedMd(d, { commit } = {}) {
  const proven = d.proven.map(p =>
    `- **${p.claim}** — ${p.status}`
    + (p.runId ? ` (run ${p.runId}, verdict ${p.verdict}, `
      + `duplicate=${p.duplicate}, lostAcked=${p.lostAcked}, `
      + `lostSyncAcked=${p.lostSyncAcked})` : '')
    + (p.report ? ` (${p.report})` : '')
    + `. Limits: ${p.limits}.`).join('\n');
  const notProven = d.notProven.map(x => `- ${x}`).join('\n');
  return `# Distributed reliability — machine-readable summary

<!-- docs-consistency: v1
status: current
commit: ${commit ?? d.commit.slice(0, 7)}
timestamp: ${d.generatedAt}
reproduction: npm run reliability:distributed -- --write
result: distributed proven/not-proven aggregated from committed evidence; two-VM verdict in body; pilot 0, not production multi-host
validation: operator-run
-->

Aggregated ${d.generatedAt} from committed evidence only
(${d.source}). This page runs no chaos itself; figures are copied
from the sync companion and the aggregator fails closed if that
companion stops stating them. Machine-readable companion:
docs/DISTRIBUTED-RELIABILITY.json.

## Proven (operator-run / CI, with limits)
${proven}

## Not proven
${notProven}

Reports: ${d.reports.join(', ')}. Pilot 0, independent reviewer 0,
not production-ready.

Signing scope (A/B/C): A. In-memory unsigned authorization is
single-process only. B. File-backed signed authorization and the file
burn registry are cross-process on one host/shared filesystem, not
multi-host. C. PostgreSQL-backed signed authorization and the
PostgreSQL burn registry are shared across hosts using the same
PostgreSQL database; this is not proof of production HA.

## Technically-exceptional addendum (26 Dec 2026, operator-run)
- Concurrent consumption/reservation: exactly 1/64 winners
  (LOCAL INTEGRATION, single-process; cross-process arbiter remains
  store unique constraint/file lock — \`npm run adversarial:exceptional\`).
- Store interruption fail-closed; crash-restart with file store:
  duplicate still blocked and authorization nonce burn survives
  restart (LOCAL INTEGRATION).
- Unchanged limits: production multi-host not proven, chassis/AZ
  anti-affinity not guaranteed, async-replication failover can lose
  a committed reservation, pilot 0, reviewer 0.
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const d = buildDistributedReliability();
    if (process.argv.includes('--write')) {
      writeFileSync(new URL('../docs/DISTRIBUTED-RELIABILITY.json',
        import.meta.url), JSON.stringify(d, null, 2) + '\n');
      writeFileSync(new URL('../docs/DISTRIBUTED-RELIABILITY.md',
        import.meta.url), renderDistributedMd(d));
      console.log('wrote docs/DISTRIBUTED-RELIABILITY.json + .md');
    } else console.log(JSON.stringify(d, null, 2));
  } catch (e) { console.error(`FAIL ${e.message}`); process.exit(1); }
}

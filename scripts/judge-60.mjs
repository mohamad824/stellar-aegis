// Judge 60-second path — ONE lightweight Node-only command:
//
//   npm ci        (once, after clone; installs JS deps only)
//   npm run judge
//
// No PostgreSQL, no Rust/cargo, no keys, nothing signed/submitted.
// Runs the 9-scenario judge demo offline (8 PASS + anchor UNVERIFIED,
// honestly labelled) plus a Horizon reachability probe capped at
// 3s: a slow/unreachable Horizon degrades to the explicit
// HORIZON_UNAVAILABLE_STALE label (no substituted data, never a
// fabricated PASS) and does not fail the run. `--offline` skips the
// probe entirely (labelled not-contacted). `--live-anchor` instead
// verifies the existing testnet anchor read-only inside an 8s total
// network budget (UNVERIFIED on any network failure).
// Budget: the whole command must finish in <60s; exceeding it exits 1.
// Full validation (JS suite + Rust + PostgreSQL in CI) is separate:
// `npm run validate` / CI — not part of this path.
import { runJudgeDemo, ANCHOR_REFERENCE } from '../demo/judge-demo.mjs';
import { probeHorizon, HORIZON_UNAVAILABLE_LABEL } from '../src/horizon.mjs';

export const JUDGE_BUDGET_MS = 60000;
export const HORIZON_PROBE_TIMEOUT_MS = 3000;

// 60-second opening, in judge order: problem -> financial risk ->
// solution -> benefit. Scan numbers are operator-run daily-scan of
// public mainnet data (SettleBack daily-scan branch; trading-offer
// failures excluded) — pain evidence, not pilot/customer/traction.
export const JUDGE60_OPENING = [
  'Problem: a marketplace payout operator sends hundreds of seller '
    + 'payouts, and one response is lost — did that seller get paid, '
    + 'or not? The outcome is UNKNOWN.',
  'Financial risk: blind-retry an UNKNOWN payout that actually settled '
    + 'and the seller is paid twice; abandon one that did not settle and '
    + 'the seller is never paid. Either way: support tickets, manual '
    + 'reconciliation, and an audit trail that cannot prove what '
    + 'happened. Operator-run daily scan of public mainnet data '
    + '(5,000-transaction windows, trading failures excluded) found '
    + '154, 174 and 205 payout-relevant failures on 23, 24 and 25 Dec '
    + '2026 — operator-run pain evidence, not a pilot or customer claim.',
  'Solution: VALIDATE before signing -> PROTECT against duplicate '
    + 'execution -> RECOVER UNKNOWN outcomes by ledger evidence, never '
    + 'blind retry -> VERIFY settlement with evidence anyone can check. '
    + 'Praesidium complements SDP/SDK/Horizon/wallets; it holds no keys '
    + 'and never signs or submits.',
  'Benefit: every payout ends with a defensible status — paid exactly '
    + 'once, failed with a diagnosis, or held UNKNOWN with evidence — '
    + 'instead of a spreadsheet guess. Pilot 0, independent reviewer 0: '
    + 'the demo below is how you check that claim yourself.',
];

export async function runJudge60({
  log = () => {}, offline = false, liveAnchor = false,
  fetchFn = fetch, horizonUrl = ANCHOR_REFERENCE.horizonUrl,
  probeTimeoutMs = HORIZON_PROBE_TIMEOUT_MS, budgetMs = JUDGE_BUDGET_MS,
} = {}) {
  const started = performance.now();
  log('Stellar Praesidium — judge 60-second path (Node only; '
    + 'no PostgreSQL, no Rust, nothing signed/submitted).');
  for (const line of JUDGE60_OPENING) log(line);
  const demo = await runJudgeDemo({
    log, checkAnchor: liveAnchor, horizonUrl, timeoutMs: 8000,
  });
  let horizon;
  if (liveAnchor) {
    const anchor = demo.scenarios[8];
    horizon = { status: anchor.status === 'PASS' ? 'fresh' : 'unavailable',
      label: anchor.status === 'PASS' ? 'HORIZON_FRESH' : HORIZON_UNAVAILABLE_LABEL,
      detail: `live-anchor scenario: ${anchor.status} — ${anchor.detail}` };
  } else if (offline) {
    horizon = { status: 'not_contacted', label: 'HORIZON_NOT_CONTACTED_OFFLINE',
      fresh: false, stale: true, latencyMs: 0,
      detail: '--offline: Horizon not contacted; anchor UNVERIFIED, '
        + 'no data substituted.' };
  } else {
    horizon = await probeHorizon({ fetchFn, url: horizonUrl,
      timeoutMs: probeTimeoutMs });
  }
  log(`Horizon: ${horizon.label} (${horizon.status}`
    + `${horizon.latencyMs != null ? `, ${horizon.latencyMs}ms` : ''}) — ${horizon.detail}`);
  const totalMs = Math.round((performance.now() - started) * 10) / 10;
  const withinBudget = totalMs < budgetMs;
  const ok = demo.ok && withinBudget;
  log(`Judge path: ${ok ? 'OK' : 'FAIL'} in ${(totalMs / 1000).toFixed(2)}s `
    + `(budget ${(budgetMs / 1000).toFixed(0)}s) — demo ${demo.counts.PASS} PASS / `
    + `${demo.counts.UNVERIFIED} UNVERIFIED / ${demo.counts.FAIL} FAIL; `
    + 'UNVERIFIED is not a pass. Pilot 0, no independent reviewer, '
    + 'not production-ready.');
  return { ok, totalMs, budgetMs, withinBudget, demo, horizon,
    signed: false, submitted: false, settled: false,
    requiresPostgres: false, requiresRust: false };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const json = process.argv.includes('--json');
  runJudge60({ log: json ? () => {} : console.log,
    offline: process.argv.includes('--offline'),
    liveAnchor: process.argv.includes('--live-anchor') })
    .then(r => {
      if (json) console.log(JSON.stringify(r, null, 2));
      process.exit(r.ok ? 0 : 1);
    })
    .catch(e => { console.error(e.message); process.exit(1); });
}

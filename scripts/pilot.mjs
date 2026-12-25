#!/usr/bin/env node
// Self-serve pilot kit: one command, real Praesidium engine, no network,
// no keys, nothing signed or submitted. Customer pilot count is still 0
// (25 Dec 2026) — this kit exists so the first operator can onboard,
// measure their own integration time, and return structured feedback
// without the author. A dry run and a feedback form are NOT a pilot:
// a pilot is a real payout gated by Praesidium before the operator's
// own signer signs, with the ledger tx hash recorded by that operator.
//
// Usage:
//   npm run pilot -- --operator "Acme Payouts" --network testnet \
//     --destination G... --amount 25 --asset XLM --memo pay-1 \
//     --key <stable-idempotency-key> [--sender G...] [--issuer G...] \
//     [--started-at 2026-12-25T09:00:00+07:00] \
//     [--minutes-install 4 --minutes-dry-run 2 --minutes-wiring 35 \
//      --minutes-first-payout 10] [--out pilot-result.md] [--force]
//
// Writes <out> (Markdown, fill-and-publish) plus a JSON sidecar with the
// same basename. Refuses to overwrite either without --force. Exit 0 =
// dry-run controls PASS, 1 = controls FAIL, 2 = invalid input/refusal.
import { writeFileSync, existsSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { DuplicateGuard, MemoryGuardStore, reservePlan, runSimulator,
  validateDestination, validateIssuer } from '../src/index.mjs';

const t0 = performance.now();
const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log('Usage: npm run pilot -- --operator <name> --network testnet|public ' +
    '--destination G... --amount 25 --asset XLM --memo pay-1 --key <stable-key>\n' +
    'Optional: --sender G... --issuer G... (non-XLM) --started-at <ISO> ' +
    '--minutes-install N --minutes-dry-run N --minutes-wiring N ' +
    '--minutes-first-payout N --out pilot-result.md --force\n' +
    'Dry run only: no network, no keys, nothing signed or submitted. Pilot count: 0.');
  process.exit(0);
}
const arg = (k, d = null) => {
  const i = argv.indexOf('--' + k);
  return i > -1 ? (argv[i + 1] ?? null) : d;
};
const has = k => argv.includes('--' + k);

// Placeholder defaults are checksum-valid so the bare command runs, but
// they are EXAMPLES, not the operator's accounts — flagged in the output
// so a default run can never be mistaken for an operator dry run.
const EXAMPLE_SENDER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const EXAMPLE_DESTINATION = 'GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI';
const usedDefaults = [];
const pick = (k, d) => { const v = arg(k); if (v == null) { usedDefaults.push(k); return d; } return v; };

const operator = arg('operator');
const network = pick('network', 'testnet');
const sender = pick('sender', EXAMPLE_SENDER);
const destination = pick('destination', EXAMPLE_DESTINATION);
const assetCode = pick('asset', 'XLM');
const issuer = arg('issuer');
const amount = pick('amount', '25');
const memo = pick('memo', 'pilot-1');
const idempotencyKey = pick('key', 'pilot-1');
const startedAtRaw = arg('started-at');
const outPath = arg('out', 'pilot-result.md');
const jsonPath = outPath.replace(/\.(md|markdown)$/i, '') + '.json';

// Integration-time measurement: stage minutes are OPERATOR-REPORTED
// (self-timed wall clock per stage, see docs/PILOT-KIT.md for the stage
// definitions). The script never invents them: unreported stages stay
// null and the total sums only reported stages, labelled as such.
const STAGES = ['install', 'dry-run', 'wiring', 'first-payout'];
const stageMinutes = {};
const errors = [];
for (const s of STAGES) {
  const raw = arg('minutes-' + s);
  if (raw == null) { stageMinutes[s] = null; continue; }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 60 * 24 * 30)
    errors.push(`--minutes-${s} must be a number of minutes between 0 and ${60 * 24 * 30}`);
  else stageMinutes[s] = n;
}
const reportedStages = STAGES.filter(s => stageMinutes[s] != null);
const reportedTotalMinutes = reportedStages.length
  ? Math.round(reportedStages.reduce((a, s) => a + stageMinutes[s], 0) * 100) / 100
  : null;
let startedAt = null;
if (startedAtRaw != null) {
  const t = Date.parse(startedAtRaw);
  if (!Number.isFinite(t)) errors.push('--started-at must be an ISO 8601 timestamp');
  else if (t > Date.now()) errors.push('--started-at is in the future');
  else startedAt = new Date(t).toISOString();
}

if (!['testnet', 'public'].includes(network))
  errors.push('--network must be testnet or public (label only; this script touches no network)');
if (!validateDestination(sender).ok) errors.push('sender is not a valid Stellar account id');
if (!validateDestination(destination).ok) errors.push('destination is not a valid Stellar account id');
if (!/^\d+(\.\d{1,7})?$/.test(amount) || Number(amount) <= 0)
  errors.push('amount must be a positive <=7dp decimal');
if (!/^[A-Za-z0-9]{1,12}$/.test(assetCode)) errors.push('asset must be a 1-12 character alphanumeric code');
if (assetCode === 'XLM' && issuer) errors.push('XLM is native and must not carry --issuer');
if (assetCode !== 'XLM') {
  if (!issuer) errors.push('non-native asset requires --issuer');
  else if (!validateIssuer(issuer).ok) errors.push('issuer is not a valid Stellar account id');
}
if (Buffer.byteLength(memo, 'utf8') > 28) errors.push('memo exceeds 28 bytes');
if (!idempotencyKey || idempotencyKey.length > 256)
  errors.push('idempotency key (--key) must be 1-256 characters and stable per payout');
if (errors.length) {
  console.error('Pilot input invalid:\n- ' + errors.join('\n- '));
  process.exit(2);
}
if (!has('force') && (existsSync(outPath) || existsSync(jsonPath))) {
  console.error(`${outPath}/${jsonPath} exists; refusing to overwrite (pass --force).`);
  process.exit(2);
}

const warnings = [];
if (usedDefaults.length)
  warnings.push(`EXAMPLE defaults used for: ${usedDefaults.join(', ')} — re-run with your own values before publishing`);
if (!operator) warnings.push('no --operator given; an anonymous result cannot be attributed to an operator');
if (sender === destination) warnings.push('sender equals destination (self-payment shape)');
warnings.push('duplicate guard here is in-memory (MemoryGuardStore): it proves the control in this process only; ' +
  'a real pilot must reserve through a persistent store (FileGuardStore/Postgres) or duplicates survive restarts');

const asset = assetCode === 'XLM' ? 'XLM' : `${assetCode}:${issuer}`;
const payout = { sender, destination, asset, amount, memo, idempotencyKey };
const guard = new DuplicateGuard(new MemoryGuardStore());
const plan = { sender, steps: [{ step: 1, signer: sender, payments: [payout] }] };
const first = reservePlan(plan, guard, operator || 'pilot-operator');
const second = reservePlan(plan, guard, operator || 'pilot-operator');
const sim = runSimulator();
const simCount = Array.isArray(sim) ? sim.length : Object.keys(sim || {}).length;
const verdict = first.reserved && !second.reserved ? 'PASS' : 'FAIL';
const scriptMs = Math.round((performance.now() - t0) * 10) / 10;
const finishedAt = new Date().toISOString();
const wallClockMinutes = startedAt
  ? Math.round(((Date.parse(finishedAt) - Date.parse(startedAt)) / 60000) * 100) / 100
  : null;

const result = {
  format: 'stellar-praesidium/pilot-result/v1',
  kind: 'dry-run',
  customerPilotCountBeforeRun: 0,
  verdict,
  operator: operator || null,
  network,
  finishedAt,
  startedAt,
  wallClockMinutes,
  scriptDurationMs: scriptMs,
  integrationMinutes: { ...stageMinutes, reportedTotal: reportedTotalMinutes,
    reportedStages, source: 'operator-reported; null = not measured' },
  environment: { node: process.version, platform: process.platform },
  payout,
  controls: {
    firstReservation: first.reserved ? 'accepted' : 'refused',
    duplicateReservation: second.reserved ? 'accepted' : 'refused',
    simulatorScenarios: simCount,
    guardStore: 'memory (dry-run only; persistent store required for a real pilot)',
  },
  defaultsUsed: usedDefaults,
  warnings,
  signedOrSubmittedByScript: false,
};

const fmtMin = v => v == null ? '<not measured — fill in minutes>' : `${v}`;
const lines = [
  '# Pilot run result (template — fill and publish)',
  '',
  `- Verdict (dry-run controls): **${verdict}** — first reservation ${first.reserved ? 'accepted' : 'REFUSED'}, duplicate ${second.reserved ? 'ACCEPTED (bad)' : 'refused'}`,
  `- Date: ${finishedAt}`,
  `- Operator: ${operator || '<your name/org>'}`,
  `- Network (label): ${network} — this script touched no network`,
  '- Pilot count before this run: 0 (stated by project, 25 Dec 2026)',
  `- Payout: ${amount} ${asset} -> ${destination} memo=${memo} key=${idempotencyKey}`,
  `- Failure simulator scenarios: ${simCount}`,
  `- Environment: node ${process.version} / ${process.platform}; script duration ${scriptMs} ms`,
  ...(warnings.length ? ['', '## Warnings', ...warnings.map(w => `- ${w}`)] : []),
  '',
  '## Onboarding checklist',
  '- [ ] Installed from a clean checkout (`npm ci`) and noted the minutes below',
  '- [ ] Ran this dry run with MY sender/destination/key (no EXAMPLE defaults)',
  '- [ ] Wired Praesidium validation/reservation before MY signer (unsigned handoff; Praesidium holds no keys)',
  '- [ ] Chose a persistent duplicate-guard store (file/Postgres), not the in-memory dry-run store',
  '- [ ] Decided the stable idempotency-key source in my system (one key per payout, reused on retry)',
  '- [ ] Ran one real payout through the gate and recorded the ledger tx hash below',
  '',
  '## Integration time (operator-reported, self-timed)',
  `- install (clone + npm ci): ${fmtMin(stageMinutes.install)} min`,
  `- first dry run (this script, own values): ${fmtMin(stageMinutes['dry-run'])} min`,
  `- wiring (gate before my signer + persistent store): ${fmtMin(stageMinutes.wiring)} min`,
  `- first real payout (gate -> sign -> ledger): ${fmtMin(stageMinutes['first-payout'])} min`,
  `- reported total (sum of reported stages only): ${reportedTotalMinutes == null ? '<none reported>' : reportedTotalMinutes + ' min'}`,
  `- started-at: ${startedAt || '<ISO timestamp when you started>'}; wall clock to this run: ${wallClockMinutes == null ? '<not measured>' : wallClockMinutes + ' min'}`,
  '',
  '## Feedback',
  '- Stage reached: <install | dry-run | wiring | real-payout>',
  '- Where I got stuck (exact step + error text): <...>',
  '- Severity: <blocker | major | minor | none>',
  '- Documentation gap (what was missing/wrong): <...>',
  '- Signer / wallet / PSP used: <...>',
  '- Duplicate-guard store I will use in production: <file | postgres | undecided>',
  '- Would I run a real payout through this? <yes/no + why>',
  '- Consent to publish this result under my operator name: <yes/no>',
  '',
  '## Pilot claim (only a real payout counts)',
  '- Real payout executed through Praesidium? <yes/no — if no, this is a dry run, not a pilot>',
  '- Ledger tx hash (if real): <hash + explorer link>',
  '- Problems found: <list, or none>',
  '',
  'Nothing was signed or submitted by this script. Praesidium is non-custodial.',
];
writeFileSync(outPath, lines.join('\n') + '\n');
writeFileSync(jsonPath, JSON.stringify(result, null, 2) + '\n');
console.log(lines.join('\n'));
console.log(`\nWrote ${outPath} and ${jsonPath}`);
process.exit(verdict === 'PASS' ? 0 : 1);

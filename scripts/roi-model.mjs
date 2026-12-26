// ROI model for marketplace payout operators — ILLUSTRATIVE, assumption-labelled.
// Every input is an explicit assumption supplied by the operator; Praesidium
// has measured NO customer savings (pilot 0, WTP not measured). This model
// exists so an operator can plug in their own numbers, not as evidence.

export function roiModel({
  payoutsPerMonth,
  avgPayoutUsd,
  unknownRate, // fraction of payouts whose outcome is initially uncertain
  blindRetryDuplicateRate, // of uncertain payouts, fraction a blind retry would double-pay
  manualMinutesPerIncident,
  opsCostPerHourUsd,
  praesidiumRecoveryRate, // fraction of uncertain payouts resolved by reconciliation
}) {
  const inputs = { payoutsPerMonth, avgPayoutUsd, unknownRate, blindRetryDuplicateRate, manualMinutesPerIncident, opsCostPerHourUsd, praesidiumRecoveryRate };
  for (const [k, v] of Object.entries(inputs)) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new TypeError(`roiModel: ${k} must be a finite non-negative number`);
  }
  for (const k of ['unknownRate', 'blindRetryDuplicateRate', 'praesidiumRecoveryRate']) {
    if (inputs[k] > 1) throw new RangeError(`roiModel: ${k} must be a fraction <= 1`);
  }
  const uncertainPerMonth = payoutsPerMonth * unknownRate;
  const duplicatesAvoidedPerMonth = uncertainPerMonth * blindRetryDuplicateRate * praesidiumRecoveryRate;
  const duplicateLossAvoidedUsd = duplicatesAvoidedPerMonth * avgPayoutUsd;
  const manualHoursAvoided = (uncertainPerMonth * praesidiumRecoveryRate * manualMinutesPerIncident) / 60;
  const opsCostAvoidedUsd = manualHoursAvoided * opsCostPerHourUsd;
  return {
    assumptions: inputs,
    uncertainPerMonth,
    duplicatesAvoidedPerMonth,
    duplicateLossAvoidedUsd,
    manualHoursAvoided,
    opsCostAvoidedUsd,
    totalAvoidedUsdPerMonth: duplicateLossAvoidedUsd + opsCostAvoidedUsd,
    label: 'ILLUSTRATIVE MODEL — operator-supplied assumptions, no measured customer savings',
  };
}

export const SCENARIOS = {
  zero: { payoutsPerMonth: 20000, avgPayoutUsd: 75, unknownRate: 0, blindRetryDuplicateRate: 0.2, manualMinutesPerIncident: 30, opsCostPerHourUsd: 35, praesidiumRecoveryRate: 0.9 },
  low: { payoutsPerMonth: 5000, avgPayoutUsd: 40, unknownRate: 0.002, blindRetryDuplicateRate: 0.1, manualMinutesPerIncident: 20, opsCostPerHourUsd: 25, praesidiumRecoveryRate: 0.8 },
  base: { payoutsPerMonth: 20000, avgPayoutUsd: 75, unknownRate: 0.005, blindRetryDuplicateRate: 0.2, manualMinutesPerIncident: 30, opsCostPerHourUsd: 35, praesidiumRecoveryRate: 0.9 },
  high: { payoutsPerMonth: 100000, avgPayoutUsd: 120, unknownRate: 0.01, blindRetryDuplicateRate: 0.3, manualMinutesPerIncident: 45, opsCostPerHourUsd: 50, praesidiumRecoveryRate: 0.95 },
};

// Every assumption is editable from the CLI, e.g.:
//   node scripts/roi-model.mjs --payouts 500 --avg-usd 60 --unknown-rate 0.01
// Unknown flags and non-numeric values are rejected, never ignored.
const FLAGS = {
  '--payouts': 'payoutsPerMonth', '--avg-usd': 'avgPayoutUsd',
  '--unknown-rate': 'unknownRate', '--duplicate-rate': 'blindRetryDuplicateRate',
  '--manual-minutes': 'manualMinutesPerIncident', '--ops-usd-hour': 'opsCostPerHourUsd',
  '--recovery-rate': 'praesidiumRecoveryRate',
};
export function parseRoiArgs(argv, base = SCENARIOS.base) {
  const out = { ...base };
  for (let i = 0; i < argv.length; i += 2) {
    const key = FLAGS[argv[i]];
    if (!key) throw new TypeError(`roi-model: unknown flag ${argv[i]} (allowed: ${Object.keys(FLAGS).join(' ')})`);
    const value = Number(argv[i + 1]);
    if (argv[i + 1] === undefined || !Number.isFinite(value)) throw new TypeError(`roi-model: ${argv[i]} needs a numeric value`);
    out[key] = value;
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = process.argv.length > 2
    ? [['custom (your assumptions)', parseRoiArgs(process.argv.slice(2))]]
    : Object.entries(SCENARIOS);
  for (const [name, s] of rows) {
    const r = roiModel(s);
    console.log(`${name}: uncertain/mo=${r.uncertainPerMonth.toFixed(1)} duplicates avoided/mo=${r.duplicatesAvoidedPerMonth.toFixed(2)} loss avoided=$${r.duplicateLossAvoidedUsd.toFixed(2)} ops saved=${r.manualHoursAvoided.toFixed(1)}h ($${r.opsCostAvoidedUsd.toFixed(2)}) total=$${r.totalAvoidedUsdPerMonth.toFixed(2)}/mo`);
  }
  console.log(roiModel(SCENARIOS.base).label);
}

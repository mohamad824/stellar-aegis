// Payment Failure Simulator — 12 deterministic scenarios.
// Each: Input -> Detection -> Decision -> Remediation -> Evidence.
// SIMULATION with fixed fixtures; never presented as live/testnet proof.
import { validateAssurance, Lifecycle } from './assurance.mjs';
import { appendEntry, verifyChain } from './chain.mjs';
import { RecoveryMachine } from './recovery-machine.mjs';

const S = 'G' + 'A'.repeat(55), D = 'G' + 'B'.repeat(55), ISS = 'G' + 'C'.repeat(55);
// Use real valid StrKeys generated deterministically in tests/demo via SDK;
// fixtures here accept injected addresses.
export function runSimulator({ sender, destination, issuer, nowMs = 1766534400000 } = {}) {
  const snd = sender, dst = destination, iss = issuer;
  const base = { sender: snd, destination: dst, asset: 'XLM', amount: '10', memo: 'pay-1',
    networkPassphrase: 'Test SDF Network ; September 2015', expectedNetwork: 'testnet',
    feeStroops: 100, timebounds: { minTime: 0, maxTime: nowMs / 1000 + 300 },
    sequence: '101', idempotencyKey: 'sim-1' };
  const acct = (over = {}) => ({ exists: true, sequence: '100', balanceXlm: '1000', subentryCount: 1, balances: {}, ...over });
  const ev = (over = {}) => ({ fetchedAtMs: nowMs, senderAccount: acct(), destAccount: acct(), ...over });
  const issued = `USDC:${iss}`;
  const withTrust = (authorized = true, balance = '100', limit = '1000') =>
    acct({ balances: { [issued]: { balance, limit, authorized } } });
  const cases = [
    ['happy-path', base, ev()],
    ['missing-trustline', { ...base, asset: issued }, ev({ senderAccount: withTrust(), destAccount: acct() })],
    ['unauthorized-trustline', { ...base, asset: issued }, ev({ senderAccount: withTrust(), destAccount: withTrust(false) })],
    ['insufficient-balance', { ...base, amount: '99999' }, ev()],
    ['look-alike-asset', { ...base, asset: issued }, ev({ senderAccount: withTrust(), destAccount: withTrust(),
      knownIssuers: { USDC: snd } })],
    ['stale-sequence', { ...base, sequence: '99' }, ev()],
    ['duplicate-idempotency', base, ev({ duplicate: { seen: true } })],
    ['expired-timebounds', { ...base, timebounds: { minTime: 0, maxTime: nowMs / 1000 - 10 } }, ev()],
    ['xdr-tamper', { ...base, xdrHash: 'aa', expectedXdrHash: 'bb' }, ev()],
    ['stale-evidence', base, { fetchedAtMs: nowMs - 3600000, senderAccount: acct(), destAccount: acct() }],
    ['unfunded-destination-issued', { ...base, asset: issued },
      ev({ senderAccount: withTrust(), destAccount: { exists: false } })],
    ['uncertain-outcome-unknown', base, ev(), 'unknown'],
  ];
  let chain = [];
  const results = cases.map(([name, input, evidence, special]) => {
    const v = validateAssurance(input, evidence, { nowMs });
    let decision, remediation;
    if (special === 'unknown') {
      const m = new RecoveryMachine({ id: `sim-${name}`, payout: input, nowMs });
      m.transition('SUBMITTED', {}, nowMs); m.transition('UNKNOWN', {}, nowMs);
      const reissue = m.transition('REISSUE_PROPOSED', {}, nowMs);
      decision = `UNKNOWN fail-closed; reissue refused (${reissue.ok === false})`;
      remediation = m.nextAction();
    } else {
      decision = v.verdict === 'GO' ? 'READY FOR HUMAN SIGNING (unsigned handoff)'
        : v.verdict === 'RISKY' ? 'manual review before signing' : 'DRAFT — DO NOT SIGN';
      remediation = v.remediation.map(r => r.action).join('; ') || 'none';
    }
    chain = appendEntry(chain, { type: 'simulation', atMs: nowMs,
      payload: { name, verdict: v.verdict, codes: v.reasonCodes, simulation: true } });
    return { name, simulation: true, input: { asset: input.asset, amount: input.amount },
      detection: v.reasonCodes, verdict: v.verdict, decision, remediation,
      evidenceHash: chain[chain.length - 1].hash };
  });
  return { simulation: true, label: 'SIMULATION — deterministic fixtures, not live funds or testnet proof',
    scenarios: results, chain, chainVerification: verifyChain(chain, { nowMs }) };
}
export { Lifecycle };

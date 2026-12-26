// Payment assurance engine — deterministic Validate verdict + lifecycle
// state machine + Monitor. Pure functions over explicit evidence: missing
// or stale evidence is UNVERIFIED, never GO. GO is not a guarantee.
import { sha256Hex } from './sha256.mjs';
import { validateDestination, validateIssuer, validateAssetLabel, validateNetworkPassphrase } from './validate.mjs';

export const RISK_VERDICTS = ['GO', 'RISKY', 'WILL_FAIL', 'UNVERIFIED'];
// Verdict precedence, identical to Rust aggregate_risk:
// fail > unverified > risky > GO. Only GO may proceed to signing.
export function aggregateRisk(severities) {
  if (severities.includes('fail')) return 'WILL_FAIL';
  if (severities.includes('unverified')) return 'UNVERIFIED';
  if (severities.includes('risky')) return 'RISKY';
  return 'GO';
}
const stroops = v => { const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(v ?? ''));
  return m ? BigInt(m[1]) * 10000000n + BigInt((m[2] || '').padEnd(7, '0') || '0') : null; };

// Known-issuer registry is caller-supplied facts; heuristics are labelled.
export function assetIntelligence(assetLabel, { knownIssuers = {}, issuerAccount = null } = {}) {
  const v = validateAssetLabel(assetLabel || '');
  if (!v.ok) return { ok: false, facts: [], heuristics: [], errors: v.errors };
  if (v.native) return { ok: true, native: true, code: 'XLM', issuer: null,
    facts: ['native asset, no issuer/trustline'], heuristics: [], authenticity: 'native' };
  const facts = [`code=${v.code}`, `issuer=${v.issuer}`];
  const heuristics = [];
  const known = knownIssuers[v.code];
  let authenticity = 'unknown_issuer';
  if (known && known === v.issuer) { authenticity = 'known_issuer_match'; facts.push('issuer matches caller registry'); }
  else if (known) { authenticity = 'look_alike_suspect'; heuristics.push(`code ${v.code} with issuer != registry issuer — possible look-alike asset`); }
  if (/^(USDC|USDT|EURC|XLM|BTC|ETH)$/i.test(v.code) && v.code !== v.code.toUpperCase())
    heuristics.push('case-variant of a well-known code (codes are case-sensitive)');
  if (issuerAccount) {
    facts.push(`issuer exists=${issuerAccount.exists === true}`,
      `auth_required=${issuerAccount.flags?.auth_required === true}`,
      `auth_revocable=${issuerAccount.flags?.auth_revocable === true}`,
      `auth_immutable=${issuerAccount.flags?.auth_immutable === true}`);
    if (issuerAccount.exists === false) authenticity = 'issuer_missing';
    if (!issuerAccount.home_domain) heuristics.push('issuer has no home_domain (weak identity signal, not proof of fraud)');
  }
  return { ok: true, native: false, code: v.code, issuer: v.issuer, facts, heuristics, authenticity };
}

// input: {sender,destination,asset,amount,memo,networkPassphrase,feeStroops,
//   timebounds:{minTime,maxTime},sequence,idempotencyKey,xdrHash,expectedXdrHash}
// evidence: {fetchedAtMs, senderAccount, destAccount, issuerAccount,
//   knownIssuers, duplicate:{seen:boolean}, suspiciousDestination:boolean}
// account shape: {exists,sequence,balanceXlm,subentryCount,balances:{label:{balance,limit,authorized}}}
export function validateAssurance(input = {}, evidence = {}, { nowMs = Date.now(), maxEvidenceAgeMs = 60000 } = {}) {
  // Fail closed on malformed callers: null/non-object input or
  // evidence is treated as empty, yielding UNVERIFIED/WILL_FAIL
  // findings below instead of throwing (adversarial fuzz finding,
  // 26 Dec 2026).
  if (!input || typeof input !== 'object') input = {};
  if (!evidence || typeof evidence !== 'object') evidence = {};
  const findings = [];
  const add = (code, severity, detail, remediation) => findings.push({ code, severity, detail, remediation });
  const fetchedAtMs = evidence.fetchedAtMs ?? null;
  if (!Number.isFinite(nowMs) || !Number.isFinite(maxEvidenceAgeMs)
      || maxEvidenceAgeMs < 0 || fetchedAtMs == null
      || !Number.isFinite(fetchedAtMs)
      || nowMs - fetchedAtMs > maxEvidenceAgeMs || fetchedAtMs > nowMs)
    add('EVIDENCE_STALE_OR_MISSING', 'unverified', 'account evidence missing/stale', 're-read sender/destination/issuer from Horizon, then re-validate');
  const dest = validateDestination(input.destination || '');
  if (!dest.ok) add('DESTINATION_INVALID', 'fail', dest.errors.join('; '), 'use a valid G/M address; never a secret seed');
  const senderV = validateDestination(input.sender || '', { allowMuxed: false });
  if (!senderV.ok) add('SENDER_INVALID', 'fail', senderV.errors.join('; '), 'sender must be a G account');
  const asset = assetIntelligence(input.asset || 'XLM', { knownIssuers: evidence.knownIssuers || {}, issuerAccount: evidence.issuerAccount });
  if (!asset.ok) add('ASSET_INVALID', 'fail', asset.errors.join('; '), 'use XLM or CODE:G-issuer');
  if (asset.authenticity === 'look_alike_suspect') add('ASSET_LOOKALIKE', 'risky', asset.heuristics.join('; '), 'verify issuer out-of-band before paying');
  if (asset.authenticity === 'issuer_missing') add('ISSUER_MISSING', 'fail', 'issuer account does not exist', 'do not pay; asset cannot settle as issued');
  for (const h of asset.heuristics) if (!findings.some(f => f.detail.includes(h))) add('ASSET_HEURISTIC', 'risky', h, 'verify asset identity');
  const amt = stroops(input.amount);
  if (amt === null || amt <= 0n || amt > 9223372036854775807n)
    add('AMOUNT_INVALID', 'fail', 'amount must be positive, ≤7 decimals, within Stellar int64 stroops', 'fix amount');
  if (input.networkPassphrase) {
    const n = validateNetworkPassphrase(input.networkPassphrase, { expected: input.expectedNetwork || null });
    if (!n.ok) add('NETWORK_MISMATCH', 'fail', n.errors.join('; '), 'rebuild XDR for the pinned network');
  } else add('NETWORK_UNPINNED', 'unverified', 'no network passphrase pinned', 'pin public/testnet passphrase before signing');
  // Stellar text memo limit is 28 BYTES (UTF-8), not characters:
  // 20 × 'é' is 20 chars but 40 bytes and can never land.
  if (input.memo != null && new TextEncoder().encode(String(input.memo)).length > 28)
    add('MEMO_TOO_LONG', 'fail', 'text memo >28 UTF-8 bytes', 'shorten memo or use hash/id memo');
  const fee = input.feeStroops == null ? null : Number(input.feeStroops);
  if (fee == null || !Number.isFinite(fee)) add('FEE_UNVERIFIED', 'unverified', 'fee not specified', 'set explicit fee and check against network fee stats');
  else if (!Number.isInteger(fee)) add('FEE_INVALID', 'fail', `fee ${fee} stroops is not an integer`, 'use an integer stroop fee');
  else if (fee < 100) add('FEE_BELOW_BASE', 'fail', `fee ${fee} < base 100 stroops/op`, 'raise fee');
  else if (fee > 100000) add('FEE_ABNORMALLY_HIGH', 'risky', `fee ${fee} stroops/op`, 'confirm fee intent');
  const tb = input.timebounds;
  if (!tb || !tb.maxTime) add('TIMEBOUNDS_MISSING', 'risky', 'no maxTime: envelope never expires', 'set timebounds (e.g. now+300s)');
  else if (!Number.isFinite(Number(tb.maxTime)) || (tb.minTime != null && !Number.isFinite(Number(tb.minTime))))
    add('TIMEBOUNDS_INVALID', 'fail', 'timebounds are not finite unix seconds', 'rebuild with numeric timebounds');
  else if (tb.minTime && Number(tb.minTime) > Number(tb.maxTime))
    add('TIMEBOUNDS_INVALID', 'fail', 'minTime is after maxTime: envelope can never land', 'rebuild with minTime ≤ maxTime');
  else if (tb.maxTime * 1000 <= nowMs) add('TIMEBOUNDS_EXPIRED', 'fail', 'maxTime in the past', 'rebuild with fresh timebounds');
  else if (tb.minTime && tb.minTime * 1000 > nowMs)
    add('TIMEBOUNDS_NOT_YET_VALID', 'risky', 'minTime is in the future: envelope cannot land yet', 'wait until minTime or rebuild');
  if (input.xdrHash && input.expectedXdrHash && input.xdrHash !== input.expectedXdrHash)
    add('XDR_TAMPER', 'fail', 'XDR hash != validated plan hash', 'discard envelope; rebuild from validated plan');
  if (!input.idempotencyKey) add('NO_IDEMPOTENCY_KEY', 'risky', 'no idempotency key: duplicate protection weakened', 'supply stable idempotency key');
  if (evidence.duplicate?.seen) add('DUPLICATE_SEEN', 'fail', 'sender+idempotency key already reserved/settled', 'do not reissue; reconcile original');
  if (evidence.suspiciousDestination) add('DESTINATION_SUSPICIOUS', 'risky', 'destination flagged by caller policy', 'manual review');
  if (input.destination && input.sender && input.destination === input.sender)
    add('SELF_PAYMENT', 'risky', 'sender == destination', 'confirm intent');

  const s = evidence.senderAccount, d = evidence.destAccount;
  if (fetchedAtMs != null && nowMs - fetchedAtMs <= maxEvidenceAgeMs) {
    if (!s || s.exists == null) add('SENDER_UNVERIFIED', 'unverified', 'sender account state unknown', 're-read sender');
    else if (!s.exists) add('SENDER_MISSING', 'fail', 'sender account does not exist', 'fund/create sender first');
    else {
      // Malformed sequence evidence must fail closed, never throw:
      // BigInt('abc') crashing the validator is a denial of verdict.
      const parseSeq = v => (/^\d+$/.test(String(v ?? '').trim())
        ? BigInt(String(v).trim()) : null);
      if (input.sequence != null && parseSeq(input.sequence) === null)
        add('SEQUENCE_INVALID', 'fail', `tx sequence ${input.sequence} is not a non-negative integer`, 'rebuild with the account sequence + 1');
      else if (input.sequence != null && s.sequence != null && parseSeq(s.sequence) === null)
        add('SEQUENCE_UNVERIFIED', 'unverified', 'sender account sequence is malformed', 're-read sender');
      else if (input.sequence != null && s.sequence != null
          && parseSeq(input.sequence) !== parseSeq(s.sequence) + 1n)
        add('SEQUENCE_MISMATCH', 'fail', `tx sequence ${input.sequence} != account+1`, 'rebuild with fresh sequence');
      const subentries = Number(s.subentryCount ?? 0);
      if (!Number.isInteger(subentries) || subentries < 0)
        add('SUBENTRY_UNVERIFIED', 'unverified', 'sender subentryCount is malformed; reserve cannot be computed', 're-read sender');
      const reserve = (2 + (Number.isInteger(subentries) && subentries > 0 ? subentries : 0)) * 0.5;
      const bal = Number(s.balanceXlm ?? NaN);
      if (Number.isFinite(bal)) {
        const need = (asset.native && amt ? Number(amt) / 1e7 : 0) + (fee || 100) / 1e7;
        if (bal - reserve < need) add('INSUFFICIENT_BALANCE_OR_RESERVE', 'fail',
          `available ${bal - reserve} XLM < need ${need} (reserve ${reserve})`, 'fund sender or reduce amount');
      } else add('BALANCE_UNVERIFIED', 'unverified', 'sender XLM balance unknown', 're-read sender');
      if (!asset.native && amt && input.sender !== asset.issuer) { // issuer needs no trustline/balance
        const b = s.balances?.[input.asset];
        if (!b) add('SENDER_NO_TRUSTLINE', 'fail', 'sender holds no trustline for asset', 'sender must add trustline + acquire asset');
        else if (stroops(b.balance) === null)
          add('ASSET_BALANCE_UNVERIFIED', 'unverified', 'sender asset balance is malformed', 're-read sender trustline');
        else if (stroops(b.balance) < amt)
          add('INSUFFICIENT_ASSET_BALANCE', 'fail', 'sender asset balance < amount', 'acquire asset or reduce amount');
      }
    }
    if (!d || d.exists == null) add('DESTINATION_UNVERIFIED', 'unverified', 'destination state unknown', 're-read destination');
    else if (!d.exists) {
      if (asset.native && amt && amt < 10000000n) add('DESTINATION_UNFUNDED_BELOW_MIN', 'fail', 'new account needs ≥1 XLM', 'send ≥1 XLM or use createAccount');
      else add('DESTINATION_UNFUNDED', 'risky', 'destination does not exist yet', 'confirm address; payment creates account (native only)');
      if (!asset.native) add('DESTINATION_NO_TRUSTLINE', 'fail', 'unfunded destination cannot hold issued asset', 'recipient must create account + trustline first');
    } else if (!asset.native) {
      const b = d.balances?.[input.asset];
      if (!b) add('DESTINATION_NO_TRUSTLINE', 'fail', 'destination has no trustline for asset', 'recipient adds trustline (unsigned repair), then re-validate');
      else {
        if (b.authorized === false) add('TRUSTLINE_UNAUTHORIZED', 'fail', 'trustline not authorized by issuer', 'issuer must authorize trustline');
        // Malformed balance/limit evidence: unverified, never a throw
        // (BigInt + null) and never silently treated as headroom.
        if (amt && (stroops(b.balance ?? '0') === null
            || (b.limit != null && stroops(b.limit) === null)))
          add('TRUSTLINE_UNVERIFIED', 'unverified', 'destination trustline balance/limit is malformed', 're-read destination trustline');
        else if (b.limit != null && amt && stroops(b.balance ?? '0') + amt > stroops(b.limit))
          add('TRUSTLINE_LIMIT_EXCEEDED', 'fail', 'amount exceeds trustline limit headroom', 'raise limit or reduce amount');
      }
    }
  }
  const verdict = aggregateRisk(findings.map(f => f.severity));
  const fingerprint = sha256Hex(JSON.stringify(
    [input.sender, input.destination, input.asset, String(input.amount), input.memo ?? '', input.idempotencyKey ?? '']));
  return { verdict, goIsNotGuarantee: true, findings,
    reasonCodes: findings.map(f => f.code), asset,
    evidence: { fetchedAtMs, expiresAtMs: fetchedAtMs == null ? null : fetchedAtMs + maxEvidenceAgeMs,
      network: input.expectedNetwork || null, evaluatedAtMs: nowMs },
    fingerprint,
    remediation: findings.map(f => ({ code: f.code, action: f.remediation })) };
}

// ---- Lifecycle state machine (Execute) ----
export const LIFECYCLE_STATES = ['DRAFT','VALIDATED','RESERVED','READY_TO_SIGN','SIGNED_BY_OPERATOR','SUBMITTED','PENDING','SETTLED','FAILED','UNKNOWN','RECOVERY','EXPIRED','RELEASED'];
export const LIFECYCLE_TRANSITIONS = Object.freeze({
  DRAFT: ['VALIDATED','EXPIRED'], VALIDATED: ['RESERVED','EXPIRED','DRAFT'],
  RESERVED: ['READY_TO_SIGN','RELEASED','EXPIRED'],
  READY_TO_SIGN: ['SIGNED_BY_OPERATOR','RELEASED','EXPIRED'],
  SIGNED_BY_OPERATOR: ['SUBMITTED','EXPIRED'],
  SUBMITTED: ['PENDING','SETTLED','FAILED','UNKNOWN'],
  PENDING: ['SETTLED','FAILED','UNKNOWN','EXPIRED'],
  UNKNOWN: ['SETTLED','FAILED','RECOVERY'], // never back to DRAFT/reissue directly
  FAILED: ['RECOVERY'], RECOVERY: ['VALIDATED','EXPIRED'],
  SETTLED: [], EXPIRED: ['RECOVERY'], RELEASED: [],
});
export function lifecycleTransition(from, to) {
  if (!LIFECYCLE_STATES.includes(from) || !LIFECYCLE_STATES.includes(to))
    return { ok: false, reason: `unknown state ${from}->${to}` };
  return LIFECYCLE_TRANSITIONS[from].includes(to)
    ? { ok: true, from, to } : { ok: false, reason: `illegal transition ${from} -> ${to}` };
}
export class Lifecycle {
  constructor(id, nowMs = Date.now()) { this.id = id; this.state = 'DRAFT'; this.history = [{ state: 'DRAFT', atMs: nowMs }]; }
  transition(to, nowMs = Date.now(), note = '') {
    const r = lifecycleTransition(this.state, to);
    if (!r.ok) return r;
    this.state = to; this.history.push({ state: to, atMs: nowMs, note });
    return { ok: true, state: to };
  }
}

// ---- Monitor (polling, explicitly not real-time) ----
export const MONITOR_EVENTS = ['SUBMITTED','PENDING','RESERVATION_EXPIRED','SEQUENCE_CHANGED','UNCERTAIN','RECOVERY_FAILED','EVIDENCE_EXPIRING','DUPLICATE_ATTEMPT','UNEXPECTED_OUTCOME'];
export class Monitor {
  // pollFn(item) -> {state, sequence?, outcome?}; bounded exponential backoff.
  constructor({ pollFn, baseDelayMs = 1000, maxDelayMs = 30000, maxPolls = 20, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    this.pollFn = pollFn; this.baseDelayMs = baseDelayMs; this.maxDelayMs = maxDelayMs;
    this.maxPolls = maxPolls; this.sleep = sleep;
    this.checkpoint = { pollCount: 0, lastPollAtMs: null, seen: {} };
    this.alerts = []; this.history = [];
  }
  alert(type, id, detail, atMs) {
    if (!MONITOR_EVENTS.includes(type)) throw new Error(`unknown monitor event ${type}`);
    const a = { type, id, detail, atMs, delivery: 'polling (not real-time)' };
    this.alerts.push(a); this.history.push(a); return a;
  }
  async pollOnce(items, nowMs = Date.now()) {
    const out = [];
    for (const item of items) {
      let obs; try { obs = await this.pollFn(item); }
      catch (e) { obs = { state: 'UNKNOWN', error: String(e.message || e) }; }
      const prev = this.checkpoint.seen[item.id];
      if (item.expiresAtMs && item.expiresAtMs <= nowMs && item.state === 'RESERVED')
        this.alert('RESERVATION_EXPIRED', item.id, 'reservation expired before signing', nowMs);
      if (item.evidenceExpiresAtMs && item.evidenceExpiresAtMs - nowMs < 10000 && item.evidenceExpiresAtMs > nowMs)
        this.alert('EVIDENCE_EXPIRING', item.id, 'evidence expires soon; re-validate', nowMs);
      if (prev?.sequence != null && obs.sequence != null && String(prev.sequence) !== String(obs.sequence))
        this.alert('SEQUENCE_CHANGED', item.id, `${prev.sequence} -> ${obs.sequence}`, nowMs);
      if (obs.state === 'UNKNOWN') this.alert('UNCERTAIN', item.id, obs.error || 'outcome uncertain; never reissue', nowMs);
      if (obs.state === 'SUBMITTED') this.alert('SUBMITTED', item.id, 'submitted, awaiting ledger', nowMs);
      if (obs.state === 'PENDING') this.alert('PENDING', item.id, 'pending in ledger queue', nowMs);
      if (obs.duplicateAttempt) this.alert('DUPLICATE_ATTEMPT', item.id, 'duplicate reservation attempt rejected', nowMs);
      if (obs.recoveryFailed) this.alert('RECOVERY_FAILED', item.id, obs.recoveryFailed, nowMs);
      if (prev?.state && ['SETTLED','FAILED'].includes(prev.state) && obs.state !== prev.state)
        this.alert('UNEXPECTED_OUTCOME', item.id, `${prev.state} -> ${obs.state}`, nowMs);
      this.checkpoint.seen[item.id] = { state: obs.state, sequence: obs.sequence ?? prev?.sequence ?? null };
      out.push({ id: item.id, ...obs });
    }
    this.checkpoint.pollCount++; this.checkpoint.lastPollAtMs = nowMs;
    return { observations: out, checkpoint: this.checkpoint, alerts: this.alerts, mode: 'polling (not real-time)' };
  }
  async pollUntil(items, isDone, nowFn = Date.now) {
    let delay = this.baseDelayMs;
    for (let i = 0; i < this.maxPolls; i++) {
      const r = await this.pollOnce(items, nowFn());
      if (isDone(r.observations)) return { ...r, polls: i + 1, exhausted: false };
      if (i < this.maxPolls - 1) { await this.sleep(delay); delay = Math.min(delay * 2, this.maxDelayMs); }
    }
    return { observations: [], checkpoint: this.checkpoint, alerts: this.alerts, polls: this.maxPolls, exhausted: true,
      note: 'poll budget exhausted; state remains whatever last observed — UNKNOWN stays UNKNOWN' };
  }
}

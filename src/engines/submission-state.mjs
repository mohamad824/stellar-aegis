// Submission / recovery outcome states — explicit, fail-closed.
//
// One payout submission is in exactly one of six states:
//
//   NOT_SUBMITTED  no submission attempt has been recorded. The only
//                  state from which a (gate-authorized) submission may
//                  start. Never reached again once submitted: a
//                  submission cannot be un-sent.
//   SUBMITTED      handed to the network/operator submitter; no ledger
//                  lookup result yet. Outcome unknown in substance —
//                  never reissue, never call it confirmed or failed.
//   PENDING        looked up, not in the ledger yet, timebounds still
//                  alive: it may still land. Never reissue.
//   CONFIRMED      ledger evidence: successful transaction, and — when
//                  a payout is bound — an exactly matching payment
//                  operation (sender/destination/asset/amount/memo,
//                  bound index when ambiguous). Terminal.
//   FAILED         ledger evidence: transaction included unsuccessful,
//                  OR timebounds expired with no ledger record (it can
//                  never land). Terminal. The only state from which
//                  recovery/reissue planning may start, and only
//                  through the Duplicate Guard + final gate.
//   UNKNOWN        evidence missing, stale, contradictory or
//                  ambiguous: Horizon error/timeout, not found with
//                  no timebound knowledge, hash mismatch, successful
//                  transaction whose payout operation is not proven.
//                  UNKNOWN is never CONFIRMED, never FAILED, and never
//                  safe to retry/reissue. Investigate; escalate.
//
// Uncertain outcomes are the dangerous case: reissuing an UNKNOWN or
// PENDING payout that actually settled pays twice. Every classifier
// and transition below therefore fails closed to UNKNOWN, and the
// tracker accepts CONFIRMED/FAILED only with ledger evidence.
import { verifySettlement } from './settlement.mjs';

export const SUBMISSION_STATES = Object.freeze([
  'NOT_SUBMITTED', 'SUBMITTED', 'PENDING', 'CONFIRMED', 'FAILED', 'UNKNOWN',
]);

export const TERMINAL_STATES = Object.freeze(['CONFIRMED', 'FAILED']);

const verdict = (state, reason, extra = {}) => ({
  state,
  terminal: TERMINAL_STATES.includes(state),
  // Reissue planning may start only from proven FAILED. Submission of
  // the original may start only from NOT_SUBMITTED (through the gate).
  safeToPlanRecovery: state === 'FAILED',
  safeToRetry: state === 'FAILED',
  safeToSubmit: state === 'NOT_SUBMITTED',
  reason,
  ...extra,
});

// Pure classifier. Inputs describe what is actually known:
//   submitted   true | false | undefined (unknown whether attempted)
//   lookup      'not_checked' | 'not_found' | 'error' | 'found'
//   record      Horizon transaction record when lookup found one
//   payout/operations/operationIndex  bind CONFIRMED to a payout proof
//   expectedHash  hash the operator believes was submitted
//   maxTime     envelope maxTime (unix seconds), submittedAt, now
export function classifySubmission({
  submitted = undefined, lookup = 'not_checked', record = null,
  payout = null, operations = null, operationIndex = null,
  expectedHash = null, maxTime = null, now = new Date(),
} = {}) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    return verdict('UNKNOWN', 'malformed clock; outcome unproven (fail-closed)');
  }
  if (submitted === false && !record) {
    return verdict('NOT_SUBMITTED', 'no submission attempt recorded');
  }
  if (record) {
    if (expectedHash && record.hash && record.hash !== expectedHash) {
      return verdict('UNKNOWN',
        `ledger record hash ${record.hash} does not match expected ${expectedHash}; ` +
        'evidence is for a different transaction');
    }
    if (record.successful === true) {
      if (!payout) {
        return verdict('CONFIRMED',
          `successful transaction in ledger ${record.ledger} (transaction-level; no payout bound)`,
          { hash: record.hash, ledger: record.ledger });
      }
      const proof = verifySettlement(payout, record, operations || [], operationIndex);
      if (proof.proven) {
        return verdict('CONFIRMED',
          `payout proven from ledger: successful tx + matching payment operation #${proof.operationIndex}`,
          { hash: proof.hash, ledger: proof.ledger, operationIndex: proof.operationIndex });
      }
      // A successful transaction that does not prove THIS payout is
      // not confirmation of this payout. Never upgrade it.
      return verdict('UNKNOWN',
        `transaction succeeded but payout is not proven (${proof.outcome}); ` +
        'ambiguous or unmatched operation evidence never confirms a payout',
        { hash: record.hash, ledger: record.ledger, proofOutcome: proof.outcome });
    }
    if (record.successful === false) {
      return verdict('FAILED',
        `failed on-chain in ledger ${record.ledger}; no funds moved by this transaction`,
        { hash: record.hash, ledger: record.ledger, failureKind: 'failed_on_chain' });
    }
    return verdict('UNKNOWN', 'ledger record carries no successful flag; outcome unproven');
  }
  if (submitted === undefined) {
    return verdict('UNKNOWN',
      'unknown whether submission was attempted and no ledger record; cannot prove NOT_SUBMITTED');
  }
  // submitted === true, no ledger record.
  if (lookup === 'error') {
    return verdict('UNKNOWN',
      'ledger lookup errored/timed out after submission; the transaction may have landed');
  }
  if (lookup === 'not_checked') {
    return verdict('SUBMITTED',
      'submission recorded, ledger outcome not checked yet; neither confirmed nor failed');
  }
  if (lookup === 'not_found') {
    const nowSec = Math.floor(now.getTime() / 1000);
    if (maxTime == null || !Number.isFinite(Number(maxTime))) {
      return verdict('UNKNOWN',
        'not found on ledger and envelope maxTime unknown; cannot distinguish pending from expired');
    }
    if (nowSec > Number(maxTime)) {
      return verdict('FAILED',
        'not found on ledger and timebounds expired; this envelope can never land',
        { failureKind: 'expired_never_landed' });
    }
    return verdict('PENDING',
      'not in ledger yet and timebounds alive; it may still land — do not reissue');
  }
  return verdict('UNKNOWN', `unrecognized lookup state "${lookup}"; failing closed`);
}

// Stateful tracker: legal transitions only, evidence-gated terminal
// states, duplicate submission refused, full audit trail.
export class SubmissionTracker {
  constructor({ payout = null } = {}) {
    this.payout = payout;
    this.state = 'NOT_SUBMITTED';
    this.hash = null;
    this.maxTime = null;
    this.audit = [{ from: null, to: 'NOT_SUBMITTED', accepted: true,
      reason: 'tracker created; nothing submitted' }];
  }
  #record(from, to, accepted, reason) {
    this.audit.push({ from, to, accepted, reason });
    return accepted
      ? { ok: true, state: this.state, reason }
      : { ok: false, state: this.state, reason };
  }
  #reject(reason) { return this.#record(this.state, this.state, false, reason); }
  #move(to, reason) {
    const from = this.state;
    this.state = to;
    return this.#record(from, to, true, reason);
  }
  get terminal() { return TERMINAL_STATES.includes(this.state); }
  get safeToPlanRecovery() { return this.state === 'FAILED'; }

  markSubmitted({ hash = null, maxTime = null } = {}) {
    if (this.state !== 'NOT_SUBMITTED') {
      return this.#reject(
        `duplicate submission refused: already ${this.state}; one payout, one submission`);
    }
    if (hash != null && (typeof hash !== 'string' || !hash))
      return this.#reject('submission hash must be a non-empty string when supplied');
    if (maxTime != null && !Number.isFinite(Number(maxTime)))
      return this.#reject('submission maxTime must be finite when supplied');
    this.hash = hash;
    this.maxTime = maxTime;
    return this.#move('SUBMITTED', 'submission recorded; outcome not yet known');
  }
  markPending() {
    if (this.state !== 'SUBMITTED' && this.state !== 'UNKNOWN') {
      return this.#reject(`PENDING only from SUBMITTED/UNKNOWN, not ${this.state}`);
    }
    return this.#move('PENDING', 'looked up, not in ledger yet, timebounds alive');
  }
  markUnknown(reason = 'evidence missing or contradictory') {
    if (this.terminal) {
      return this.#reject(`${this.state} is terminal; UNKNOWN cannot overwrite ledger proof`);
    }
    if (this.state === 'NOT_SUBMITTED') {
      return this.#reject('nothing submitted; state is NOT_SUBMITTED, not UNKNOWN');
    }
    return this.#move('UNKNOWN', reason);
  }
  // CONFIRMED only from ledger evidence. `evidence` is the
  // classifySubmission input shape ({record, operations, ...}); the
  // classifier must independently reach CONFIRMED.
  // Evidence whitelist: only ledger-evidence fields may be supplied.
  // Spreading caller evidence after payout/expectedHash previously
  // let evidence override the bound payout, expected hash, or
  // submitted flag and confirm a different payment.
  #evidence(evidence) {
    const e = evidence && typeof evidence === 'object' ? evidence : {};
    const out = {};
    for (const k of ['record', 'operations', 'operationIndex',
        'lookup', 'maxTime', 'now'])
      if (k in e) out[k] = e[k];
    return out;
  }
  confirm(evidence = {}) {
    if (this.terminal) {
      return this.#reject(`${this.state} is terminal; duplicate confirmation refused`);
    }
    if (this.state === 'NOT_SUBMITTED') {
      return this.#reject('cannot confirm a payout that was never submitted');
    }
    const ev = this.#evidence(evidence);
    const c = classifySubmission({
      submitted: true, lookup: ev.record ? 'found' : 'not_checked',
      payout: this.payout, expectedHash: this.hash, ...ev,
    });
    if (c.state !== 'CONFIRMED') {
      return this.#reject(`confirmation refused: evidence classifies as ${c.state} (${c.reason})`);
    }
    return this.#move('CONFIRMED', c.reason);
  }
  fail(evidence = {}) {
    if (this.terminal) {
      return this.#reject(`${this.state} is terminal; cannot re-fail`);
    }
    if (this.state === 'NOT_SUBMITTED') {
      return this.#reject('cannot fail a payout that was never submitted');
    }
    const ev = this.#evidence(evidence);
    const c = classifySubmission({
      submitted: true,
      lookup: ev.record ? 'found' : (ev.lookup || 'not_found'),
      payout: this.payout, expectedHash: this.hash,
      maxTime: ev.maxTime ?? this.maxTime, ...ev,
    });
    if (c.state !== 'FAILED') {
      return this.#reject(`failure refused: evidence classifies as ${c.state} (${c.reason}); ` +
        'uncertain is never FAILED');
    }
    return this.#move('FAILED', c.reason);
  }
  // Reconcile the tracker with a fresh classification. Terminal
  // states are sticky; a classification that would move backwards
  // (e.g. PENDING -> NOT_SUBMITTED) or sideways into a terminal
  // state without proof is refused and the tracker holds/escalates.
  observe(classification) {
    const next = classification?.state;
    if (!SUBMISSION_STATES.includes(next)) {
      return this.#reject('observation carries no valid submission state');
    }
    if (this.terminal) {
      return next === this.state
        ? { ok: true, state: this.state, reason: 'terminal state reconfirmed' }
        : this.#reject(`${this.state} is terminal; observation ${next} cannot overwrite it`);
    }
    if (next === 'NOT_SUBMITTED' && this.state !== 'NOT_SUBMITTED') {
      return this.#reject('a submitted payout can never return to NOT_SUBMITTED');
    }
    if (next === 'CONFIRMED' || next === 'FAILED') {
      return this.#reject(
        `${next} requires evidence-gated confirm()/fail(), not a bare observation`);
    }
    if (next === this.state) return { ok: true, state: this.state, reason: 'unchanged' };
    return this.#move(next, classification.reason || `observed ${next}`);
  }
}

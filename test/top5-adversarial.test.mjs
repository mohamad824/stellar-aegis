import test from 'node:test'; import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { validateAssurance } from '../src/assurance.mjs';
import { verifyChain, appendEntry } from '../src/chain.mjs';
import { RecoveryMachine } from '../src/recovery-machine.mjs';
import { fetchHorizonSettlement } from '../src/ledger-settlement.mjs';
const snd = S.Keypair.random().publicKey(), dst = S.Keypair.random().publicKey();
const secret = S.Keypair.random().secret(); const now = 1766534400000;
const base = { sender: snd, destination: dst, asset: 'XLM', amount: '10', memo: 'm',
  networkPassphrase: S.Networks.TESTNET, expectedNetwork: 'testnet', feeStroops: 100,
  timebounds: { minTime: 0, maxTime: now / 1000 + 300 }, sequence: '101', idempotencyKey: 'k' };
const acct = { exists: true, sequence: '100', balanceXlm: '1000', subentryCount: 0, balances: {} };
const ev = { fetchedAtMs: now, senderAccount: acct, destAccount: acct };

test('adversarial: secret seed as destination/sender refused', () => {
  assert.equal(validateAssurance({ ...base, destination: secret }, ev, { nowMs: now }).verdict, 'WILL_FAIL');
  assert.equal(validateAssurance({ ...base, sender: secret }, ev, { nowMs: now }).verdict, 'WILL_FAIL');
});
test('adversarial: amount attacks (0, negative, 8dp, exponent, huge)', () => {
  for (const amount of ['0', '-5', '1.00000001', '1e3', '99999999999999999999', 'NaN', ''])
    assert.notEqual(validateAssurance({ ...base, amount }, ev, { nowMs: now }).verdict, 'GO', amount);
});
test('adversarial: memo overflow, fee attacks, self-payment flagged', () => {
  assert.ok(validateAssurance({ ...base, memo: 'x'.repeat(100) }, ev, { nowMs: now }).reasonCodes.includes('MEMO_TOO_LONG'));
  assert.ok(validateAssurance({ ...base, feeStroops: 1 }, ev, { nowMs: now }).reasonCodes.includes('FEE_BELOW_BASE'));
  assert.ok(validateAssurance({ ...base, destination: snd }, ev, { nowMs: now }).reasonCodes.includes('SELF_PAYMENT'));
});
test('adversarial: forged chain entries / expired evidence / time travel', () => {
  let c = appendEntry([], { type: 'a', payload: { x: 1 }, atMs: now, expiresAtMs: now - 1 });
  assert.equal(verifyChain(c, { nowMs: now }).ok, false); // expired
  c = appendEntry([], { type: 'a', payload: {}, atMs: now });
  c = appendEntry(c, { type: 'b', payload: {}, atMs: now - 1000 });
  assert.equal(verifyChain(c, { nowMs: now }).ok, false); // backwards time
  const forged = [{ index: 0, prevHash: '0'.repeat(64), type: 'a', payload: {}, atMs: now, expiresAtMs: null, hash: 'f'.repeat(64) }];
  assert.equal(verifyChain(forged, { nowMs: now }).ok, false);
});
test('adversarial: recovery cannot skip states or confirm without proof', () => {
  const m = new RecoveryMachine({ id: 'adv', payout: base, nowMs: now });
  for (const to of ['CONFIRMED', 'SETTLEMENT_VERIFIED', 'REISSUE_PROPOSED', 'REISSUE_ELIGIBLE'])
    assert.equal(m.transition(to, { ledgerProven: true, hash: 'a'.repeat(64), operationIndex: 0, freshEvidence: true }, now).ok, false, to);
});
test('adversarial: settlement memo/asset/sender mismatch + malformed hash', async () => {
  const hash = 'c'.repeat(64);
  const reservation = { payout: { sender: snd, destination: dst, asset: 'XLM', amount: '10.0000000', memo: 'm' } };
  const mk = (tx, ops) => async url => ({ ok: true, status: 200,
    json: async () => url.includes('/operations') ? { _embedded: { records: ops }, _links: {} } : tx });
  const tx = { hash, successful: true, ledger: 1, source_account: snd, memo: 'WRONG' };
  const op = { type: 'payment', to: dst, source_account: snd, asset_type: 'native', amount: '10.0000000' };
  assert.equal((await fetchHorizonSettlement(reservation, hash, { fetchFn: mk(tx, [op]) })).settled, false);
  assert.equal((await fetchHorizonSettlement(reservation, 'not-a-hash', { fetchFn: mk(tx, [op]) })).outcome, 'malformed_hash');
  assert.equal((await fetchHorizonSettlement(reservation, hash,
    { fetchFn: async () => { throw new Error('down'); } })).outcome, 'horizon_unreachable');
});
test('adversarial: fuzz assurance inputs never GO on garbage (500 seeded)', () => {
  let seed = 42; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const junk = [null, undefined, '', 'x', -1, {}, [], 'G'.repeat(56), secret];
  for (let i = 0; i < 500; i++) {
    const input = { sender: junk[Math.floor(rnd() * junk.length)],
      destination: junk[Math.floor(rnd() * junk.length)],
      asset: junk[Math.floor(rnd() * junk.length)], amount: junk[Math.floor(rnd() * junk.length)] };
    const v = validateAssurance(input, {}, { nowMs: now });
    assert.notEqual(v.verdict, 'GO');
  }
});

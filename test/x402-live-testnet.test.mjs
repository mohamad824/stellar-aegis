// x402 live testnet E2E (26 Dec 2026): offline guards for the live
// script's pure helpers and the recorded evidence. The live run itself
// (scripts/x402-live-testnet.mjs) is operator-run against the real
// OpenZeppelin Channels testnet facilitator; these tests never touch
// the network and never need an API key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toAtomic, redactEvidence, FACILITATOR_URL, ASSET_SAC }
  from '../scripts/x402-live-testnet.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('x402 live: decimal -> atomic conversion is exact, rejects junk', () => {
  assert.equal(toAtomic('0.1'), '1000000');
  assert.equal(toAtomic('1'), '10000000');
  assert.equal(toAtomic('0.0000001'), '1');
  assert.equal(toAtomic('17.3292581'), '173292581');
  assert.throws(() => toAtomic('0.00000001'), /too many decimals/);
  assert.throws(() => toAtomic('-1'), /bad decimal/);
  assert.throws(() => toAtomic('1e3'), /bad decimal/);
  assert.throws(() => toAtomic(''), /bad decimal/);
});

test('x402 live: evidence redaction strips keys/secrets at any depth', () => {
  const dirty = { apiKey: 'x', nested: { Authorization: 'Bearer y',
    secret: 'S' + 'A'.repeat(55), keep: 'ok' },
    seed: 'S' + 'B'.repeat(55), list: [{ privateKey: 'z', v: 1 }] };
  const clean = redactEvidence(dirty);
  assert.equal('apiKey' in clean, false);
  assert.equal('Authorization' in clean.nested, false);
  assert.equal('secret' in clean.nested, false);
  assert.equal(clean.nested.keep, 'ok');
  assert.equal(clean.seed, '<redacted>');
  assert.equal('privateKey' in clean.list[0], false);
  assert.equal(clean.list[0].v, 1);
});

test('x402 live: recorded evidence is a real testnet settle, secret-free', () => {
  const ev = JSON.parse(readFileSync(
    join(ROOT, 'docs/X402-LIVE-TESTNET-20261226.json'), 'utf8'));
  assert.equal(ev.verdict, 'PASS');
  assert.match(ev.classification, /REAL TESTNET/);
  assert.equal(ev.facilitator.url, FACILITATOR_URL);
  assert.equal(ev.requirements.asset, ASSET_SAC);
  assert.equal(ev.requirements.network, 'stellar:testnet');
  assert.equal(ev.verify.isValid, true);
  assert.equal(ev.settle.success, true);
  assert.match(ev.settle.transaction, /^[0-9a-f]{64}$/);
  assert.equal(ev.horizon.hash, ev.settle.transaction);
  assert.equal(ev.horizon.successful, true);
  assert.ok(ev.horizon.ledger > 0);
  assert.equal(ev.assurance.duplicateReservationRefused, true);
  assert.equal(ev.replayRefused.success, false);
  assert.equal(ev.balances.payeeAfter, '0.1000000');
  const raw = JSON.stringify(ev);
  assert.doesNotMatch(raw, /S[A-Z2-7]{55}/); // no secret seed
  assert.doesNotMatch(raw, /Bearer\s/); // no auth header value
});

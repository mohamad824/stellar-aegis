// Network passphrase / issuer / destination validation — fail-closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '@stellar/stellar-sdk';
import { KNOWN_NETWORK_PASSPHRASES, addressKind, validateDestination,
  validateIssuer, validateAssetLabel, validateNetworkPassphrase,
  validatePaymentInput } from '../src/validate.mjs';

const G = S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const G2 = S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));
const SECRET = S.Keypair.random().secret();
const CONTRACT = S.StrKey.encodeContract(Buffer.alloc(32, 3));
const MUXED = new S.MuxedAccount(new S.Account(G, '0'), '42').accountId();

test('destination: G ok, M ok only when allowed, C/secret/garbage refused', () => {
  assert.equal(validateDestination(G).ok, true);
  assert.equal(validateDestination(G).kind, 'account');
  assert.equal(addressKind(MUXED), 'muxed');
  assert.equal(validateDestination(MUXED).ok, true);
  assert.equal(validateDestination(MUXED, { allowMuxed: false }).ok, false);
  assert.equal(validateDestination(CONTRACT).ok, false);
  assert.equal(validateDestination(CONTRACT, { allowContract: true }).ok, true);
  const secret = validateDestination(SECRET);
  assert.equal(secret.ok, false);
  assert.match(secret.errors[0], /secret seed/);
  for (const bad of ['', null, undefined, 42, G.toLowerCase(),
    G.slice(0, -1) + (G.endsWith('A') ? 'B' : 'A'), ` ${G}`, `${G} `,
    'G' + 'A'.repeat(55), 'not-an-address']) {
    assert.equal(validateDestination(bad).ok, false, String(bad));
  }
});

test('issuer: only plain G accounts; muxed/contract/secret refused', () => {
  assert.equal(validateIssuer(G).ok, true);
  for (const bad of [MUXED, CONTRACT, SECRET, '', null, G2.toLowerCase()]) {
    assert.equal(validateIssuer(bad).ok, false, String(bad));
  }
});

test('asset label: native vs issued, code rules, issuer required', () => {
  assert.deepEqual(
    (({ ok, native, label }) => ({ ok, native, label }))(validateAssetLabel('XLM')),
    { ok: true, native: true, label: 'XLM' });
  assert.equal(validateAssetLabel(`AEGUSD:${G}`).ok, true);
  assert.equal(validateAssetLabel(`USDC:${G}`).ok, true);
  for (const bad of ['USDC', `XLM:${G}`.replace(G, SECRET), `TOOLONGCODE13:${G}`,
    `BAD-CODE:${G}`, `:${G}`, 'USDC:', `USDC:${MUXED}`, `USDC:${CONTRACT}`,
    `USDC:${G}:extra`, '', null]) {
    // XLM with a valid issuer is an issued asset named XLM — shape-valid;
    // only the secret-issuer variant above must fail.
    assert.equal(validateAssetLabel(bad).ok, false, String(bad));
  }
});

test('network passphrase: known named, mismatch/unknown/empty fail closed', () => {
  assert.equal(validateNetworkPassphrase(KNOWN_NETWORK_PASSPHRASES.public).network, 'public');
  assert.equal(validateNetworkPassphrase(KNOWN_NETWORK_PASSPHRASES.testnet).network, 'testnet');
  assert.equal(validateNetworkPassphrase(KNOWN_NETWORK_PASSPHRASES.public,
    { expected: 'public' }).ok, true);
  const mismatch = validateNetworkPassphrase(KNOWN_NETWORK_PASSPHRASES.testnet,
    { expected: 'public' });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.errors[0], /mismatch/);
  for (const bad of ['', null, undefined, 'Public Global Stellar Network',
    'public', KNOWN_NETWORK_PASSPHRASES.public + ' ']) {
    assert.equal(validateNetworkPassphrase(bad).ok, false, String(bad));
  }
  // Custom passphrase only when explicitly allowed or expected.
  assert.equal(validateNetworkPassphrase('My Custom Network ; 2026').ok, false);
  assert.equal(validateNetworkPassphrase('My Custom Network ; 2026',
    { allowCustom: true }).network, 'custom');
  assert.equal(validateNetworkPassphrase('My Custom Network ; 2026',
    { expected: 'My Custom Network ; 2026' }).ok, true);
});

test('payment input: combined shape, amount rules, passphrase binding', () => {
  const good = { source: G, destination: G2, amount: '25.5',
    assetCode: 'AEGUSD', assetIssuer: G,
    networkPassphrase: KNOWN_NETWORK_PASSPHRASES.public };
  assert.equal(validatePaymentInput(good, { expectedNetwork: 'public' }).ok, true);
  assert.equal(validatePaymentInput({ ...good,
    networkPassphrase: KNOWN_NETWORK_PASSPHRASES.testnet },
    { expectedNetwork: 'public' }).ok, false);
  for (const amount of ['0', '-1', '1.12345678', 'abc', '', '1e3', ' 1']) {
    assert.equal(validatePaymentInput({ ...good, amount }).ok, false, amount);
  }
  assert.equal(validatePaymentInput({ ...good, destination: SECRET }).ok, false);
  assert.equal(validatePaymentInput({ ...good, assetIssuer: MUXED }).ok, false);
  assert.equal(validatePaymentInput({ destination: G2, amount: '1' }).ok, true);
});

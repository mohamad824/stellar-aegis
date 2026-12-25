// Key rotation/revocation ceremony regression tests (25 Dec 2026).
// The ceremony script is the dated operator-run drill over
// src/operator-key-registry.mjs; these tests pin that the offline
// ceremony passes every check, that its evidence carries no secret
// material, and that public verification recomputes from the
// evidence alone (tampering is detected).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCeremony, verifyEvidence }
  from '../scripts/key-rotation-ceremony.mjs';

test('offline ceremony passes all checks, labelled operator-run',
  async () => {
    const ev = await runCeremony({ anchorTestnet: false });
    assert.equal(ev.ok, true,
      JSON.stringify(ev.checks.filter(c => !c.ok)));
    assert.equal(ev.validation, 'operator-run');
    assert.equal(ev.independent, false);
    assert.equal(ev.pilot, 0);
    assert.equal(ev.anchor, null);
    assert.match(ev.anchorNote, /--anchor-testnet not set/);
    // register x3, rotate x2, revoke x3
    assert.equal(ev.registry.events.length, 8);
    assert.deepEqual(ev.registry.events.map(e => e.type),
      ['register', 'register', 'register', 'rotate', 'rotate',
        'revoke', 'revoke', 'revoke']);
  });

test('ceremony evidence contains no secret material', async () => {
  const ev = await runCeremony({ anchorTestnet: false });
  const text = JSON.stringify(ev);
  assert.ok(!text.includes('PRIVATE KEY'), 'PEM leaked');
  assert.ok(!/S[A-Z2-7]{55}/.test(text),
    'Stellar secret seed shape leaked');
  assert.ok(!/privateKey/i.test(text), 'private key field leaked');
});

test('public verification recomputes from evidence alone',
  async () => {
    const ev = await runCeremony({ anchorTestnet: false });
    const checks = verifyEvidence(ev);
    assert.ok(checks.length >= 15);
    assert.equal(checks.every(c => c.ok), true,
      JSON.stringify(checks.filter(c => !c.ok)));
  });

test('tampered ceremony evidence fails public verification',
  async () => {
    const ev = await runCeremony({ anchorTestnet: false });
    const tamperedCert = structuredClone(ev);
    tamperedCert.certificates.certPreRotation.amount = '9999';
    assert.equal(
      verifyEvidence(tamperedCert).every(c => c.ok), false);
    const tamperedRegistry = structuredClone(ev);
    tamperedRegistry.registry.events[3].effectiveAtMs -= 999999;
    assert.equal(
      verifyEvidence(tamperedRegistry).every(c => c.ok), false);
    const swappedAdmin = structuredClone(ev);
    swappedAdmin.pinnedAdminPublicKeyHex =
      ev.subjects.issuer1.keyA;
    assert.equal(
      verifyEvidence(swappedAdmin).every(c => c.ok), false);
  });

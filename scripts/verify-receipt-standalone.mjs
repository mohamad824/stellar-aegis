#!/usr/bin/env node
// Standalone receipt verifier: node:crypto only, NO imports from src/.
// Verification is not circular: canonical JSON, Ed25519, and hash-chain
// checks are reimplemented here from the published bundle format.
// Usage: node scripts/verify-receipt-standalone.mjs <bundle.json>
// Output JSON {result: PASS|FAIL|INCONCLUSIVE, checks:[...]}; exit 0/1/2.
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';

const canonical = v => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v && typeof v === 'object'
    ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
    : JSON.stringify(v);
const sha256 = s => createHash('sha256').update(s).digest('hex');
// Ed25519 SPKI DER prefix + raw 32-byte public key.
const pubKey = hex => createPublicKey({ key: Buffer.concat([
  Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(hex, 'hex')]),
  format: 'der', type: 'spki' });

export function verifyBundle(bundle) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  const { trustedPublicKeyHex, revokedKeyIds = [], signedIntent,
    records = [], settlement = null } = bundle ?? {};
  const intent = signedIntent?.intent, sig = signedIntent?.signature;
  if (!intent || !sig || !trustedPublicKeyHex)
    return { result: 'FAIL', checks: [{ name: 'bundle_shape', ok: false,
      detail: 'missing intent/signature/trusted key' }] };
  add('signer_pinned', sig.publicKeyHex === trustedPublicKeyHex,
    sig.publicKeyHex === trustedPublicKeyHex ? 'pinned' : 'signer not pinned');
  add('key_not_revoked', !revokedKeyIds.includes(sig.keyId),
    revokedKeyIds.includes(sig.keyId) ? 'revoked' : 'not revoked');
  let sigOk = false;
  try { sigOk = cryptoVerify(null, Buffer.from(
    `stellar-praesidium/payment-intent/v1\n${canonical(intent)}`),
    pubKey(trustedPublicKeyHex), Buffer.from(sig.signatureHex, 'hex')); }
  catch { sigOk = false; }
  add('intent_signature', sigOk, sigOk ? 'Ed25519 verified' : 'invalid signature');
  add('intent_not_expired', Date.parse(intent.expiresAt) > Date.now(),
    intent.expiresAt);
  let prev = 'GENESIS', chainOk = true, bindingOk = true;
  records.forEach((r, idx) => {
    if (r.seq !== idx || r.prevHash !== prev
        || r.hash !== sha256(`${r.prevHash}\n${canonical(r.data)}`)) chainOk = false;
    if (r.data?.intentId !== intent.intentId) bindingOk = false;
    prev = r.hash;
  });
  add('hash_chain_ordered_complete', chainOk && records.length > 0,
    `${records.length} records`);
  add('records_bound_to_intent', bindingOk, intent.intentId);
  const hardFail = checks.some(c => !c.ok);
  if (hardFail) return { result: 'FAIL', checks };
  if (!settlement || settlement.state !== 'VERIFIED'
      || !settlement.txHash || !settlement.ledger)
    return { result: 'INCONCLUSIVE', checks: [...checks,
      { name: 'settlement_evidence', ok: false,
        detail: 'no authoritative settlement evidence in bundle' }] };
  add('settlement_evidence', true,
    `tx ${settlement.txHash} ledger ${settlement.ledger}`);
  return { result: 'PASS', checks };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const bundle = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const out = verifyBundle(bundle);
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.result === 'PASS' ? 0 : out.result === 'FAIL' ? 1 : 2);
}

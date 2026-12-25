#!/usr/bin/env node
// Operator key rotation / revocation ceremony (25 Dec 2026).
//
// The registry mechanism shipped in src/operator-key-registry.mjs;
// this script is the dated, reproducible ceremony that exercises it
// end to end with EPHEMERAL keys (generated in memory, never printed
// or stored, discarded at process exit):
//
//   1. register certificate issuer A, a legacy issuer, and Evidence
//      Registry authorizer 1 (proof of possession for every key);
//   2. issue a pre-rotation certificate with issuer A;
//   3. rotate issuer A -> B and authorizer 1 -> 2 (validity windows:
//      old keys keep pre-rotation documents, refused after);
//   4. revoke issuer B with a compromise window (documents before
//      the window verify flagged, inside it are refused), revoke
//      the legacy issuer with NO window (fully retroactive), and
//      revoke authorizer 2 with a compromise window after its last
//      anchor (earlier anchors flagged-valid, later refused).
//
// With --anchor-testnet the ceremony also deploys a fresh
// aegis-anchor instance on Stellar TESTNET (ephemeral admin +
// authorizers, Friendbot-funded), rotates the on-chain authorizer
// admin -> authorizer 1 -> authorizer 2 in step with the off-chain
// registry, and anchors the registry head hash after the register,
// rotate, and issuer-revocation phases (entries 0/1/2). The final
// head (after the authorizer-2 revocation) is deliberately not
// anchored by the revoked key; the evidence states that.
//
// Output evidence JSON contains only public material (registry
// document, certificates, pinned admin public key, tx hashes) and
// can be re-verified by anyone, offline, with:
//   node scripts/key-rotation-ceremony.mjs --verify <evidence.json>
// Add --online to also re-read the testnet contract (count,
// authorizer, anchored entries) over Soroban RPC simulation.
//
// Honest labels: OPERATOR-RUN drill with ephemeral keys. It proves
// the mechanism and the ceremony procedure; it is not an independent
// review, not a production key ceremony (no HSM/multisig/cold
// custody, pilot 0), and the pinned admin key in the evidence is
// only trustworthy if pinned out-of-band — inside the evidence file
// it proves internal consistency, nothing more.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as S from '@stellar/stellar-sdk';
import {
  generateOperatorKeyPair, issueSignedCertificate,
} from '../src/operator-auth.mjs';
import {
  KEY_ROLES, createOperatorKeyRegistry, registerOperatorKey,
  rotateOperatorKey, revokeOperatorKey, proveKeyPossession,
  verifyOperatorKeyRegistry, verifyCertificateWithKeyRegistry,
  verifyAuthorizerAnchor, operatorKeyId,
} from '../src/operator-key-registry.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = s => createHash('sha256').update(s, 'utf8').digest('hex');
const iso = ms => new Date(ms).toISOString();

// Monotonic ceremony clock: real wall time, strictly increasing so
// recordedAtMs ordering and validity windows never tie.
function ceremonyClock() {
  let last = 0;
  return () => { last = Math.max(Date.now(), last + 1); return last; };
}

const certFields = (atMs, label) => ({
  txHash: sha256(`ceremony-tx-${label}`), network: 'testnet',
  ledger: 0, reservationId: `ceremony-${label}`, asset: 'XLM',
  amount: '25', destination: 'GCEREMONYDESTINATION',
  status: 'CONFIRMED', evidenceHash: sha256(`ceremony-ev-${label}`),
  verifiedAtMs: atMs,
});

// ---------- testnet anchor (optional, ephemeral keys) ----------
const RPC_URL = process.env.AEGIS_RPC_URL
  || 'https://soroban-testnet.stellar.org';
const HORIZON_URL = (process.env.AEGIS_HORIZON_URL
  || 'https://horizon-testnet.stellar.org').replace(/\/$/, '');
const WASM_PATH = process.env.AEGIS_ANCHOR_WASM || join(root,
  'contracts/aegis-anchor/target/wasm32v1-none/release/aegis_anchor.wasm');

async function createAnchorSession({ adminKp, auth1Kp, auth2Kp }) {
  const server = new S.rpc.Server(RPC_URL);
  const fund = async kp => {
    try { await server.getAccount(kp.publicKey()); return null; }
    catch {
      const res = await fetch('https://friendbot.stellar.org/?addr='
        + encodeURIComponent(kp.publicKey()));
      if (!res.ok) throw new Error(`friendbot HTTP ${res.status}`);
      return (await res.json()).hash ?? null;
    }
  };
  const friendbot = {};
  for (const [label, kp] of [['admin', adminKp],
    ['authorizer1', auth1Kp], ['authorizer2', auth2Kp]])
    friendbot[label] = await fund(kp);

  const submit = async (kp, operation, label) => {
    const account = await server.getAccount(kp.publicKey());
    const tx = new S.TransactionBuilder(account,
      { fee: '100000', networkPassphrase: S.Networks.TESTNET })
      .addOperation(operation).setTimeout(180).build();
    const prepared = await server.prepareTransaction(tx);
    prepared.sign(kp);
    const sent = await server.sendTransaction(prepared);
    if (sent.status === 'ERROR')
      throw new Error(`${label}: send rejected`);
    const deadline = Date.now() + 120_000;
    for (;;) {
      const got = await server.getTransaction(sent.hash);
      if (got.status === 'SUCCESS') {
        // Ledger close time is the strong anchor timestamp.
        let closedAtMs = null;
        try {
          const h = await (await fetch(
            `${HORIZON_URL}/transactions/${sent.hash}`)).json();
          closedAtMs = Date.parse(h.created_at);
        } catch { /* recorded below as null, never invented */ }
        return { label, hash: sent.hash, ledger: got.ledger ?? null,
          closedAtMs, returnValue: got.returnValue
            ? S.scValToNative(got.returnValue) : null };
      }
      if (got.status === 'FAILED')
        throw new Error(`${label}: tx ${sent.hash} failed on-chain`);
      if (Date.now() > deadline)
        throw new Error(`${label}: tx ${sent.hash} unconfirmed 120s`);
      await new Promise(r => setTimeout(r, 2000));
    }
  };
  const simulate = async (source, operation) => {
    const account = await server.getAccount(source);
    const tx = new S.TransactionBuilder(account,
      { fee: '100000', networkPassphrase: S.Networks.TESTNET })
      .addOperation(operation).setTimeout(60).build();
    return server.simulateTransaction(tx);
  };

  const wasm = readFileSync(WASM_PATH);
  const txs = [];
  const upload = await submit(adminKp,
    S.Operation.uploadContractWasm({ wasm }), 'uploadWasm');
  txs.push(upload);
  const wasmHash = Buffer.from(upload.returnValue).toString('hex');
  const create = await submit(adminKp, S.Operation.createCustomContract({
    address: S.Address.fromString(adminKp.publicKey()),
    wasmHash: Buffer.from(wasmHash, 'hex'), salt: randomBytes(32),
    constructorArgs: [new S.Address(adminKp.publicKey()).toScVal()],
  }), 'createContract');
  txs.push(create);
  const contractId = create.returnValue;
  const contract = new S.Contract(contractId);
  const hashArg = hex => S.xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'));
  const netArg = () => S.nativeToScVal('testnet', { type: 'symbol' });
  const anchorOp = (who, hex) => contract.call('anchor',
    new S.Address(who).toScVal(), hashArg(hex), netArg());
  const rotateOp = (admin, next) => contract.call('rotate_authorizer',
    new S.Address(admin).toScVal(), new S.Address(next).toScVal());

  // Phases are called by runCeremony at the matching off-chain
  // phase boundaries so ledger close times fall inside the right
  // authorizer trust windows (entry 0 before the rotation
  // effective time, entries 1/2 after it, all before the
  // authorizer-2 compromise window opens).
  const entries = [];
  const anchorEntry = async (kp, headHash, label) => {
    const tx = await submit(kp, anchorOp(kp.publicKey(), headHash),
      label);
    txs.push(tx);
    const entry = { index: entries.length, headHash,
      submitter: kp.publicKey(), tx: tx.hash, ledger: tx.ledger,
      closedAtMs: tx.closedAtMs };
    entries.push(entry);
    return entry;
  };
  return {
    // Constructor makes admin the initial authorizer; first admin
    // act rotates to operational authorizer 1 (never run
    // admin==authorizer beyond deployment — OPERATIONS §1).
    async entry0RegisterHead(headHash) {
      txs.push(await submit(adminKp,
        rotateOp(adminKp.publicKey(), auth1Kp.publicKey()),
        'rotateAuthorizerTo1'));
      return anchorEntry(auth1Kp, headHash, 'anchorEntry0RegisterHead');
    },
    async entry1RotateHead(headHash) {
      txs.push(await submit(adminKp,
        rotateOp(adminKp.publicKey(), auth2Kp.publicKey()),
        'rotateAuthorizerTo2'));
      return anchorEntry(auth2Kp, headHash, 'anchorEntry1RotateHead');
    },
    async entry2RevocationHead(headHash) {
      await anchorEntry(auth2Kp, headHash,
        'anchorEntry2RevocationHead');
      return finishAnchor();
    },
  };

  async function finishAnchor() {

  // Rejection proof (simulation only): rotated-away authorizer 1
  // anchoring a fresh hash must hit Unauthorized (Contract #1).
  const fresh = sha256('ceremony-rejection-probe-never-anchored');
  const sim = await simulate(auth1Kp.publicKey(),
    anchorOp(auth1Kp.publicKey(), fresh));
  const simError = S.rpc.Api.isSimulationError(sim)
    ? String(sim.error) : null;

  const read = async (method, args = []) => {
    const s = await simulate(adminKp.publicKey(),
      contract.call(method, ...args));
    if (S.rpc.Api.isSimulationError(s))
      throw new Error(`${method} simulation failed: ${s.error}`);
    const v = S.scValToNative(s.result.retval);
    return typeof v === 'bigint' ? v.toString() : v;
  };
  const jsonSafe = v => Buffer.isBuffer(v) || v instanceof Uint8Array
    ? Buffer.from(v).toString('hex')
    : typeof v === 'bigint' ? v.toString()
    : Array.isArray(v) ? v.map(jsonSafe)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v)
          .map(([k, x]) => [k, jsonSafe(x)])) : v;
  const publicReads = {
    version: await read('version'), admin: await read('admin'),
    authorizer: await read('authorizer'), count: await read('count'),
    entries: [jsonSafe(await read('get_by_index',
        [S.nativeToScVal(0, { type: 'u64' })])),
      jsonSafe(await read('get_by_index',
        [S.nativeToScVal(1, { type: 'u64' })])),
      jsonSafe(await read('get_by_index',
        [S.nativeToScVal(2, { type: 'u64' })]))],
  };
  return {
    network: 'testnet', rpc: RPC_URL, horizon: HORIZON_URL,
    contractId,
    contractExplorer: 'https://stellar.expert/explorer/testnet/'
      + `contract/${contractId}`,
    admin: adminKp.publicKey(),
    authorizer1: auth1Kp.publicKey(),
    authorizer2: auth2Kp.publicKey(),
    ephemeralKeys: true, secretsPrintedOrStored: false,
    friendbot,
    wasmHash, wasmBytes: wasm.length,
    transactions: txs.map(({ label, hash, ledger, closedAtMs }) => ({
      label, hash, ledger, closedAtMs,
      explorer: `https://stellar.expert/explorer/testnet/tx/${hash}`,
    })),
    entries,
    rejectionProofOldAuthorizer: {
      method: 'rpc-simulation (not submitted)', expectedErrorCode: 1,
      rejected: !!simError && simError.includes('Contract, #1'),
      simulationError: simError ? simError.slice(0, 300) : null,
    },
    publicReads,
    finalHeadAnchored: false,
    finalHeadNote: 'Final registry head (after authorizer-2 '
      + 'revocation) is not anchored: the revoked key must not '
      + 'anchor its own revocation record. Entry 2 anchors the '
      + 'head after the issuer revocations.',
  };
  }
}

// ---------- ceremony ----------
export async function runCeremony({ anchorTestnet = false } = {}) {
  const now = ceremonyClock();
  const registryId = `praesidium-key-ceremony-${iso(now()).slice(0, 10)}`;
  const admin = generateOperatorKeyPair();
  const issuerA = generateOperatorKeyPair();
  const issuerB = generateOperatorKeyPair();
  const legacy = generateOperatorKeyPair();
  const stranger = generateOperatorKeyPair();
  const auth1Kp = S.Keypair.random();
  const auth2Kp = S.Keypair.random();
  const anchorAdminKp = S.Keypair.random();
  const ceremonyChecks = [];
  const check = (name, ok, detail = '') =>
    ceremonyChecks.push({ name, ok: !!ok,
      detail: String(detail).slice(0, 300) });

  const tRegister = now();
  let doc = createOperatorKeyRegistry({ registryId,
    adminId: 'ceremony-admin-ephemeral',
    adminPrivateKey: admin.privateKeyPem, createdAtMs: tRegister });
  const reg = (role, subjectId, key, signer, atMs) => {
    doc = registerOperatorKey(doc, { role, subjectId, key,
      notBeforeMs: atMs, recordedAtMs: atMs,
      proofOfPossession: proveKeyPossession({ registryId, role,
        subjectId, key, validFromMs: atMs }, signer) },
      { adminPrivateKey: admin.privateKeyPem });
  };
  const keyA = { kind: 'ed25519-hex', value: issuerA.publicKeyHex };
  const keyB = { kind: 'ed25519-hex', value: issuerB.publicKeyHex };
  const keyLegacy = { kind: 'ed25519-hex', value: legacy.publicKeyHex };
  const keyAuth1 = { kind: 'stellar-address',
    value: auth1Kp.publicKey() };
  const keyAuth2 = { kind: 'stellar-address',
    value: auth2Kp.publicKey() };
  reg(KEY_ROLES.CERTIFICATE_ISSUER, 'issuer-1', keyA,
    issuerA.privateKeyPem, tRegister);
  reg(KEY_ROLES.CERTIFICATE_ISSUER, 'issuer-legacy', keyLegacy,
    legacy.privateKeyPem, now());
  reg(KEY_ROLES.EVIDENCE_AUTHORIZER, 'evidence-authorizer-1', keyAuth1,
    auth1Kp, now());
  const headAfterRegister = doc.events.at(-1).hash;
  // Anchor phase 0 at the register boundary (ledger time inside
  // authorizer 1's trust window, before rotation takes effect).
  const anchorSession = anchorTestnet
    ? await createAnchorSession({ adminKp: anchorAdminKp,
        auth1Kp, auth2Kp }) : null;
  if (anchorSession)
    await anchorSession.entry0RegisterHead(headAfterRegister);

  // Proof-of-possession negative: registering a key with somebody
  // else's signature must be refused before any admin signature.
  let popRefused = false;
  try {
    registerOperatorKey(doc, { role: KEY_ROLES.CERTIFICATE_ISSUER,
      subjectId: 'issuer-stranger',
      key: { kind: 'ed25519-hex', value: stranger.publicKeyHex },
      notBeforeMs: now(), recordedAtMs: now(),
      proofOfPossession: proveKeyPossession({ registryId,
        role: KEY_ROLES.CERTIFICATE_ISSUER,
        subjectId: 'issuer-stranger',
        key: { kind: 'ed25519-hex', value: issuerA.publicKeyHex },
        validFromMs: tRegister }, issuerA.privateKeyPem) },
      { adminPrivateKey: admin.privateKeyPem });
  } catch { popRefused = true; }
  check('proof of possession: wrong-signer registration refused',
    popRefused);

  const tCertPre = now();
  const certPreRotation = issueSignedCertificate(
    certFields(tCertPre, 'pre-rotation'),
    { signer: { issuerId: 'issuer-1', privateKey: issuerA.privateKeyPem } });
  const tCertLegacy = now();
  const certLegacy = issueSignedCertificate(
    certFields(tCertLegacy, 'legacy'),
    { signer: { issuerId: 'issuer-legacy',
      privateKey: legacy.privateKeyPem } });

  // Rotation phase (validity windows start at effectiveAtMs).
  const tRotate = now();
  doc = rotateOperatorKey(doc, { role: KEY_ROLES.CERTIFICATE_ISSUER,
    subjectId: 'issuer-1', fromKeyId: operatorKeyId(keyA.value),
    toKey: keyB, effectiveAtMs: tRotate, recordedAtMs: tRotate,
    reason: 'ceremony scheduled rotation',
    proofOfPossession: proveKeyPossession({ registryId,
      role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
      key: keyB, validFromMs: tRotate }, issuerB.privateKeyPem) },
    { adminPrivateKey: admin.privateKeyPem });
  const tRotateAuth = now();
  doc = rotateOperatorKey(doc, { role: KEY_ROLES.EVIDENCE_AUTHORIZER,
    subjectId: 'evidence-authorizer-1',
    fromKeyId: operatorKeyId(keyAuth1.value), toKey: keyAuth2,
    effectiveAtMs: tRotateAuth, recordedAtMs: tRotateAuth,
    reason: 'ceremony scheduled rotation',
    proofOfPossession: proveKeyPossession({ registryId,
      role: KEY_ROLES.EVIDENCE_AUTHORIZER,
      subjectId: 'evidence-authorizer-1', key: keyAuth2,
      validFromMs: tRotateAuth }, auth2Kp) },
    { adminPrivateKey: admin.privateKeyPem });
  const headAfterRotate = doc.events.at(-1).hash;
  if (anchorSession)
    await anchorSession.entry1RotateHead(headAfterRotate);

  const tCertNew = now();
  const certPostRotationNewKey = issueSignedCertificate(
    certFields(tCertNew, 'post-rotation-new-key'),
    { signer: { issuerId: 'issuer-1', privateKey: issuerB.privateKeyPem } });
  const certPostRotationOldKey = issueSignedCertificate(
    certFields(now(), 'post-rotation-old-key'),
    { signer: { issuerId: 'issuer-1', privateKey: issuerA.privateKeyPem } });
  const certUnknownKey = issueSignedCertificate(
    certFields(now(), 'unknown-key'),
    { signer: { issuerId: 'issuer-1',
      privateKey: stranger.privateKeyPem } });

  // Revocation phase. Issuer B compromise window opens AFTER its
  // legitimate post-rotation certificate.
  const tCompromiseB = now();
  const certCompromiseWindow = issueSignedCertificate(
    certFields(now(), 'compromise-window'),
    { signer: { issuerId: 'issuer-1', privateKey: issuerB.privateKeyPem } });
  doc = revokeOperatorKey(doc, { role: KEY_ROLES.CERTIFICATE_ISSUER,
    subjectId: 'issuer-1', keyId: operatorKeyId(keyB.value),
    effectiveAtMs: now(), compromisedSinceMs: tCompromiseB,
    recordedAtMs: now(),
    reason: 'ceremony drill: issuer B laptop compromise' },
    { adminPrivateKey: admin.privateKeyPem });
  doc = revokeOperatorKey(doc, { role: KEY_ROLES.CERTIFICATE_ISSUER,
    subjectId: 'issuer-legacy', keyId: operatorKeyId(keyLegacy.value),
    effectiveAtMs: now(), compromisedSinceMs: null,
    recordedAtMs: now(),
    reason: 'ceremony drill: compromise window unknown' },
    { adminPrivateKey: admin.privateKeyPem });
  const headAfterIssuerRevocations = doc.events.at(-1).hash;

  // Anchor BEFORE revoking authorizer 2, so its last anchor is
  // inside its trusted window; compromise window opens after.
  let anchor = null;
  if (anchorSession) {
    anchor = await anchorSession
      .entry2RevocationHead(headAfterIssuerRevocations);
    check('testnet anchor: 3 entries, authorizer reads back as '
      + 'authorizer 2, old authorizer rejected (simulation)',
      anchor.publicReads.count === '3'
        && anchor.publicReads.authorizer === auth2Kp.publicKey()
        && anchor.rejectionProofOldAuthorizer.rejected,
      `contract=${anchor.contractId}`);
  }
  const tCompromiseAuth2 = now();
  doc = revokeOperatorKey(doc, { role: KEY_ROLES.EVIDENCE_AUTHORIZER,
    subjectId: 'evidence-authorizer-1',
    keyId: operatorKeyId(keyAuth2.value), effectiveAtMs: now(),
    compromisedSinceMs: tCompromiseAuth2, recordedAtMs: now(),
    reason: 'ceremony drill: authorizer 2 compromise after last anchor' },
    { adminPrivateKey: admin.privateKeyPem });

  const evidence = {
    schema: 'stellar-praesidium/key-rotation-ceremony/v1',
    generatedAt: iso(now()), validation: 'operator-run',
    independent: false, pilot: 0,
    label: 'Operator-run ceremony drill with ephemeral keys; not '
      + 'independent validation, not a production key ceremony '
      + '(no HSM/multisig/cold custody).',
    registryId,
    pinnedAdminPublicKeyHex: admin.publicKeyHex,
    pinnedAdminNote: 'Trustworthy only if pinned out-of-band; '
      + 'inside this file it proves internal consistency only.',
    subjects: {
      issuer1: { keyA: keyA.value, keyB: keyB.value },
      issuerLegacy: { key: keyLegacy.value },
      evidenceAuthorizer1: { authorizer1: keyAuth1.value,
        authorizer2: keyAuth2.value },
    },
    timeline: { registerMs: tRegister, rotateMs: tRotate,
      issuerBCompromisedSinceMs: tCompromiseB,
      authorizer2CompromisedSinceMs: tCompromiseAuth2 },
    headHashes: { afterRegister: headAfterRegister,
      afterRotate: headAfterRotate,
      afterIssuerRevocations: headAfterIssuerRevocations,
      final: doc.events.at(-1).hash },
    registry: doc,
    certificates: { certPreRotation, certLegacy,
      certPostRotationNewKey, certPostRotationOldKey,
      certCompromiseWindow, certUnknownKey },
    anchor,
    anchorNote: anchor ? null
      : 'No testnet anchor in this run (--anchor-testnet not set).',
  };
  evidence.checks = [...ceremonyChecks, ...verifyEvidence(evidence)];
  evidence.ok = evidence.checks.every(c => c.ok);
  return evidence;
}

// ---------- public verification (offline, no secrets) ----------
export function verifyEvidence(evidence) {
  const checks = [];
  const check = (name, ok, detail = '') =>
    checks.push({ name, ok: !!ok,
      detail: String(detail).slice(0, 300) });
  const doc = evidence?.registry;
  const pinned = evidence?.pinnedAdminPublicKeyHex;
  const v = verifyOperatorKeyRegistry(doc,
    { trustedAdminPublicKeyHex: pinned });
  check('registry verifies against pinned admin key', v.ok,
    v.reason);
  check('unpinned registry fails closed',
    !verifyOperatorKeyRegistry(doc, {}).ok);
  const tampered = structuredClone(doc ?? {});
  if (tampered.events?.[0]) tampered.events[0].notBeforeMs -= 999999;
  check('tampered registry (backdated trust window) fails closed',
    !verifyOperatorKeyRegistry(tampered,
      { trustedAdminPublicKeyHex: pinned }).ok);
  const eventHashes = new Set((doc?.events ?? []).map(e => e.hash));
  check('anchored head hashes are registry chain events',
    ['afterRegister', 'afterRotate', 'afterIssuerRevocations']
      .every(k => eventHashes.has(evidence?.headHashes?.[k])));
  check('final head hash matches last registry event',
    evidence?.headHashes?.final === doc?.events?.at(-1)?.hash);

  const certs = evidence?.certificates ?? {};
  const verifyCert = cert => verifyCertificateWithKeyRegistry(cert,
    { registry: doc, trustedAdminPublicKeyHex: pinned,
      nowMs: Date.now() });
  const pre = verifyCert(certs.certPreRotation);
  check('pre-rotation cert still VERIFIED after rotation '
    + '(superseded-after-issuance)',
    pre.result === 'VERIFIED'
      && pre.keyStatus === 'superseded-after-issuance',
    `${pre.result}/${pre.keyStatus}`);
  const oldAfter = verifyCert(certs.certPostRotationOldKey);
  check('old issuer key refused after rotation',
    oldAfter.result === 'INVALID'
      && oldAfter.reasons.some(r => /KEY_SUPERSEDED/.test(r)),
    oldAfter.reasons.join(','));
  const newKey = verifyCert(certs.certPostRotationNewKey);
  check('new issuer key cert (before compromise window) VERIFIED '
    + 'flagged revoked-after-issuance',
    newKey.result === 'VERIFIED'
      && newKey.keyStatus === 'revoked-after-issuance',
    `${newKey.result}/${newKey.keyStatus}`);
  const inWindow = verifyCert(certs.certCompromiseWindow);
  check('cert inside compromise window refused',
    inWindow.result === 'INVALID'
      && inWindow.reasons.some(r => /KEY_COMPROMISED/.test(r)),
    inWindow.reasons.join(','));
  const legacyCert = verifyCert(certs.certLegacy);
  check('legacy cert refused retroactively (window unknown)',
    legacyCert.result === 'INVALID'
      && legacyCert.reasons.some(r => /KEY_REVOKED_RETROACTIVE/.test(r)),
    legacyCert.reasons.join(','));
  const unknown = verifyCert(certs.certUnknownKey);
  check('unknown issuer key refused',
    unknown.result === 'INVALID'
      && unknown.reasons.some(r => /KEY_NOT_IN_REGISTRY/.test(r)),
    unknown.reasons.join(','));

  const subj = evidence?.subjects?.evidenceAuthorizer1 ?? {};
  const tl = evidence?.timeline ?? {};
  const attr = (addr, atMs) => verifyAuthorizerAnchor(
    { authorizerId: 'evidence-authorizer-1',
      authorizerAddress: addr, anchoredAtMs: atMs },
    { registry: doc, trustedAdminPublicKeyHex: pinned });
  const entryTimes = evidence?.anchor?.entries?.map(e => e.closedAtMs);
  // Offline fallback: authorizer 1's own notBeforeMs from the
  // registry (it registers after the issuers, so registerMs of the
  // ceremony start would predate its trust window).
  const auth1Register = (doc?.events ?? []).find(e =>
    e.type === 'register' && e.key?.value === subj.authorizer1);
  const tEntry0 = entryTimes?.[0] ?? auth1Register?.notBeforeMs;
  const tEntry2 = entryTimes?.[2] ?? tl.issuerBCompromisedSinceMs;
  const a1 = attr(subj.authorizer1, tEntry0);
  check('authorizer 1 anchor attributed (superseded-after-issuance)',
    a1.ok && a1.keyStatus === 'superseded-after-issuance',
    `${a1.ok}/${a1.keyStatus}`);
  const a1Late = attr(subj.authorizer1,
    (tl.authorizer2CompromisedSinceMs ?? 0) + 1000);
  check('authorizer 1 refused after rotation',
    !a1Late.ok, a1Late.reasons.join(','));
  const a2 = attr(subj.authorizer2, tEntry2);
  check('authorizer 2 last anchor attributed flagged '
    + 'revoked-after-issuance',
    a2.ok && a2.keyStatus === 'revoked-after-issuance',
    `${a2.ok}/${a2.keyStatus}`);
  const a2Late = attr(subj.authorizer2,
    (tl.authorizer2CompromisedSinceMs ?? 0) + 1000);
  check('authorizer 2 refused inside compromise window',
    !a2Late.ok
      && a2Late.reasons.some(r => /KEY_COMPROMISED/.test(r)),
    a2Late.reasons.join(','));

  if (evidence?.anchor) {
    const entries = evidence.anchor.entries ?? [];
    check('anchor entries commit the registry head hashes in order',
      entries.length === 3
        && entries[0].headHash === evidence.headHashes.afterRegister
        && entries[1].headHash === evidence.headHashes.afterRotate
        && entries[2].headHash
          === evidence.headHashes.afterIssuerRevocations);
    check('anchor submitters match rotated authorizers',
      entries[0]?.submitter === subj.authorizer1
        && entries[1]?.submitter === subj.authorizer2
        && entries[2]?.submitter === subj.authorizer2);
  }
  return checks;
}

export async function verifyAnchorOnline(evidence) {
  const anchor = evidence?.anchor;
  if (!anchor) return [{ name: 'online anchor read', ok: false,
    detail: 'evidence has no testnet anchor' }];
  const server = new S.rpc.Server(anchor.rpc || RPC_URL);
  // Any funded testnet account can source a simulation; use the
  // ceremony admin (public address only).
  const account = await server.getAccount(anchor.admin);
  const contract = new S.Contract(anchor.contractId);
  const read = async (method, args = []) => {
    const tx = new S.TransactionBuilder(account,
      { fee: '100000', networkPassphrase: S.Networks.TESTNET })
      .addOperation(contract.call(method, ...args))
      .setTimeout(60).build();
    const sim = await server.simulateTransaction(tx);
    if (S.rpc.Api.isSimulationError(sim))
      throw new Error(`${method}: ${sim.error}`);
    const v = S.scValToNative(sim.result.retval);
    return typeof v === 'bigint' ? v.toString() : v;
  };
  const checks = [];
  const count = await read('count');
  checks.push({ name: 'online: contract count = 3',
    ok: count === '3', detail: `count=${count}` });
  const authorizer = await read('authorizer');
  checks.push({ name: 'online: authorizer = authorizer 2',
    ok: authorizer === anchor.authorizer2, detail: authorizer });
  for (const entry of anchor.entries) {
    const rec = await read('get_by_index',
      [S.nativeToScVal(entry.index, { type: 'u64' })]);
    const hash = rec?.evidence_hash instanceof Uint8Array
      ? Buffer.from(rec.evidence_hash).toString('hex')
      : rec?.evidence_hash;
    checks.push({
      name: `online: entry ${entry.index} hash + submitter match`,
      ok: hash === entry.headHash
        && rec?.submitter === entry.submitter,
      detail: `hash=${hash} submitter=${rec?.submitter}` });
  }
  return checks;
}

// ---------- CLI ----------
async function main(argv) {
  const verifyIdx = argv.indexOf('--verify');
  if (verifyIdx >= 0) {
    const evidence = JSON.parse(readFileSync(argv[verifyIdx + 1],
      'utf8'));
    const checks = verifyEvidence(evidence);
    if (argv.includes('--online'))
      checks.push(...await verifyAnchorOnline(evidence));
    for (const c of checks)
      console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}`
        + (c.detail ? ` — ${c.detail}` : ''));
    const ok = checks.every(c => c.ok);
    console.log(`KEY-CEREMONY VERIFY ${ok ? 'PASS' : 'FAIL'}: `
      + `${checks.filter(c => c.ok).length}/${checks.length} checks `
      + '(operator-run evidence; verification is reproducible, '
      + 'independence is not claimed)');
    process.exit(ok ? 0 : 1);
  }
  const outIdx = argv.indexOf('--out');
  const evidence = await runCeremony(
    { anchorTestnet: argv.includes('--anchor-testnet') });
  for (const c of evidence.checks)
    console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}`
      + (c.detail ? ` — ${c.detail}` : ''));
  if (outIdx >= 0) {
    writeFileSync(argv[outIdx + 1],
      JSON.stringify(evidence, null, 2) + '\n');
    console.log(`wrote ${argv[outIdx + 1]}`);
  }
  console.log(`KEY-CEREMONY ${evidence.ok ? 'PASS' : 'FAIL'}: `
    + `${evidence.checks.filter(c => c.ok).length}/`
    + `${evidence.checks.length} checks (operator-run, ephemeral `
    + 'keys, pilot 0, not independent)');
  if (evidence.anchor)
    console.log(`anchor contract ${evidence.anchor.contractId} `
      + `entries ${evidence.anchor.entries
        .map(e => `#${e.index} tx ${e.tx}`).join(', ')}`);
  process.exit(evidence.ok ? 0 : 1);
}

if (process.argv[1]
    && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(e => {
    console.error('KEY-CEREMONY ERROR:', e?.stack || e);
    process.exit(1);
  });
}

// Adversarial exceptional harness — 15 attack classes executed
// against the REAL production engines (ecosystem policy/gate/
// idempotency/reconciliation, duplicate guard incl. the single-host
// file store, assurance, evidence receipt, operator auth + key
// registry, dual-Horizon corroboration). Nothing here re-implements
// engine logic; every PASS is an observed refusal by production code.
//
//   npm run adversarial:exceptional            human table
//   npm run adversarial:exceptional -- --json  machine-readable
//   npm run adversarial:exceptional -- --write [path]
//        also write the JSON report (default
//        docs/ADVERSARIAL-TEST-REPORT.json)
//
// Labels, honestly: LOCAL INTEGRATION = real engines + real crypto /
// real file store on this host; SIMULATION = fixture Horizon
// responses (no network, nothing signed/submitted/settled). No class
// here is a testnet or production claim. Exit code is nonzero when
// any class, the property loop, or the fuzz corpus FAILs.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as S from '@stellar/stellar-sdk';
import {
  normalizePaymentInstruction, evaluatePolicy, instructionWellFormed,
  CrossSystemIdempotencyGuard, ExecutionAuthorizationGate,
  reconcileIndependent, issueVerifiableReceipt, verifyVerifiableReceipt,
  classifySdpOutcome,
} from '../src/ecosystem.mjs';
import { DuplicateGuard, MemoryGuardStore, planDigest }
  from '../src/engines/guard.mjs';
import { validateAssurance, lifecycleTransition }
  from '../src/assurance.mjs';
import { sealReceipt, verifyReceipt, ReceiptReplayRegistry }
  from '../src/evidence-receipt.mjs';
import {
  generateOperatorKeyPair, issueApproval, verifyApproval,
  ApprovalReplayRegistry, issueSignedCertificate,
} from '../src/operator-auth.mjs';
import {
  createOperatorKeyRegistry, registerOperatorKey, rotateOperatorKey,
  revokeOperatorKey, proveKeyPossession, operatorKeyId,
  verifyCertificateWithKeyRegistry, KEY_ROLES,
} from '../src/operator-key-registry.mjs';
import { fetchDualLedgerEvidence } from '../src/dual-horizon.mjs';
import { FileApprovalReplayRegistry }
  from '../src/persistent-recovery.mjs';

const enc = b => S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32, b));
export const ADV_FIXTURE = Object.freeze({
  sender: enc(41), destination: enc(42), attacker: enc(43),
  issuer: enc(44), amount: '25', memo: 'adv-exceptional',
  nowMs: 1766534400000, hash: 'ab'.repeat(32),
});
const F = ADV_FIXTURE;
const policy = { version: 'adv-v1', maxPerTransaction: '1000',
  assetAllowlist: ['XLM'], networkAllowlist: ['testnet'],
  requiredApprovals: 1, roleSeparation: true };
const instruction = (id, over = {}) => normalizePaymentInstruction({
  externalSystem: 'adversarial-harness', externalId: id,
  sender: F.sender, destination: F.destination, asset: 'XLM',
  amount: F.amount, memo: F.memo, network: 'testnet',
  initiatedBy: 'initiator-1', ...over });
const approve = ins => ({ approvals: [{ approver: 'approver-1',
  instructionFingerprint: ins.fingerprint }], nowMs: F.nowMs });
const payoutOf = ins => ({ sender: ins.sender,
  destination: ins.destination, asset: ins.asset, amount: ins.amount,
  memo: ins.memo, idempotencyKey: ins.idempotencyKey });
const ledgerEvidence = (over = {}) => ({ network: 'testnet',
  hash: F.hash, ledger: 123456, successful: true,
  sourceAccount: F.sender, memo: F.memo, memoType: 'text',
  createdAt: new Date(F.nowMs - 60000).toISOString(),
  fetchedAtMs: F.nowMs, operationsComplete: true,
  operations: [{ type: 'payment', source: F.sender, to: F.destination,
    asset_type: 'native', amount: '25.0000000' }], ...over });
const opEvidence = (ins, over = {}) => ({ paymentIdentity: ins.paymentIdentity,
  successful: true, destination: ins.destination, asset: ins.asset,
  amount: ins.amount, txHash: F.hash, ledger: 123456, ...over });

// Each class returns observed checks; PASS only when every check the
// production engine was asked to enforce actually held.
const cls = (id, name, label, run) => ({ id, name, label, run });

export const ADVERSARIAL_CLASSES = [
  cls('duplicate-payment', 'Duplicate payment', 'LOCAL INTEGRATION', () => {
    const ins = instruction('dup-1');
    const guard = new CrossSystemIdempotencyGuard();
    const first = guard.reserveInstruction(ins);
    const replay = guard.reserveInstruction(ins);
    const settledReplay = (() => {
      const g = new DuplicateGuard(new MemoryGuardStore());
      const r = g.reserve(payoutOf(ins), 'adv');
      g.markSettledVerified(r.reservationId, ledgerEvidence(),
        { nowMs: F.nowMs });
      return g.reserve(payoutOf(ins), 'adv');
    })();
    return { checks: [
      ['first reservation succeeds', first.reserved === true],
      ['identical replay blocked', replay.reserved === false
        && replay.blocked === true],
      ['replay after verified settlement still blocked',
        settledReplay.reserved === false && settledReplay.blocked === true],
    ], evidence: { replayOutcome: replay.outcome } };
  }),

  cls('authorization-replay', 'Authorization replay', 'LOCAL INTEGRATION', () => {
    const ins = instruction('replay-1');
    const gate = new ExecutionAuthorizationGate();
    const decision = evaluatePolicy(policy, ins, approve(ins));
    const { authorization } = gate.issue(
      { instruction: ins, policyDecision: decision, nowMs: F.nowMs });
    const first = gate.consume(authorization, ins, { nowMs: F.nowMs });
    const replay = gate.consume(authorization, ins, { nowMs: F.nowMs });
    // Same attack one layer up: a signed operator approval replayed
    // after its nonce was recorded as consumed.
    const approver = generateOperatorKeyPair();
    const approval = issueApproval({ approverId: 'approver-1',
      subjectFingerprint: ins.fingerprint, issuedAtMs: F.nowMs,
      expiresAtMs: F.nowMs + 60000, nonce: 'adv-nonce-1' },
      { privateKey: approver.privateKeyPem });
    const registry = new ApprovalReplayRegistry();
    const trusted = { 'approver-1': approver.publicKeyHex };
    const okFirst = verifyApproval(approval, { trustedApprovers: trusted,
      subjectFingerprint: ins.fingerprint, nowMs: F.nowMs,
      replayRegistry: registry });
    registry.record(approval);
    const okReplay = verifyApproval(approval, { trustedApprovers: trusted,
      subjectFingerprint: ins.fingerprint, nowMs: F.nowMs,
      replayRegistry: registry });
    return { checks: [
      ['gate authorization consumes once', first.consumed === true],
      ['gate replay refused', replay.consumed === false
        && replay.outcome === 'replay_or_unknown'],
      ['signed approval verifies once', okFirst.ok === true],
      ['signed approval replay refused', okReplay.ok === false
        && okReplay.reason === 'APPROVAL_REPLAYED'],
    ], evidence: { gateReplay: replay.outcome,
      approvalReplay: okReplay.reason } };
  }),

  cls('expired-authorization', 'Expired authorization', 'LOCAL INTEGRATION', () => {
    const ins = instruction('expired-1');
    const gate = new ExecutionAuthorizationGate();
    const decision = evaluatePolicy(policy, ins, approve(ins));
    const { authorization } = gate.issue({ instruction: ins,
      policyDecision: decision, ttlMs: 1000, nowMs: F.nowMs });
    const late = gate.consume(authorization, ins,
      { nowMs: F.nowMs + 1001 });
    const approver = generateOperatorKeyPair();
    const approval = issueApproval({ approverId: 'approver-1',
      subjectFingerprint: ins.fingerprint, issuedAtMs: F.nowMs,
      expiresAtMs: F.nowMs + 1000, nonce: 'adv-nonce-exp' },
      { privateKey: approver.privateKeyPem });
    const lateApproval = verifyApproval(approval,
      { trustedApprovers: { 'approver-1': approver.publicKeyHex },
        subjectFingerprint: ins.fingerprint, nowMs: F.nowMs + 1001 });
    return { checks: [
      ['gate refuses after expiry', late.consumed === false
        && late.outcome === 'expired'],
      ['signed approval refuses after expiry', lateApproval.ok === false
        && lateApproval.reason === 'APPROVAL_EXPIRED'],
    ], evidence: { gate: late.outcome, approval: lateApproval.reason } };
  }),

  cls('xdr-tx-substitution', 'XDR / transaction substitution (fingerprint mismatch)',
    'LOCAL INTEGRATION', () => {
      const ins = instruction('xdr-1');
      const acct = { exists: true, sequence: '100', balanceXlm: '1000',
        subentryCount: 0, balances: {} };
      const verdict = validateAssurance(
        { sender: F.sender, destination: F.destination, asset: 'XLM',
          amount: F.amount, memo: F.memo,
          networkPassphrase: S.Networks.TESTNET,
          expectedNetwork: 'testnet', feeStroops: 100, sequence: '101',
          timebounds: { minTime: 0, maxTime: F.nowMs / 1000 + 300 },
          idempotencyKey: 'xdr-1', xdrHash: 'ff'.repeat(32),
          expectedXdrHash: 'ee'.repeat(32) },
        { fetchedAtMs: F.nowMs, senderAccount: acct, destAccount: acct },
        { nowMs: F.nowMs });
      const gate = new ExecutionAuthorizationGate();
      const decision = evaluatePolicy(policy, ins, approve(ins));
      const { authorization } = gate.issue(
        { instruction: ins, policyDecision: decision, nowMs: F.nowMs });
      const swapped = instruction('xdr-1', { destination: F.attacker });
      const consume = gate.consume(authorization, swapped,
        { nowMs: F.nowMs });
      const plan = xdr => ({ network: 'testnet', memo: F.memo,
        sender: F.sender, steps: [{ step: 1, action: 'pay',
          signer: F.sender, payments: [payoutOf(ins)], xdr }] });
      return { checks: [
        ['assurance flags XDR hash mismatch as WILL_FAIL',
          verdict.verdict === 'WILL_FAIL'
          && verdict.reasonCodes.includes('XDR_TAMPER')],
        ['authorization bound to original fingerprint refuses swapped tx',
          consume.consumed === false
          && consume.outcome === 'binding_mismatch'],
        ['plan digest changes when envelope bytes change',
          planDigest(plan('AAAA')) !== planDigest(plan('BBBB'))],
      ], evidence: { verdict: verdict.verdict, consume: consume.outcome } };
    }),

  cls('destination-substitution', 'Destination substitution',
    'LOCAL INTEGRATION', () => {
      const ins = instruction('dest-1');
      const guard = new DuplicateGuard(new MemoryGuardStore());
      const r = guard.reserve(payoutOf(ins), 'adv');
      const ev = ledgerEvidence({ operations: [{ type: 'payment',
        source: F.sender, to: F.attacker, asset_type: 'native',
        amount: '25.0000000' }] });
      const settle = guard.markSettledVerified(r.reservationId, ev,
        { nowMs: F.nowMs });
      const { rows } = reconcileIndependent([ins],
        [opEvidence(ins, { destination: F.attacker })]);
      return { checks: [
        ['settlement to attacker destination refused',
          settle.settled === false],
        ['reservation untouched after refused settlement',
          guard.getReservation(r.reservationId).status === 'reserved'],
        ['reconciliation names INCORRECT_DESTINATION',
          rows[0].status === 'INCORRECT_DESTINATION'],
      ], evidence: { settleOutcome: settle.outcome,
        reconcile: rows[0].status } };
    }),

  cls('asset-substitution', 'Asset substitution', 'LOCAL INTEGRATION', () => {
    const ins = instruction('asset-1');
    const guard = new DuplicateGuard(new MemoryGuardStore());
    const r = guard.reserve(payoutOf(ins), 'adv');
    const ev = ledgerEvidence({ operations: [{ type: 'payment',
      source: F.sender, to: F.destination, asset_type: 'credit_alphanum4',
      asset_code: 'USDC', asset_issuer: F.issuer, amount: '25.0000000' }] });
    const settle = guard.markSettledVerified(r.reservationId, ev,
      { nowMs: F.nowMs });
    const { rows } = reconcileIndependent([ins],
      [opEvidence(ins, { asset: `USDC:${F.issuer}` })]);
    const lookAlike = validateAssurance(
      { sender: F.sender, destination: F.destination,
        asset: `USDC:${F.attacker}`, amount: F.amount, memo: F.memo,
        networkPassphrase: S.Networks.TESTNET, expectedNetwork: 'testnet',
        feeStroops: 100, sequence: '101',
        timebounds: { minTime: 0, maxTime: F.nowMs / 1000 + 300 },
        idempotencyKey: 'asset-1' },
      { fetchedAtMs: F.nowMs, knownIssuers: { USDC: F.issuer },
        senderAccount: { exists: true, sequence: '100',
          balanceXlm: '1000', subentryCount: 1,
          balances: { [`USDC:${F.attacker}`]: { balance: '100',
            limit: '1000', authorized: true } } },
        destAccount: { exists: true, sequence: '7', balanceXlm: '10',
          subentryCount: 0, balances: { [`USDC:${F.attacker}`]:
            { balance: '0', limit: '1000', authorized: true } } } },
      { nowMs: F.nowMs });
    return { checks: [
      ['settlement in substituted asset refused', settle.settled === false],
      ['reconciliation names INCORRECT_ASSET',
        rows[0].status === 'INCORRECT_ASSET'],
      ['look-alike issuer asset is RISKY, never GO',
        lookAlike.verdict === 'RISKY'
        && lookAlike.reasonCodes.includes('ASSET_LOOKALIKE')],
    ], evidence: { settleOutcome: settle.outcome,
      reconcile: rows[0].status, lookAlike: lookAlike.verdict } };
  }),

  cls('amount-manipulation', 'Amount manipulation', 'LOCAL INTEGRATION', () => {
    const ins = instruction('amount-1');
    const guard = new DuplicateGuard(new MemoryGuardStore());
    const r = guard.reserve(payoutOf(ins), 'adv');
    const inflated = guard.markSettledVerified(r.reservationId,
      ledgerEvidence({ operations: [{ type: 'payment', source: F.sender,
        to: F.destination, asset_type: 'native',
        amount: '2500.0000000' }] }), { nowMs: F.nowMs });
    const oneStroop = guard.markSettledVerified(r.reservationId,
      ledgerEvidence({ operations: [{ type: 'payment', source: F.sender,
        to: F.destination, asset_type: 'native',
        amount: '25.0000001' }] }), { nowMs: F.nowMs });
    const { rows } = reconcileIndependent([ins],
      [opEvidence(ins, { amount: '2500' })]);
    const overPolicy = evaluatePolicy(policy, instruction('amount-2',
      { amount: '5000' }), approve(instruction('amount-2',
      { amount: '5000' })));
    return { checks: [
      ['inflated-amount settlement refused', inflated.settled === false],
      ['one-stroop-off settlement refused (stroop-exact)',
        oneStroop.settled === false],
      ['reconciliation names INCORRECT_AMOUNT',
        rows[0].status === 'INCORRECT_AMOUNT'],
      ['policy denies amount above cap', overPolicy.decision === 'DENY'],
    ], evidence: { inflated: inflated.outcome,
      oneStroop: oneStroop.outcome, reconcile: rows[0].status } };
  }),

  cls('concurrent-consumption', 'Concurrent authorization consumption (race)',
    'LOCAL INTEGRATION', async () => {
      const ins = instruction('race-1');
      const gate = new ExecutionAuthorizationGate();
      const decision = evaluatePolicy(policy, ins, approve(ins));
      const { authorization } = gate.issue(
        { instruction: ins, policyDecision: decision, nowMs: F.nowMs });
      const consumes = await Promise.all(Array.from({ length: 64 },
        async () => gate.consume(authorization, ins, { nowMs: F.nowMs })));
      const guard = new CrossSystemIdempotencyGuard();
      const reserves = await Promise.all(Array.from({ length: 64 },
        async () => guard.reserveInstruction(ins)));
      return { checks: [
        ['exactly 1 of 64 concurrent consumes wins',
          consumes.filter(c => c.consumed).length === 1],
        ['exactly 1 of 64 concurrent reservations wins',
          reserves.filter(r => r.reserved).length === 1],
      ], evidence: { consumeWinners:
          consumes.filter(c => c.consumed).length,
        reserveWinners: reserves.filter(r => r.reserved).length,
        note: 'single-process race; cross-process arbiter is the '
          + 'store unique constraint / file lock' } };
    }),

  cls('store-interruption', 'Database/store interruption (fail-closed)',
    'LOCAL INTEGRATION', () => {
      const ins = instruction('store-1');
      const broken = new CrossSystemIdempotencyGuard(
        { reserve() { throw new Error('connection refused'); } });
      const r = broken.reserveInstruction(ins);
      const malformedBinding = new DuplicateGuard(new MemoryGuardStore())
        .reserve(payoutOf(ins), 'adv',
          { binding: { planDigest: 'not-hex' } });
      const noStoreSettle = (() => {
        const store = new MemoryGuardStore();
        const g = new DuplicateGuard(store);
        const res = g.reserve(payoutOf(instruction('store-2')), 'adv');
        delete store.settleVerified;
        store.settleVerified = undefined;
        return g.markSettledVerified(res.reservationId, ledgerEvidence(),
          { nowMs: F.nowMs });
      })();
      return { checks: [
        ['store throw reserves nothing, fails closed',
          r.reserved === false && r.blocked === true
          && r.outcome === 'store_unavailable'],
        ['malformed binding refused fail-closed',
          malformedBinding.reserved === false
          && malformedBinding.blocked === true],
        ['store without atomic settleVerified cannot settle',
          noStoreSettle.settled === false
          && noStoreSettle.outcome === 'store_unsupported'],
      ], evidence: { outcome: r.outcome } };
    }),

  cls('crash-restart-recovery', 'Crash during reservation + recovery after restart',
    'LOCAL INTEGRATION', () => {
      const dir = mkdtempSync(join(tmpdir(), 'praesidium-adv-'));
      try {
        const file = join(dir, 'guard.json');
        const ins = instruction('crash-1');
        const before = new DuplicateGuard(file);
        const r = before.reserve(payoutOf(ins), 'adv');
        // Crash: the process/instance is gone; only the file store
        // survives. A fresh guard over the same file is the restart.
        const after = new DuplicateGuard(file);
        const dupAfterRestart = after.reserve(payoutOf(ins), 'adv');
        const recovered = after.getReservation(r.reservationId);
        const settle = after.markSettledVerified(r.reservationId,
          ledgerEvidence(), { nowMs: F.nowMs });
        const third = new DuplicateGuard(file);
        const dupAfterSettle = third.reserve(payoutOf(ins), 'adv');
        const releaseSettled = third.release(r.reservationId);
        // Approval nonce burns also survive restart (file registry).
        const nonceFile = join(dir, 'nonces.json');
        const approval = { approverId: 'approver-1', nonce: 'adv-crash' };
        new FileApprovalReplayRegistry({ file: nonceFile })
          .record(approval);
        const nonceAfterRestart =
          new FileApprovalReplayRegistry({ file: nonceFile })
            .has(approval);
        return { checks: [
          ['reservation made before crash', r.reserved === true],
          ['duplicate still blocked after restart',
            dupAfterRestart.reserved === false
            && dupAfterRestart.blocked === true],
          ['reservation recovered from persistent store',
            recovered?.status === 'reserved'],
          ['verified settlement applies after restart',
            settle.settled === true],
          ['settled record still blocks after second restart',
            dupAfterSettle.reserved === false],
          ['settled record can never be released',
            releaseSettled.released === false],
          ['approval nonce burn survives restart',
            nonceAfterRestart === true],
        ], evidence: { settleOutcome: settle.outcome,
          store: 'single-host JSON file store in temp dir' } };
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }),

  cls('horizon-evidence-conflict',
    'Malicious/inconsistent Horizon evidence', 'SIMULATION', async () => {
      const fetchFor = amount => async url => ({ ok: true, status: 200,
        json: async () => url.includes('/operations')
          ? { _embedded: { records: [{ type: 'payment',
                to: F.destination, from: F.sender,
                source_account: F.sender, asset_type: 'native',
                amount }] }, _links: {} }
          : { hash: F.hash, successful: true, ledger: 123456,
              operation_count: 1, source_account: F.sender,
              memo: F.memo, memo_type: 'text',
              created_at: new Date(F.nowMs - 60000).toISOString() } });
      const conflict = await fetchDualLedgerEvidence(F.hash,
        { network: 'testnet', nowMs: F.nowMs, sources: [
          { name: 'fixture-a', baseUrl: 'https://a.example',
            fetchFn: fetchFor('25.0000000') },
          { name: 'fixture-b', baseUrl: 'https://b.example',
            fetchFn: fetchFor('2500.0000000') }] });
      const oneDown = await fetchDualLedgerEvidence(F.hash,
        { network: 'testnet', nowMs: F.nowMs, sources: [
          { name: 'fixture-a', baseUrl: 'https://a.example',
            fetchFn: fetchFor('25.0000000') },
          { name: 'fixture-b', baseUrl: 'https://b.example',
            fetchFn: async () => { throw new Error('unreachable'); } }] });
      const sameOrigin = await fetchDualLedgerEvidence(F.hash,
        { network: 'testnet', nowMs: F.nowMs, sources: [
          { name: 'a', baseUrl: 'https://a.example',
            fetchFn: fetchFor('25.0000000') },
          { name: 'a2', baseUrl: 'https://a.example/other',
            fetchFn: fetchFor('25.0000000') }] });
      return { checks: [
        ['conflicting sources -> UNKNOWN/UNVERIFIED, no winner picked',
          conflict.ok === false && conflict.state === 'UNKNOWN'
          && conflict.verified === false
          && conflict.outcome === 'source_disagreement'],
        ['one source down -> UNKNOWN, no single-source fallback',
          oneDown.ok === false && oneDown.state === 'UNKNOWN'
          && oneDown.outcome === 'source_unavailable'],
        ['same origin twice is not corroboration',
          sameOrigin.ok === false
          && sameOrigin.outcome === 'invalid_sources'],
      ], evidence: { conflict: conflict.outcome,
        differingFields: conflict.differingFields ?? [],
        oneDown: oneDown.outcome } };
    }),

  cls('forged-tampered-receipt', 'Forged/tampered receipt',
    'LOCAL INTEGRATION', () => {
      const ins = instruction('receipt-1');
      const receipt = sealReceipt({ paymentId: 'receipt-1',
        sender: F.sender, destination: F.destination, asset: 'XLM',
        amount: F.amount, memo: F.memo, idempotencyKey: 'receipt-1',
        preflightVerdict: 'GO', finalGateResult: 'READY FOR HUMAN SIGNING',
        status: 'VERIFIED', transactionHash: F.hash, operationIndex: 0,
        ledger: 123456, ledgerVerificationResult: 'proven',
        recoveryActions: [], reconciliationResult: 'settled_verified',
        issuedAtMs: F.nowMs, evidenceFetchedAtMs: F.nowMs,
        evidenceFreshnessMs: 600000 });
      const genuine = verifyReceipt(receipt);
      const tampered = verifyReceipt({ ...receipt, amount: '2500' });
      // Attacker re-seals a forged receipt: self-consistent digest,
      // but it cannot match the originally published digest.
      const forged = sealReceipt({ ...receipt, amount: '2500',
        integrityDigest: undefined });
      const forgedVsPublished = verifyReceipt(forged,
        receipt.integrityDigest);
      const registry = new ReceiptReplayRegistry();
      const firstReg = registry.register(receipt);
      const replayReg = registry.register(receipt);
      const eco = issueVerifiableReceipt({ instruction: ins,
        reconciliation: { status: 'SETTLED_VERIFIED' },
        ledgerEvidence: opEvidence(ins), issuedAtMs: F.nowMs });
      const ecoTampered = verifyVerifiableReceipt(
        { ...eco, instructed: { ...eco.instructed, amount: '2500' } },
        opEvidence(ins));
      return { checks: [
        ['genuine receipt verifies', genuine.ok === true],
        ['tampered amount rejected', tampered.ok === false],
        ['re-sealed forgery fails against published digest',
          forgedVsPublished.ok === false],
        ['receipt replay rejected by registry',
          firstReg.ok === true && replayReg.ok === false],
        ['ecosystem receipt tamper -> integrity INVALID',
          ecoTampered.integrity === 'INVALID'
          && ecoTampered.settlement === 'UNVERIFIED'],
      ], evidence: { tampered: tampered.detail,
        forged: forgedVsPublished.detail } };
    }),

  cls('key-rotation-revocation', 'Key rotation/revocation edge',
    'LOCAL INTEGRATION', () => {
      const admin = generateOperatorKeyPair();
      const issuerOld = generateOperatorKeyPair();
      const issuerNew = generateOperatorKeyPair();
      const t0 = F.nowMs;
      let doc = createOperatorKeyRegistry({ registryId: 'adv-registry',
        adminId: 'admin-1', adminPrivateKey: admin.privateKeyPem,
        createdAtMs: t0 });
      const keyOf = kp => ({ kind: 'ed25519-hex', value: kp.publicKeyHex });
      doc = registerOperatorKey(doc, { role: KEY_ROLES.CERTIFICATE_ISSUER,
        subjectId: 'issuer-1', key: keyOf(issuerOld), notBeforeMs: t0,
        recordedAtMs: t0, proofOfPossession: proveKeyPossession(
          { registryId: 'adv-registry',
            role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
            key: { ...keyOf(issuerOld),
              keyId: operatorKeyId(issuerOld.publicKeyHex) },
            validFromMs: t0 }, issuerOld.privateKeyPem) },
        { adminPrivateKey: admin.privateKeyPem });
      const certAt = (kp, atMs) => issueSignedCertificate(
        { txHash: F.hash, network: 'testnet', ledger: 123456,
          reservationId: 'adv-res', asset: 'XLM', amount: F.amount,
          destination: F.destination, status: 'VERIFIED',
          evidenceHash: 'cd'.repeat(32), verifiedAtMs: atMs,
          certificateId: `adv-cert-${atMs}` },
        { signer: { issuerId: 'issuer-1', privateKey: kp.privateKeyPem } });
      const preRotation = certAt(issuerOld, t0 + 1000);
      doc = rotateOperatorKey(doc, { role: KEY_ROLES.CERTIFICATE_ISSUER,
        subjectId: 'issuer-1',
        fromKeyId: operatorKeyId(issuerOld.publicKeyHex),
        toKey: keyOf(issuerNew), effectiveAtMs: t0 + 10000,
        recordedAtMs: t0 + 10000, proofOfPossession: proveKeyPossession(
          { registryId: 'adv-registry',
            role: KEY_ROLES.CERTIFICATE_ISSUER, subjectId: 'issuer-1',
            key: { ...keyOf(issuerNew),
              keyId: operatorKeyId(issuerNew.publicKeyHex) },
            validFromMs: t0 + 10000 }, issuerNew.privateKeyPem) },
        { adminPrivateKey: admin.privateKeyPem });
      const oldKeyAfterRotation = certAt(issuerOld, t0 + 20000);
      const newKeyCert = certAt(issuerNew, t0 + 20000);
      const verify = cert => verifyCertificateWithKeyRegistry(cert,
        { registry: doc, trustedAdminPublicKeyHex: admin.publicKeyHex,
          nowMs: t0 + 30000 });
      const preOk = verify(preRotation);
      const oldRefused = verify(oldKeyAfterRotation);
      const newOk = verify(newKeyCert);
      doc = revokeOperatorKey(doc, { role: KEY_ROLES.CERTIFICATE_ISSUER,
        subjectId: 'issuer-1',
        keyId: operatorKeyId(issuerNew.publicKeyHex),
        effectiveAtMs: t0 + 40000, compromisedSinceMs: t0 + 25000,
        reason: 'adversarial harness compromise simulation',
        recordedAtMs: t0 + 40000 },
        { adminPrivateKey: admin.privateKeyPem });
      const afterCompromise = verify(certAt(issuerNew, t0 + 30000));
      const beforeCompromise = verify(newKeyCert);
      return { checks: [
        ['pre-rotation certificate still verifies',
          preOk.result === 'VERIFIED'],
        ['old key refused for post-rotation issuance',
          oldRefused.result === 'INVALID'],
        ['new key verifies after rotation', newOk.result === 'VERIFIED'],
        ['certificate issued after compromise instant refused',
          afterCompromise.result === 'INVALID'],
        ['certificate issued before compromise flagged, not erased',
          beforeCompromise.result === 'VERIFIED'
          && beforeCompromise.keyStatus === 'revoked-after-issuance'],
      ], evidence: { oldKey: oldRefused.reasons,
        afterCompromise: afterCompromise.reasons,
        beforeCompromiseKeyStatus: beforeCompromise.keyStatus } };
    }),

  cls('missing-idempotency-key', 'Missing idempotency key',
    'LOCAL INTEGRATION', () => {
      const noKey = normalizePaymentInstruction({
        externalSystem: 'adversarial-harness', sender: F.sender,
        destination: F.destination, asset: 'XLM', amount: F.amount,
        memo: F.memo, network: 'testnet', initiatedBy: 'initiator-1' });
      const decision = evaluatePolicy(policy, noKey, approve(noKey));
      const reserve = new CrossSystemIdempotencyGuard()
        .reserveInstruction(noKey);
      const acct = { exists: true, sequence: '100', balanceXlm: '1000',
        subentryCount: 0, balances: {} };
      const verdict = validateAssurance(
        { sender: F.sender, destination: F.destination, asset: 'XLM',
          amount: F.amount, memo: F.memo,
          networkPassphrase: S.Networks.TESTNET,
          expectedNetwork: 'testnet', feeStroops: 100, sequence: '101',
          timebounds: { minTime: 0, maxTime: F.nowMs / 1000 + 300 } },
        { fetchedAtMs: F.nowMs, senderAccount: acct, destAccount: acct },
        { nowMs: F.nowMs });
      // Guard-level honesty: similarity without a key can only warn
      // and require explicit confirmation — it never silently
      // reserves a possible duplicate.
      const guard = new DuplicateGuard(new MemoryGuardStore());
      const keyed = instruction('missing-key-prior');
      guard.reserve(payoutOf(keyed), 'adv');
      const similarNoKey = guard.reserve(
        { ...payoutOf(keyed), idempotencyKey: undefined }, 'adv');
      return { checks: [
        ['instruction without key is not well-formed',
          instructionWellFormed(noKey) === false],
        ['policy DENYs missing-key instruction',
          decision.decision === 'DENY'],
        ['cross-system guard refuses to reserve it',
          reserve.reserved === false && reserve.blocked === true],
        ['assurance is RISKY (NO_IDEMPOTENCY_KEY), never GO',
          verdict.verdict === 'RISKY'
          && verdict.reasonCodes.includes('NO_IDEMPOTENCY_KEY')],
        ['similar payout without key held for confirmation',
          similarNoKey.reserved === false
          && similarNoKey.requiresConfirmation === true],
      ], evidence: { policy: decision.decision,
        verdict: verdict.verdict } };
    }),

  cls('cross-system-inconsistency', 'Cross-system state inconsistency',
    'LOCAL INTEGRATION', () => {
      const ins = instruction('xsys-1');
      const sdpSuccessNoHash = classifySdpOutcome(
        { status: 'SUCCESS', stellar_transaction_id: null });
      const sdpUnknown = classifySdpOutcome({ status: 'WHATEVER' });
      const guard = new CrossSystemIdempotencyGuard();
      const secondTx = guard.classifyObservation(ins,
        { txHash: 'cd'.repeat(32) }, { txHash: F.hash });
      const { rows } = reconcileIndependent([ins],
        [opEvidence(ins), opEvidence(ins,
          { txHash: 'cd'.repeat(32), ledger: 123457 })]);
      const receipt = issueVerifiableReceipt({ instruction: ins,
        reconciliation: { status: 'SETTLED_VERIFIED' },
        ledgerEvidence: opEvidence(ins), issuedAtMs: F.nowMs });
      const receiptAlone = verifyVerifiableReceipt(receipt, null);
      const unknownToDraft = lifecycleTransition('UNKNOWN', 'DRAFT');
      return { checks: [
        ['SDP SUCCESS without tx hash is UNVERIFIED, not settled',
          sdpSuccessNoHash.outcome === 'UNVERIFIED'
          && sdpSuccessNoHash.safeToRetry === false],
        ['unknown SDP status is UNVERIFIED, never blind-retried',
          sdpUnknown.outcome === 'UNVERIFIED'
          && sdpUnknown.safeToRetry === false],
        ['second tx hash for one instruction escalated',
          secondTx.kind === 'duplicate_business_instruction'],
        ['two settled operations for one instruction flagged',
          rows[0].status === 'DUPLICATE_PAYOUT'],
        ['receipt integrity alone never proves settlement',
          receiptAlone.integrity === 'VERIFIED'
          && receiptAlone.settlement === 'UNVERIFIED'],
        ['UNKNOWN cannot transition back to DRAFT/reissue',
          unknownToDraft.ok === false],
      ], evidence: { sdp: sdpSuccessNoHash.outcome,
        reconcile: rows[0].status } };
    }),
];

// Deterministic seeded PRNG (mulberry32): same seed, same cases,
// every run, on every host.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Property: for every generated mutation of amount or destination,
// the mutated instruction fingerprint differs AND settlement evidence
// carrying the mutation is refused against the original reservation.
export function runPropertyLoop({ cases = 500, seed = 0x9e3779b9 } = {}) {
  const rand = mulberry32(seed);
  const ins = instruction('property-1');
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const r = guard.reserve(payoutOf(ins), 'adv-property');
  let rejected = 0;
  for (let i = 0; i < cases; i++) {
    const mutateAmount = rand() < 0.5;
    let mutatedIns; let ev;
    if (mutateAmount) {
      // 1..1,000,000 stroops away from the original, either direction
      // that stays positive; never equal.
      const delta = 1 + Math.floor(rand() * 1000000);
      const stroops = 250000000n + (rand() < 0.5
        ? BigInt(delta) : -BigInt(Math.min(delta, 249999999)));
      const amount = `${stroops / 10000000n}.`
        + `${String(stroops % 10000000n).padStart(7, '0')}`;
      mutatedIns = instruction('property-1', { amount });
      ev = ledgerEvidence({ operations: [{ type: 'payment',
        source: F.sender, to: F.destination, asset_type: 'native',
        amount }] });
    } else {
      let byte = 1 + Math.floor(rand() * 250);
      if (enc(byte) === F.destination) byte = (byte % 250) + 1;
      const destination = enc(byte);
      mutatedIns = instruction('property-1', { destination });
      ev = ledgerEvidence({ operations: [{ type: 'payment',
        source: F.sender, to: destination, asset_type: 'native',
        amount: '25.0000000' }] });
    }
    const settle = guard.markSettledVerified(r.reservationId, ev,
      { nowMs: F.nowMs });
    if (mutatedIns.fingerprint !== ins.fingerprint
        && settle.settled === false) rejected++;
  }
  const untouched = guard.getReservation(r.reservationId).status
    === 'reserved';
  return { label: 'LOCAL INTEGRATION', seed, cases, rejected,
    reservationUntouched: untouched,
    pass: rejected === cases && untouched,
    detail: `${rejected}/${cases} seeded amount/destination mutations `
      + 'rejected (fingerprint differs + settlement refused)' };
}

// Fuzz corpus: malformed field values inside object-shaped inputs to
// the fail-closed verification APIs. A throw is a crash = FAIL; a
// permissive verdict (GO/ALLOW/VERIFIED/reserved/consumed) is FAIL.
export function runFuzzCorpus() {
  const corpus = [undefined, 0, 1, -1, NaN, 'x', '', [], {},
    { amount: {}, destination: 123, sender: [] },
    { paymentId: 1, sender: {}, destination: [], asset: null,
      amount: 5, recoveryActions: 'no', issuedAtMs: 'now' },
    { status: 'VERIFIED', amount: '-5', integrityDigest: 'zz' },
    { kind: 'praesidium-approval', decision: 'APPROVE',
      signature: { algorithm: 'Ed25519', publicKeyHex: 'zz',
        signatureHex: 'zz' } },
    { format: 'stellar-praesidium/verifiable-receipt/v1',
      integrityDigest: '00'.repeat(32), instructed: null },
    { destination: 'G'.repeat(500), amount: '1e9', asset: 42,
      idempotencyKey: 7, network: null },
    { amount: '999999999999999999999999', destination: F.destination,
      asset: 'XLM', idempotencyKey: 'fuzz', sender: F.sender,
      network: 'testnet' },
  ];
  const gate = new ExecutionAuthorizationGate();
  const attempts = [];
  for (const bad of corpus) {
    attempts.push(
      ['verifyReceipt', () => verifyReceipt(bad).ok === false],
      ['evaluatePolicy', () => evaluatePolicy(bad, bad).decision === 'DENY'],
      ['gate.consume', () => gate.consume(bad, bad).consumed === false],
      ['reserveInstruction', () => new CrossSystemIdempotencyGuard()
        .reserveInstruction(bad).reserved === false],
      ['verifyApproval', () => verifyApproval(bad).ok === false],
      ['verifyVerifiableReceipt', () => {
        const v = verifyVerifiableReceipt(bad);
        return v.integrity === 'INVALID' && v.settlement === 'UNVERIFIED';
      }],
      ['validateAssurance', () => validateAssurance(
        bad && typeof bad === 'object' ? bad : {}, {},
        { nowMs: F.nowMs }).verdict !== 'GO'],
    );
  }
  let crashes = 0; let permissive = 0;
  for (const [, fn] of attempts) {
    try { if (!fn()) permissive++; } catch { crashes++; }
  }
  return { label: 'LOCAL INTEGRATION', corpusSize: corpus.length,
    attempts: attempts.length, crashes, permissive,
    pass: crashes === 0 && permissive === 0,
    detail: `${attempts.length} malformed-input attempts over `
      + `${corpus.length} corpus entries: ${crashes} crashes, `
      + `${permissive} permissive verdicts` };
}

export async function runAdversarial({ propertyCases = 500 } = {}) {
  const classes = [];
  for (const c of ADVERSARIAL_CLASSES) {
    try {
      const { checks, evidence } = await c.run();
      const failed = checks.filter(([, ok]) => !ok).map(([n]) => n);
      classes.push({ id: c.id, name: c.name, label: c.label,
        result: failed.length === 0 && checks.length > 0
          ? 'PASS' : 'FAIL',
        checks: checks.map(([name, ok]) => ({ name, pass: !!ok })),
        ...(failed.length ? { failedChecks: failed } : {}),
        evidence: evidence ?? {} });
    } catch (e) {
      classes.push({ id: c.id, name: c.name, label: c.label,
        result: 'FAIL', checks: [],
        failedChecks: [`harness error: ${e.message}`], evidence: {} });
    }
  }
  const property = runPropertyLoop({ cases: propertyCases });
  const fuzz = runFuzzCorpus();
  const passed = classes.filter(c => c.result === 'PASS').length;
  return { kind: 'stellar-praesidium/adversarial-exceptional/v1',
    label: 'LOCAL INTEGRATION/SIMULATION (real production engines on '
      + 'this host; fixture Horizon evidence where labelled SIMULATION; '
      + 'nothing signed, submitted, or settled; no testnet/production '
      + 'claim)',
    ok: passed === classes.length && property.pass && fuzz.pass,
    classes, property, fuzz,
    summary: { classesPassed: passed, classesTotal: classes.length,
      propertyPass: property.pass, fuzzPass: fuzz.pass },
    pilot: 0, independentReviewer: 0 };
}

export function writeAdversarialReport(report,
  path = 'docs/ADVERSARIAL-TEST-REPORT.json') {
  writeFileSync(path, JSON.stringify(report, null, 2) + '\n');
  return path;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  runAdversarial().then(report => {
    const writeIdx = args.indexOf('--write');
    let written = null;
    if (writeIdx !== -1) {
      const path = args[writeIdx + 1]
        && !args[writeIdx + 1].startsWith('--')
        ? args[writeIdx + 1] : 'docs/ADVERSARIAL-TEST-REPORT.json';
      written = writeAdversarialReport(report, path);
    }
    if (args.includes('--json')) {
      console.log(JSON.stringify(
        written ? { ...report, writtenTo: written } : report, null, 2));
    } else {
      console.log('Stellar Praesidium adversarial exceptional harness');
      console.log(report.label);
      for (const c of report.classes)
        console.log(`${c.result.padEnd(4)} ${c.id.padEnd(28)} `
          + `(${c.label}) ${c.name} — ${c.checks.length} checks`
          + (c.failedChecks ? ` FAILED: ${c.failedChecks.join('; ')}` : ''));
      console.log(`${report.property.pass ? 'PASS' : 'FAIL'} `
        + `property-loop                (${report.property.label}) `
        + report.property.detail);
      console.log(`${report.fuzz.pass ? 'PASS' : 'FAIL'} `
        + `fuzz-corpus                  (${report.fuzz.label}) `
        + report.fuzz.detail);
      console.log(`Summary: ${report.summary.classesPassed}/`
        + `${report.summary.classesTotal} classes PASS; `
        + 'pilot 0, independent reviewer 0, not production-ready.');
      if (written) console.log(`Report written to ${written}`);
    }
    if (!report.ok) process.exit(1);
  }).catch(e => { console.error(`FAIL adversarial harness: ${e.message}`);
    process.exit(1); });
}

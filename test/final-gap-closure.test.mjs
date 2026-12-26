import test from 'node:test'; import assert from 'node:assert/strict';
import { evaluatePolicy, normalizePaymentInstruction } from '../src/ecosystem.mjs';
import { issueApproval, signPolicy, generateOperatorKeyPair, ed25519PublicKeyHex, policyDigestOf } from '../src/operator-auth.mjs';
import { signReceipt, verifySignedReceipt, sealReceipt } from '../src/evidence-receipt.mjs';
import { stroopsExactTop5 } from '../src/top5.mjs';
import { analyzeBatch } from '../src/batch.mjs';

const ins = () => normalizePaymentInstruction({ sender:'GS', destination:'GD', asset:'XLM', amount:'10', network:'testnet', idempotencyKey:'k1' });
test('ecosystem: authenticated approval required rejects caller-asserted', () => {
  const policy = { version:'v1', requiredApprovals:1, requireAuthenticatedApprovals:true };
  const i = ins();
  const legacy = evaluatePolicy(policy, i, { approvals:[{approver:'alice', instructionFingerprint:i.fingerprint}] });
  assert.equal(legacy.decision,'DENY');
  const kp = generateOperatorKeyPair();
  const approval = issueApproval({ approverId:'alice', subjectFingerprint:i.fingerprint,
    policyDigest: policyDigestOf(policy), expiresAtMs: Date.now()+60000 }, { privateKey: kp.privateKeyPem });
  const ok = evaluatePolicy(policy, i, { approvals:[approval],
    trustedApprovers:{ alice: kp.publicKeyHex } });
  assert.equal(ok.decision,'ALLOW'); assert.equal(ok.approvalAssurance,'authenticated');
  const forged = evaluatePolicy(policy, i, { approvals:[{...approval, nonce:'x'}],
    trustedApprovers:{ alice: kp.publicKeyHex } });
  assert.equal(forged.decision,'DENY');
});
test('ecosystem: signed policy fail-closed', () => {
  const kp = generateOperatorKeyPair(); const policy={version:'v1'};
  const signed = signPolicy(policy,{signerId:'ops',privateKey:kp.privateKeyPem});
  assert.equal(evaluatePolicy(policy, ins(), { signedPolicy:signed,
    trustedPolicySigners:{ops:kp.publicKeyHex} }).decision,'ALLOW');
  assert.equal(evaluatePolicy(policy, ins(), { signedPolicy:{...signed,policy:{version:'evil'}},
    trustedPolicySigners:{ops:kp.publicKeyHex} }).decision,'DENY');
});
test('exact stroop boundary', () => {
  assert.equal(stroopsExactTop5('922337203685.4775807'), 9223372036854775807n);
  assert.equal(stroopsExactTop5('922337203685.4775808'), null);
  assert.notEqual(stroopsExactTop5('0.0000001'), stroopsExactTop5('0.0000002'));
});
test('batch failure key exact amount', () => {
  const rows=[{id:'1',sender:'GS',destination:'GD',asset:'XLM',amount:'100000000.0000001'}];
  const r=analyzeBatch(rows,[],[],[{destination:'GD',asset:'XLM',amount:'100000000.0000002',class:'op_no_trust'}]);
  assert.notEqual(r.rows[0]?.rootCause,'op_no_trust');
});
const receipt = () => ({ paymentId:'p1',sender:'GS',destination:'GD',asset:'XLM',amount:'1.0000000',memo:'',idempotencyKey:'k',preflightVerdict:'GO',finalGateResult:'READY FOR HUMAN SIGNING',status:'UNKNOWN',operationIndex:null,ledger:null,ledgerVerificationResult:'UNKNOWN',recoveryActions:[],reconciliationResult:'UNKNOWN',issuedAtMs:1000,evidenceFetchedAtMs:1000,evidenceFreshnessMs:1000 });
test('signed receipt: unsigned/fabricated rejected, pinned passes, revoked fails', () => {
  const kp=generateOperatorKeyPair(); const pub=kp.publicKeyHex;
  assert.equal(verifySignedReceipt(sealReceipt(receipt()),{trustedIssuers:{ops:pub}}).result,'FAIL');
  const signed=signReceipt(receipt(),{issuerId:'ops',privateKey:kp.privateKeyPem});
  assert.equal(verifySignedReceipt(signed,{trustedIssuers:{ops:pub},nowMs:2000}).result,'PASS');
  assert.equal(verifySignedReceipt({...signed,amount:'2.0000000'},{trustedIssuers:{ops:pub},nowMs:2000}).result,'FAIL');
  assert.equal(verifySignedReceipt(signed,{trustedIssuers:{ops:{publicKeyHex:pub,revokedAtMs:1500}},nowMs:2000}).result,'FAIL');
  assert.equal(verifySignedReceipt(signed,{}).result,'INCONCLUSIVE');
});

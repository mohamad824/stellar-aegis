import test from 'node:test'; import assert from 'node:assert/strict';
import { payoutDigest, payoutKey, stroopsExact } from '../src/engines/guard.mjs';
import { RecoveryMachine } from '../src/recovery-machine.mjs';
import { fetchTx } from '../src/horizon.mjs';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
test('A4 payoutKey delimiter injection separated', () => {
  assert.notEqual(payoutKey({sender:'a|b',idempotencyKey:'c'}), payoutKey({sender:'a',idempotencyKey:'b|c'}));
});
test('A6 payoutDigest exact stroops at int64 ceiling', () => {
  assert.notEqual(payoutDigest({destination:'G',asset:'XLM',amount:'922337203685.4775807',memo:'m'}),
                  payoutDigest({destination:'G',asset:'XLM',amount:'922337203685.4775806',memo:'m'}));
  assert.equal(stroopsExact('5.0000001'), 50000001n); assert.equal(stroopsExact('1e3'), null);
});
test('D4 recovery snapshot tamper rejected on resume', () => {
  const f = join(mkdtempSync(join(tmpdir(),'aegis-')),'r.json');
  const m = new RecoveryMachine({id:'r1', payout:{destination:'GAAA',amount:'5'}, file:f});
  m.transition('SUBMITTED'); m.transition('UNKNOWN');
  const doc = JSON.parse(readFileSync(f,'utf8'));
  doc.state='REISSUE_ELIGIBLE'; doc.payout={destination:'GEVIL',amount:'5000'};
  writeFileSync(f, JSON.stringify(doc));
  assert.throws(() => RecoveryMachine.resume(f), /does not match audit chain/);
});
test('E4 fetchTx rejects hash path injection before fetch', async () => {
  let called=false;
  await assert.rejects(fetchTx('../../accounts/GAAA', async()=>{called=true;}), /invalid transaction hash/);
  assert.equal(called,false);
});
import * as S from '@stellar/stellar-sdk';
import { buildUnsigned } from '../src/engines/planner.mjs'; import { bindPlanXdr } from '../src/signing-gate.mjs';
test('B4 conditional claimable predicate not bound as unconditional', () => {
  const SRC=S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32,41));
  const DST=S.StrKey.encodeEd25519PublicKey(Buffer.alloc(32,42));
  const cond=new S.Claimant(DST,S.Claimant.predicateBeforeRelativeTime('60'));
  const xdr=buildUnsigned({source:SRC,sequence:'888000',memo:'park',networkPassphrase:S.Networks.PUBLIC,
    operations:[S.Operation.createClaimableBalance({asset:S.Asset.native(),amount:'5',claimants:[cond]})]});
  const plan={memo:'park',networkPassphrase:S.Networks.PUBLIC,steps:[{step:1,action:'sender_parks_claimable_for_missing_account',signer:SRC,sequenceUsed:'888000',xdr,
    payments:[{destination:DST,asset:'XLM',amount:'5',memo:'park',sender:SRC,idempotencyKey:'claim-cond-1'}]}]};
  assert.equal(bindPlanXdr(plan,{}).bound,false);
});

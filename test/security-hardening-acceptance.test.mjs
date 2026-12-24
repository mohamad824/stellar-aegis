import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBatch } from '../src/batch.mjs';
import { receipt } from '../src/aegis.mjs';
import { recoveryPlan, validatePlanSequences } from '../src/engines/planner.mjs';
import { verifySettlement } from '../src/engines/settlement.mjs';

const SRC='GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const DST='GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ';
test('batch unknown/bad-auth never defaults to reissue',()=>{
  const rows=[{id:1,sender:SRC,destination:DST,asset:'XLM',amount:'1',memo:'',idempotencyKey:'a'},
              {id:2,sender:SRC,destination:DST,asset:'XLM',amount:'2',memo:'',idempotencyKey:'b'}];
  const out=analyzeBatch(rows,[{sender:SRC,destination:DST,asset:'XLM',amount:'1',memo:'',successful:false,hash:'f1'},{sender:SRC,destination:DST,asset:'XLM',amount:'2',memo:'',successful:false,hash:'f2'}],[],[
    {destination:DST,asset:'XLM',amount:'1',class:'unknown'},
    {destination:DST,asset:'XLM',amount:'2',class:'op_bad_auth'}]);
  assert.ok(!out.recovery.planGroups.some(g=>g.action==='reissue_payment'));
  assert.equal(out.recovery.planGroups.find(g=>g.action==='manual_review_required').rows,2);
});
test('planner incomplete allowlisted payment manual review, no reissue',()=>{
  const plan=recoveryPlan({hash:'h',source:SRC,memo:'',operations:[
    {index:0,type:'payment',class:'op_no_trust',destination:null,asset:'XLM',amount:'1'}]},
    {sequences:{[SRC]:'100'}});
  assert.ok(plan.steps.some(s=>s.action==='manual_review_required'));
  assert.ok(!plan.steps.some(s=>s.action==='sender_reissues_payments'));
});
test('invalid sequence metadata fail-closed',()=>{
  const plan={steps:[{step:1,signer:SRC,xdr:'x',sequenceUsed:'-1'}]};
  assert.equal(validatePlanSequences(plan,{[SRC]:'-1'}).fresh,false);
  assert.equal(validatePlanSequences(plan,{[SRC]:'oops'}).fresh,false);
});
test('receipt duplicate/omitted evidence not proven; exact stroops',()=>{
  const proof={proven:true,hash:'h',operationIndex:0};
  assert.equal(receipt({expected:[{},{}],evidence:[proof,proof]}).recoveryOutcome,'partially_proven');
  assert.equal(receipt({expected:[{},{}],evidence:[proof]}).recoveryOutcome,'partially_proven');
  assert.equal(receipt({evidence:[{proven:true}]}).recoveryOutcome,'planned_not_proven');
  const payout={sender:SRC,destination:DST,asset:'XLM',amount:'9007199254740993.0000001',memo:''};
  const tx={successful:true,hash:'h',ledger:1,source_account:SRC,memo:''};
  const op={type:'payment',to:DST,asset_type:'native',amount:'9007199254740992.0000001',source_account:SRC};
  assert.equal(verifySettlement(payout,tx,[op]).proven,false);
});

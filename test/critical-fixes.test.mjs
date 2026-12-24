import { test } from 'node:test';
import assert from 'node:assert/strict';
import { receipt } from '../src/aegis.mjs';
import { verifySettlement } from '../src/engines/settlement.mjs';
import { recoveryPlan } from '../src/engines/planner.mjs';

const SRC='GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const DST='GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ';

test('Fix4: plan alone is planned_not_proven; evidence binds hash+operation', () => {
  assert.equal(receipt({}).recoveryOutcome, 'planned_not_proven');
  const payout={sender:SRC,destination:DST,asset:'XLM',amount:'5',memo:'salary'};
  const tx={hash:'deadbeef',successful:true,ledger:999,source_account:SRC,memo:'salary'};
  const ops=[{type:'payment',to:DST,asset_type:'native',amount:'6',source_account:SRC},
             {type:'payment',to:DST,asset_type:'native',amount:'5',source_account:SRC}];
  const proof=verifySettlement(payout,tx,ops);
  assert.equal(proof.proven,true); assert.equal(proof.operationIndex,1); assert.equal(proof.hash,'deadbeef');
  assert.equal(receipt({evidence:[proof]}).recoveryOutcome,'proven');
  assert.equal(receipt({evidence:[proof,{proven:false}]}).recoveryOutcome,'partially_proven');
});

test('Fix2/5 JS: unknown/bad-auth/not-authorized escalate, never reissue', () => {
  for (const cls of ['unknown','op_bad_auth','op_not_authorized','op_src_no_trust']) {
    const diag={hash:'h',memo:'',source:SRC,operations:[{class:cls,type:'payment',destination:DST,asset:'XLM',amount:'1'}]};
    const plan=recoveryPlan(diag,{sequences:{[SRC]:'100'}});
    assert.ok(plan.steps.some(s=>s.action==='manual_review_required'),cls);
    assert.ok(!plan.steps.some(s=>s.action==='sender_reissues_payments'),cls);
  }
});

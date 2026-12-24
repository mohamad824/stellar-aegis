import test from 'node:test'; import assert from 'node:assert';
import { TAGLINE, POSITIONING, MODULES, STAGES, gatePlan, receipt } from '../src/aegis.mjs';
import { DuplicateGuard, MemoryGuardStore } from '../src/engines/guard.mjs';
const SRC='GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const DST='GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ';
test('tagline persis', () => assert.equal(TAGLINE, 'Secure Every Payment. Recover Every Failure.'));
test('alur tertutup 10 tahap', () => assert.deepEqual(STAGES, ['preflight','verdict','repair','reserve','final_gate','monitor','diagnose','recover','reconcile','receipt']));
test('gate: plan tanpa XDR = DRAFT dan reservasi dilepas', () => {
  const guard = new DuplicateGuard(new MemoryGuardStore());
  const plan = { steps: [{ step:1, action:'sender_parks_claimable_for_missing_account', signer: SRC, xdr:null, blocked:'no sequence', payments:[{destination:DST,asset:'XLM',amount:'5',memo:'',sender:SRC,idempotencyKey:'k1'}] }] };
  const r = gatePlan(plan, { guard });
  assert.equal(r.gate.ok, false); assert.match(r.label, /DRAFT/);
  const again = gatePlan(plan, { guard }); assert.equal(again.reserved, 1);
});
test('receipt menyatakan no custody/no keys', () => { const r = receipt({}); assert.equal(r.custody,'none'); assert.match(r.execution,/unsigned/); });

test('struktur Zul: Payment Assurance Infrastructure, empat modul', () => {
  assert.equal(POSITIONING, 'Payment Assurance Infrastructure');
  assert.match(MODULES.validate, /Aegis Validate — GateCheck engine/);
  assert.match(MODULES.execute, /unsigned handoff/);
  assert.match(MODULES.execute, /never self-executes/);
  assert.match(MODULES.recover, /Aegis Recover — SettleBack engine/);
  assert.match(MODULES.verify, /Aegis Verify — cryptographic evidence/);
  const r = receipt({}); assert.equal(r.positioning, POSITIONING);
});

import { validatePlanSequences, recoveryPlan } from '../src/engines/planner.mjs';
import { verifySettlement } from '../src/engines/settlement.mjs';
test('gate JS: XDR tanpa sequence metadata = UNVERIFIED fail-closed', () => {
  const plan = { steps: [{ step:1, signer:SRC, xdr:'AAAA', sequenceUsed:null }] };
  const v = validatePlanSequences(plan, { [SRC]: '100' });
  assert.equal(v.fresh, false); assert.equal(v.stale[0].unverified, true);
});
test('recovery JS: kelas unknown manual review, tidak direissue', () => {
  const diag = { hash:'h', memo:'', source:SRC, operations:[
    { index:0, type:'payment', class:'unknown', destination:DST, asset:'XLM', amount:'1' },
    { index:1, type:'payment', class:'success', destination:DST, asset:'XLM', amount:'2' } ] };
  const plan = recoveryPlan(diag, { sequences:{ [SRC]:'100' } });
  assert.ok(plan.steps.some(s => s.action === 'manual_review_required'));
  const reissue = plan.steps.find(s => s.action === 'sender_reissues_payments');
  assert.equal(reissue.payments.length, 1); // only the healthy payment
});
test('settlement proof JS: hanya tx sukses dengan op cocok', () => {
  const payout = { sender:SRC, destination:DST, asset:'XLM', amount:'5', memo:'salary' };
  const tx = { hash:'abc', successful:true, ledger:1, source_account:SRC, memo:'salary' };
  const ops = [{ type:'payment', to:DST, asset_type:'native', amount:'5.0000000', source_account:SRC }];
  assert.equal(verifySettlement(payout, tx, ops).proven, true);
  assert.equal(verifySettlement(payout, { ...tx, successful:false }, ops).proven, false);
  assert.equal(verifySettlement(payout, tx, [{ ...ops[0], amount:'6.0000000' }]).proven, false);
});

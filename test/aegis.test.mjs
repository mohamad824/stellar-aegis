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

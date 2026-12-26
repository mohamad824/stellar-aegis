import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=(f)=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
test('primary nav is Overview Protect Recover Verify, rest advanced',()=>{
  const d=read('dashboard.html');
  const nav=d.match(/<nav aria-label="Primary">([\s\S]*?)<\/nav>/)[1];
  const primary=nav.split('<details')[0];
  for(const x of ['>Overview<','>Protect<','>Recover<','>Verify<']) assert.ok(primary.includes(x),x);
  for(const x of ['Integrations','Settings','Documentation']) assert.ok(!primary.includes(x),x);
  assert.match(nav,/Advanced details/);
  for(const id of ['id="overview"','id="protect"','id="recovery"','id="verify"']) assert.ok(d.includes(id),id);
});
test('plain language phrases present',()=>{
  const d=read('dashboard.html');
  for(const x of ['Duplicate payment prevented','Payment outcome uncertain','Safe to reconcile','Settlement verified','Operator action required']) assert.ok(d.includes(x),x);
});
test('500 seller scenario and positioning consistent',()=>{
  const pos='Payment assurance infrastructure for marketplace payout operators. It prevents duplicate payouts, safely recovers uncertain payment outcomes, and provides verifiable settlement evidence on Stellar.';
  for(const f of ['README.md','docs/JUDGE-GUIDE.md','index.html']) assert.ok(read(f).includes(pos),f);
  assert.match(read('README.md'),/paying 500 sellers[\s\S]*Without Praesidium[\s\S]*With Praesidium[\s\S]*does not eliminate/);
});

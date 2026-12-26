import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=(p)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('judge surface: README short, detail in TECHNICAL-REFERENCE, five-doc path',()=>{
  const r=read('README.md');
  assert.ok(r.split('\n').length<200,'README must stay short');
  assert.ok(r.includes('docs/TECHNICAL-REFERENCE.md'));
  assert.ok(r.includes('Read only these five'));
  assert.ok(!/PostgreSQL multi-process races/.test(r),'concurrency detail moved out');
  const tech=read('docs/TECHNICAL-REFERENCE.md');
  assert.ok(tech.includes('PostgreSQL multi-process races'),'detail preserved, not deleted');
  const idx=read('docs/INDEX.md');
  assert.ok(idx.indexOf('Read these five')<idx.indexOf('Archive / reference'));
});
test('judge surface: no internal component names',()=>{
  for(const f of ['README.md','index.html','start.html','dashboard.html','compare.html','evidence.html','judge.html','docs/JUDGE-GUIDE.md','docs/INDEX.md']){
    assert.ok(!/GateCheck|SettleBack|Sentinel|Recovery Intelligence|Proof Network/.test(read(f)),f);
  }
});
test('judge surface: interactive differentiation demo labelled simulation',()=>{
  const c=read('compare.html');
  for(const s of ['SIMULATION','SDP alone','Horizon alone','SDP + Praesidium','simnext','aria-live']) assert.ok(c.includes(s),s);
  assert.ok(read('index.html').includes('compare.html'));
});

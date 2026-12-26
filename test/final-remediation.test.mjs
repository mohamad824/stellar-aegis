import test from 'node:test'; import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('execution paths: judge demo JS-only, Rust authoritative spec, no runtime call claimed',()=>{
 const arch=read('ARCHITECTURE.md'), readme=read('README.md');
 assert.match(arch,/Execution paths — exactly what runs where/);
 assert.match(arch,/Judge demo[\s\S]{0,200}\*\*No\*\* — no cargo, no Rust binary/);
 assert.match(arch,/does \*\*not\*\* mean the JavaScript runtime\s+calls Rust/);
 assert.match(readme,/not\s+invoked by the demo/);
 assert.doesNotMatch(read('src/aegis.mjs'),/is the main engine; this JS/);
});
test('homepage hero has exactly two primary CTAs and three named pillars',()=>{
 const html=read('index.html'), hs=html.indexOf('<header class="hero">'), hero=html.slice(hs,html.indexOf('</header>',hs));
 const buttons=[...hero.matchAll(/<button/g)].length;
 assert.equal(buttons,2);
 assert.match(hero,/Try Interactive Demo/); assert.match(hero,/How It Works/);
 for(const p of ['PROTECT','RECOVER','VERIFY']) assert.match(hero,new RegExp(p));
 assert.match(html,/More ways in, when you want them/);
});
test('every npm script classified exactly once in docs/SCRIPTS.md',()=>{
 const scripts=Object.keys(JSON.parse(read('package.json')).scripts);
 const doc=read('docs/SCRIPTS.md');
 for(const s of scripts){
  const n=doc.split('\n- `npm run '+s+'`').length-1;
  assert.equal(n,1,s+' classified '+n+' times');
 }
 for(const g of ['Judge','Developer','Security','Operations']) assert.match(doc,new RegExp('## '+g));
});

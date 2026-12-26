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
test('homepage hero: one headline, one explanation, two CTAs, benefits stated once',()=>{
 const html=read('index.html'), hs=html.indexOf('<header class="hero">'), hero=html.slice(hs,html.indexOf('</header>',hs));
 const buttons=[...hero.matchAll(/<button/g)].length;
 assert.equal(buttons,2);
 assert.match(hero,/Try Interactive Demo/); assert.match(hero,/How It Works/);
 // One headline and exactly one explanation paragraph; the three
 // benefits appear once, inside that paragraph — no tagline, no
 // repeated lede, no benefit cards restating them in the hero.
 assert.equal([...hero.matchAll(/<h1/g)].length,1);
 assert.equal([...hero.matchAll(/class="lede"/g)].length,1);
 assert.doesNotMatch(hero,/class="tag"|Three primary benefits|Stop duplicate payouts|Resolve uncertain payments|Prove settlement/);
 for(const w of ['duplicate','uncertain','settlement'])
  assert.equal([...hero.toLowerCase().matchAll(new RegExp('\\b'+w+'\\b','g'))].length,1,w+' stated once in hero');
 // Pillars are named below the hero, not repeated inside it.
 assert.match(html,/PROTECT → RECOVER → VERIFY/);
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

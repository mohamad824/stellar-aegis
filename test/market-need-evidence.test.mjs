import {test} from 'node:test'; import assert from 'node:assert/strict'; import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('hero lede is exactly one sentence; homepage links checkable market evidence',()=>{
 const html=read('index.html'), lede=html.match(/<p class="lede">([^<]+)<\/p>/)[1];
 assert.equal((lede.match(/[.!?](\s|$)/g)||[]).length,1,'one sentence');
 assert.match(html,/Why this matters — checkable evidence/);
 assert.match(html,/MARKET-NEED-EVIDENCE\.md/);
 assert.match(html,/pilot is still 0/);
 assert.match(html,/<details><summary><b>Demo scenario/);
});
test('market-need evidence: sourced claims with explicit non-claims, no adoption claim',()=>{
 const doc=read('docs/MARKET-NEED-EVIDENCE.md');
 for(const u of ['stellar.org/blog/foundation-news/q3-2025-quarterly-report','ramp.com/blog/accounts-payable','corpay.com/resources/blog/duplicate-payment','stellar-settleback/blob/daily-scan']) assert.ok(doc.includes(u),u);
 assert.match(doc,/Pilot 0/); assert.match(doc,/Does not prove/);
 assert.doesNotMatch(doc,/customers use|adopted by|traction of/i);
});

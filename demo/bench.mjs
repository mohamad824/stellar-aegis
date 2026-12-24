// Benchmark JS side: identical inputs to rust/src/bin/bench.rs + extras.
import { appendEntry, verifyChain } from '../src/chain.mjs';
import { validateAssurance } from '../src/assurance.mjs';
import * as S from '@stellar/stellar-sdk';
function stats(name, samples) { samples.sort((a,b)=>a-b); const n=samples.length, med=samples[n>>1];
  console.log(`${name} median_ms=${med.toFixed(4)} p95_ms=${samples[Math.floor(n*0.95)].toFixed(4)} p99_ms=${samples[Math.floor(n*0.99)].toFixed(4)} throughput_per_s=${Math.round(1000/med)}`); }
let samples=[];
for(let r=0;r<100;r++){const t=performance.now();let c=[];
  for(let i=0;i<1000;i++)c=appendEntry(c,{type:'audit',payload:{n:i},atMs:1766534400000+i});
  samples.push(performance.now()-t);}
stats('js_chain_append_1000',samples);
let chain=[];for(let i=0;i<1000;i++)chain=appendEntry(chain,{type:'audit',payload:{n:i},atMs:1766534400000+i});
samples=[];for(let r=0;r<100;r++){const t=performance.now();verifyChain(chain,{nowMs:1766534401000});samples.push(performance.now()-t);}
stats('js_chain_verify_1000',samples);
const snd=S.Keypair.random().publicKey(),dst=S.Keypair.random().publicKey(),now=1766534400000;
const input={sender:snd,destination:dst,asset:'XLM',amount:'10',memo:'m',networkPassphrase:S.Networks.TESTNET,expectedNetwork:'testnet',feeStroops:100,timebounds:{minTime:0,maxTime:now/1000+300},sequence:'101',idempotencyKey:'k'};
const acct={exists:true,sequence:'100',balanceXlm:'1000',subentryCount:0,balances:{}};
const ev={fetchedAtMs:now,senderAccount:acct,destAccount:acct};
samples=[];for(let r=0;r<50;r++){const t=performance.now();for(let i=0;i<1000;i++)validateAssurance(input,ev,{nowMs:now});samples.push(performance.now()-t);}
stats('js_validate_assurance_1000',samples);

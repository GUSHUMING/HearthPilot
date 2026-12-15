// Select using development matches only, then verify PyTorch / JS agreement.
import {readFileSync,writeFileSync,copyFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {simVersion} from '../src/sim-version.mjs';
import {loadNet} from '../src/selfplay-net.mjs';

const [out,...paths]=process.argv.slice(2);
const read=p=>JSON.parse(readFileSync(p));
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const reports=paths.map(read),baseline=reports[0],sim=simVersion();
assert.equal(baseline.path,'base');
assert.ok(baseline.offset>0);
const choices={},candidates={};
for(const r of reports){
 assert.equal(r.sim,sim);assert.equal(r.games,baseline.games);assert.equal(r.offset,baseline.offset);
 for(const [key,stats] of Object.entries(r.scores)){
  const {wins,draws,losses}=stats;
  const fixtures=x=>x.results.filter(y=>y.key===key).map(y=>[y.other,y.seed,y.record.length]).sort();
  assert.equal(wins+draws+losses,r.games*10);
  assert.deepEqual(fixtures(r),fixtures(baseline));
  (candidates[key]??=[]).push({path:r.path,wins,draws,losses,score:wins+.5*draws,isolated:stats.isolatedPrepCoin??0});
 }
}
for(const [key,results] of Object.entries(candidates)){
 const rank=results.slice(1).sort((a,b)=>b.score-a.score||a.isolated-b.isolated);
 const best=rank[0],p=join(best.path,key);
 const js=p+'.json',pt=p+'.pt',checks=read(p+'.checks.json'),net=loadNet(js);
 assert.equal(net.sim,sim);assert.equal(net.decks[0],key);
 assert.equal(checks.length,20);
 let maxLogit=0,maxValue=0,maxScaled=0;
 for(const {obs,acts,logits,value} of checks){
  const got=net.forward(obs,acts);
  assert.equal(got.logits.length,logits.length);
  assert.equal(got.logits.indexOf(Math.max(...got.logits)),logits.indexOf(Math.max(...logits)));
  maxValue=Math.max(maxValue,Math.abs(got.value-value));
  logits.forEach((x,i)=>{
   const error=Math.abs(got.logits[i]-x);
   maxLogit=Math.max(maxLogit,error);maxScaled=Math.max(maxScaled,error/(1+Math.abs(x)));
  });
 }
 console.log(key,best,results[0].score,{maxValue,maxLogit,maxScaled});
 assert.ok(maxValue<1e-5&&maxLogit<1e-4&&maxScaled<1e-5);
 choices[key]={...best,maxLogit,maxScaled,maxValue,checks:checks.length,pt:hash(pt),json:hash(js)};
}
assert.equal(Object.keys(choices).length,4);
mkdirSync(out,{recursive:true});
mkdirSync(join(out,'models'));
for(const [key,{path}] of Object.entries(choices)){
 for(const ext of ['.json','.pt','.checks.json'])copyFileSync(join(path,key+ext),join(out,'models',key+ext));
 copyFileSync(join('decks',key,'list.json'),join(out,key+'.list.json'));
}
writeFileSync(join(out,'selection.json'),JSON.stringify({sim,choices,candidates},null,2));

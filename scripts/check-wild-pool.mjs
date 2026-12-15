// node scripts/check-wild-pool.mjs runtime/wild-upgrade/e427 [games-per-pair]
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {loadList,newGame,winner} from '../src/selfplay.mjs';
import {apply,moves} from '../src/sim.mjs';
import {loadNet} from '../src/selfplay-net.mjs';
import {simVersion} from '../src/sim-version.mjs';

const dir=workerData?.dir??process.argv[2];
const read=file=>readFileSync(join(dir,file));
const {models,history}=JSON.parse(read('training.json'));
const keys=Object.keys(models),sim=simVersion();
const digest=b=>createHash('sha256').update(b).digest('hex');
const load=key=>loadNet(join(dir,'models',key+'.json'));
if(isMainThread){
 const games=Number(process.argv[3]??20);
 assert.ok(Number.isInteger(games)&&games>0&&games%2===0);
 assert.equal(history.at(-1).sim,sim);
 const hashes=new Set(),pairs=[];
 let maxError=0,maxScaledError=0,maxValueError=0,samples=0;
 for(const [i,key] of keys.entries()){
  const net=load(key),file=read('models/'+key+'.json');
  assert.equal(digest(file),models[key].sha256);
  hashes.add(digest(JSON.stringify(JSON.parse(file).tensors)));
  assert.equal(net.decks[0],key);assert.equal(net.sim,sim);
  const checks=JSON.parse(read('checks/'+key+'.json'));
  assert.equal(checks.length,12);
  for(const {obs,acts,logits,value} of checks){
   const out=net.forward(obs,acts);
   assert.equal(out.logits.length,logits.length);
   maxError=Math.max(maxError,Math.abs(value-out.value),...logits.map((v,j)=>Math.abs(v-out.logits[j])));
   maxValueError=Math.max(maxValueError,Math.abs(value-out.value));
   maxScaledError=Math.max(maxScaledError,...logits.map((v,j)=>Math.abs(v-out.logits[j])/(1+Math.abs(v))));
   assert.equal(out.logits.indexOf(Math.max(...out.logits)),logits.indexOf(Math.max(...logits)));
   samples++;
  }
  for(const other of keys.slice(0,i))pairs.push({a:key,b:other,seed:42700000+pairs.length*games});
 }
 assert.equal(hashes.size,keys.length);assert.ok(maxError<1e-4&&maxValueError<1e-6&&maxScaledError<2e-6);
 console.log({samples,maxError,maxScaledError,maxValueError,policies:keys.length});
 const results=(await Promise.all(Array.from({length:4},(_,i)=>new Promise((resolve,reject)=>{
  const w=new Worker(new URL(import.meta.url),{workerData:{dir,games,pairs:pairs.filter((_,j)=>j%4===i)}});
  w.once('message',resolve);w.once('error',reject);
  w.once('exit',code=>{if(code)reject(Error('worker exit '+code))});
 })))).flat();
 const scores=Object.fromEntries(keys.map(k=>[k,{wins:0,draws:0,losses:0}]));
 for(const {a,b,w,d,l} of results){
  scores[a].wins+=w;scores[a].draws+=d;scores[a].losses+=l;
  scores[b].wins+=l;scores[b].draws+=d;scores[b].losses+=w;
 }
 for(const {wins,losses,draws} of Object.values(scores))assert.equal(wins+losses+draws,games*(keys.length-1));
 writeFileSync(join(dir,'crossplay.json'),JSON.stringify({sim,samples,maxError,maxScaledError,maxValueError,gamesPerPair:games,scores,results},null,2));
 console.table(scores);
}else{
 const nets=Object.fromEntries(keys.map(k=>[k,load(k)]));
 const lists=Object.fromEntries(keys.map(k=>[k,loadList(k)]));
 const results=workerData.pairs.map(({a,b,seed})=>{
  let w=0,d=0,l=0;
  for(let g=0;g<workerData.games;g++){
   const seats=g%2?[a,b]:[b,a];
   if(lists[seats[0]].cards.JAIL_504&&!lists[seats[1]].cards.JAIL_504)seats.reverse();
   let s=newGame({lists:seats.map(k=>lists[k]),seed:seed+g});
   for(let i=0;i<1500&&winner(s)==null;i++){
    const {steps,value}=nets[seats[s.seat]].rank(s,moves(s));
    assert.ok(steps.length&&Number.isFinite(value)&&steps.every(x=>Number.isFinite(x.p)),a+' '+b+' '+g);
    s=apply(s,steps[0].move).s;
   }
   const win=winner(s);
   assert.ok([0,1,'draw'].includes(win));
   if(win==='draw')d++;else if(seats[win]===a)w++;else l++;
  }
  return {a,b,seed,w,d,l};
 });
 parentPort.postMessage(results);
}

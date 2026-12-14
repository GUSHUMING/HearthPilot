import {Worker, isMainThread, workerData,parentPort} from 'node:worker_threads';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {match} from '../src/selfplay-match.mjs';
import {loadList} from '../src/selfplay.mjs';
import {loadNet} from '../src/selfplay-net.mjs';
import {simVersion} from '../src/sim-version.mjs';

// One file per model. Compare only identical seed ranges, simulator and opponent hashes.
// Optional final argument: warlock-discard uses the same opponents but the latest priest.
const profile=isMainThread?(process.argv[6]??'priest-shadow'):workerData.profile;
assert.ok(['priest-shadow','warlock-discard'].includes(profile));
const opponents=[
 ['priest-shadow',profile==='warlock-discard'?'priest-shadow-0.2.0+E414':'priest-shadow-0.2.0+E389'],
 ['warrior-control','warrior-control-0.2.0+E389'],
 ['warrior-pirate','warrior-pirate-0.1.0+E404'],
 ['warrior-pirate-rage','warrior-pirate-rage-0.1.0+E406'],
 ['warrior-pirate-holdout','warrior-pirate-0.1.0+E380'],
 ['warlock-discard','warlock-discard-v5']
];
const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
if(isMainThread){
  const [model,out,n='150',start='41410001']=process.argv.slice(2);
  const games=Number(n), seed=Number(start);
  assert.ok(model&&out&&Number.isSafeInteger(games)&&games>0&&games<=10000&&Number.isSafeInteger(seed));
  const sim=simVersion(),hash=sha(model);
  const trials=await Promise.all(opponents.map(([deck,enemy])=>new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:{profile,model,deck,enemy,games,seed,sim,hash}});
    worker.once('message',t=>{
      console.log(deck,t.orders.map(o=>o.wins));
      resolve(t);
    });
    worker.once('error',reject);
    worker.once('exit',code=>{if(code)reject(Error('worker exit '+code))});
  })));
  writeFileSync(out,JSON.stringify({model,hash,sim,seed,gamesPerSeat:games,trials},null,2),{flag:'wx'});
}else{
  const {model,deck,enemy,games,seed,sim,hash}=workerData;
  const path='models/selfplay/'+enemy+'.json';
  assert.equal(simVersion(),sim);
  assert.equal(sha(model),hash);
  const a=loadNet(model),b=loadNet(path),orders=[];
  assert.equal(a.decks[0],profile);
  assert.equal(b.decks[0],deck.replace(/-holdout$/,''));
  const lists=[loadList(profile),loadList(deck)];
  for(const start of [seed,seed+10000])for(const seat of [0,1]){
    const nets=seat?[b,a]:[a,b],pair=seat?[lists[1],lists[0]]:lists;
    let results='';
    for(let i=0;i<games;i++){
      const {tally,cut}=match(nets,pair,{games:1,seed:start+i});
      assert.equal(cut,0);
      results+=tally[seat*2]?'W':tally[1]?'D':'L';
    }
    orders.push({seat,seed:start,results,wins:results.split('W').length-1,draws:results.split('D').length-1});
  }
  parentPort.postMessage({deck,enemy,hash:sha(path),orders});
}

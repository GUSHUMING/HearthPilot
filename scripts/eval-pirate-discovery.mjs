// Run once per model. Both models must use the same simulator, opponents, seeds and seat counts.
// node scripts/eval-pirate-discovery.mjs <model.json> <result.json> [gamesPerSeat=200] [seed=40610001]
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {match} from '../src/selfplay-match.mjs';
import {loadList} from '../src/selfplay.mjs';
import {loadNet} from '../src/selfplay-net.mjs';
import {simVersion} from '../src/sim-version.mjs';
import {piratePool} from '../src/pirate-warrior.mjs';

const opponents=['priest-shadow-0.2.0+E389','warrior-control-0.2.0+E389',
  'warrior-pirate-0.1.0+E404','warlock-discard-v5','warrior-pirate-rage-0.1.0+E405'];
const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
if(isMainThread){
  const [model,out,n='200',start='40610001']=process.argv.slice(2);
  const games=Number(n),seed=Number(start);
  assert.ok(model&&out&&Number.isSafeInteger(games)&&games>0&&Number.isSafeInteger(seed));
  const sim=simVersion(),hash=sha(model);
  const trials=await Promise.all(opponents.map(enemy=>new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:{model,enemy,games,seed,sim,hash}});
    worker.once('message',t=>{
      console.log(enemy,t.orders.map(o=>o.wins),t.choices,Object.keys(t.picks).length);
      resolve(t);
    });
    worker.once('error',reject);
    worker.once('exit',code=>{if(code)reject(Error('worker exit '+code))});
  })));
  writeFileSync(out,JSON.stringify({model,hash,sim,seed,gamesPerSeat:games,piratePool,trials},null,2));
}else{
  const {model,enemy,games,seed,sim,hash}=workerData;
  const path='models/selfplay/'+enemy+'.json';
  assert.equal(simVersion(),sim);
  assert.equal(sha(model),hash);
  const a=loadNet(model),b=loadNet(path),orders=[],picks={},offers={},generated={},combos=new Set();
  assert.equal(a.decks[0],'warrior-pirate-rage');
  let choices=0,recruits=0;
  for(const seat of [0,1]){
    const nets=seat?[b,a]:[a,b];
    const {tally,cut}=match(nets,nets.map(net=>loadList(net.decks[0])),{games,seed,
      onStep(_,s,legal,move,{s:after}){
        if(s.seat!==seat)return;
        if(move.kind==='play'&&s.hand.find(c=>c.id===move.id)?.raw.cardId==='DRG_024'){
          const id=after.hand.find(c=>!s.hand.some(x=>x.id===c.id))?.raw.cardId;
          if(id)generated[id]=(generated[id]??0)+1;
        }
        if(move.kind!=='choose'||!['hookPirate','recruitPirate'].includes(s.choice?.kind))return;
        const options=s.choice.options;
        assert.equal(new Set(options).size,3);
        assert.ok(options.includes(move.id));
        choices++;
        if(s.choice.kind==='recruitPirate')recruits++;
        combos.add([...options].sort().join(','));
        for(const id of options)offers[id]=(offers[id]??0)+1;
        picks[move.id]=(picks[move.id]??0)+1;
      }});
    assert.equal(cut,0);
    orders.push({seat,wins:tally[seat*2],draws:tally[1],losses:tally[2-seat*2],cut});
  }
  parentPort.postMessage({enemy,hash:sha(path),trained:[a.sim,b.sim],orders,choices,recruits,
    combinations:combos.size,offers,picks,generated});
}

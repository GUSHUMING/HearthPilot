// Demonstrations and held-out activation tests share the legal-action path.
// Copy this file beside boar_clone.py in a frozen training tree before running.
import {openSync,closeSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {newGame,loadList,playout,rushPolicy} from '../src/selfplay.mjs';
import {boarProbe} from '../src/boarlock-probe.mjs';
import {vocabulary,encode,obsSize,actSize} from '../src/selfplay-encode.mjs';
import {loadNet} from '../src/selfplay-net.mjs';
import {simVersion} from '../src/sim-version.mjs';

const names=['warlock-boar','warrior-control','priest-shadow'];
const lists=names.map(loadList),v=vocabulary(lists,undefined,{warrior:true,extra:true});
const meta={decks:names,obs:obsSize(v),act:actSize(v),names:v.names,extra:true,warrior:true,sim:simVersion()};

// A single 15/3 swing chain cannot beat 45+ effective health. Save a fresh
// N'Zoth for another wave and refresh the Sword after it runs out.
export function sustained(s,legal){
  const prior=boarProbe(s,legal);
  if(s.choice||s.weapon||prior.kind!=='end'||!s.grave.some(b=>b.cardId==='UNG_830'))return prior;
  const use=id=>legal.find(m=>m.kind==='use'&&m.targetId===id);
  return use('BE_017t5')??(s.me.some(b=>b.cardId==='GVG_076')?use('BE_017t4'):null)??prior;
}

export function deal(seed,seat,opponent,{net=null,record=false,renew=false,opposing=null}={}){
  const foe=loadList(opponent),listsHere=seat?[foe,lists[0]]:[lists[0],foe];
  const rival=rushPolicy(seed),rows=[];
  let equip=false,swing=false,turn=null;
  const {winner,steps}=playout(newGame({lists:listsHere,seed}),(s,legal)=>{
    if(s.seat!==seat)return opposing?opposing.rank(s,legal).steps[0].move:rival(s,legal);
    const move=net?net.rank(s,legal).steps[0].move:(renew?sustained:boarProbe)(s,legal);
    if(!legal.includes(move))throw Error('policy chose an illegal action');
    if(s.weapon?.cardId==='SW_075t'){
      equip=true;
      if(move.kind==='attack'&&s.me.find(b=>b.id===move.id)?.type==='HERO'){
        swing=true;
        turn??=Math.ceil(s.turn/2);
      }
    }
    if(record&&legal.length>1){
      const {obs,acts}=encode(s,legal,v);
      const row=new Float32Array(4+obs.length+acts.length*meta.act);
      row.set([acts.length,legal.indexOf(move),s.weapon?.cardId==='SW_075t'?4:1,0]);
      row.set(obs,4);
      for(let i=0;i<acts.length;i++)row.set(acts[i],4+obs.length+i*meta.act);
      rows.push(row);
    }
    return move;
  },{maxSteps:1500});
  const result=winner==null?null:winner==='draw'?0:winner===seat?1:-1;
  for(const row of rows)row[3]=result??0;
  return {equip,swing,turn,result,steps,rows};
}

export function collect(out,n,seed,renew=false){
  const fd=openSync(join(out,'train.f32'),'wx');
  let rows=0,swing=0;
  try{
    for(let i=0;i<n;i++){
      const game=deal(seed+i,i%2,names[1+(i>>1)%2],{record:true,renew});
      if(game.result===null)throw Error('unfinished training game');
      if(game.swing)swing++;
      rows+=game.rows.length;
      writeFileSync(fd,Buffer.concat(game.rows.map(r=>Buffer.from(r.buffer))));
      if((i+1)%200===0)console.log({games:i+1,rows,swing});
    }
  }finally{closeSync(fd)}
  writeFileSync(join(out,'train.json'),JSON.stringify({...meta,rows,swing,games:n,seed,renew}));
}

export function evaluate(model,n,seed,opponents=names.slice(1)){
  const net=['teacher','renew'].includes(model)?null:loadNet(model);
  if(net&&net.sim!==meta.sim)throw Error('sim version mismatch');
  return opponents.map(spec=>{
    const [opponent,path]=spec.split('='),opposing=path?loadNet(path):null;
    if(opposing&&opposing.decks[0]!==opponent)throw Error('rival deck mismatch');
    let equipped=0,connected=0,wins=0,unfinished=0,draws=0;
    const turns=[],seats=[0,0];
    for(let i=0;i<n;i++){
      const g=deal(seed+i,i%2,opponent,{net,renew:model==='renew',opposing});
      if(g.equip)equipped++;
      if(g.swing){connected++;turns.push(g.turn);seats[i%2]++}
      if(g.result===1)wins++;
      if(g.result===0)draws++;
      if(g.result===null)unfinished++;
    }
    return {opponent,rival:path??'rush',trained:opposing?.sim,n,seed,model,sim:meta.sim,equipped,connected,seats,wins,draws,unfinished,
      swingTurn:connected?turns.reduce((a,b)=>a+b,0)/connected:null};
  });
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  const [mode,out,n,seed,...opponents]=process.argv.slice(2);
  if(!Number.isSafeInteger(+n)||+n<=0||!Number.isSafeInteger(+seed))throw Error('expected mode, directory/model, games, seed');
  if(mode==='train')collect(out,+n,+seed,opponents[0]==='renew');
  else if(mode==='eval')console.log(JSON.stringify(evaluate(out,+n,+seed,opponents.length?opponents:undefined),null,2));
  else throw Error('pass train or eval');
}

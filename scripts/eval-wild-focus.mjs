import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {loadList,newGame,winner} from '../src/selfplay.mjs';
import {apply,moves,hero} from '../src/sim.mjs';
import {loadNet} from '../src/selfplay-net.mjs';
import {simVersion} from '../src/sim-version.mjs';
const root='runtime/wild-upgrade/e427',orig=JSON.parse(readFileSync(root+'/crossplay.json'));
export const targets=['miracle','guidance','boar','libram'].map(k=>'wild427-'+k);
const base=k=>loadNet(join(root,'models',k+'.json'));
const [out,path='base',count='40',offset='0',selection='all']=process.argv.slice(2);
const chosen=targets.filter(k=>selection==='all'||selection.split(',').includes(k.slice(8)));
const games=+count;
if(!chosen.length||!Number.isInteger(games)||games<=0||games%2!==0)throw Error('choose decks and an even game count');
if(isMainThread){
 const tasks=chosen.flatMap(key=>orig.results.filter(({a,b})=>key===a||key===b).map(r=>({...r,key})));
 const groups=await Promise.all(Array.from({length:6},(_,i)=>new Promise((resolve,reject)=>{
  const w=new Worker(new URL(import.meta.url),{workerData:tasks.filter((_,j)=>j%6===i),argv:process.argv.slice(2)});
  w.on('message',resolve);w.on('error',reject);w.on('exit',code=>{if(code)reject(Error('exit '+code))});
 })));
 const results=groups.flat(),scores={};
 for(const key of chosen){
  const entries=results.filter(r=>r.key===key);
  scores[key]={};
  for(const r of entries)for(const [name,n] of Object.entries(r.stats))scores[key][name]=(scores[key][name]??0)+n;
  if(path==='base'&&simVersion()===orig.sim&&games===40&&!+offset&&scores[key].wins!==orig.scores[key].wins)throw Error(key+' replay failed');
  console.log(key,JSON.stringify(scores[key]));
 }
 writeFileSync(out,JSON.stringify({sim:simVersion(),path,games,offset:+offset,scores,results},null,2));
}else{
 const nets={},get=k=>nets[k]??=base(k);
 const mine={},load=k=>path==='base'?get(k):mine[k]??=loadNet(join(path,k+'.json'));
 const results=workerData.map(({a,b,key,seed})=>{
  const other=a===key?b:a,foe=get(other),net=load(key),stats={wins:0,draws:0,losses:0},inc=(k,n=1)=>stats[k]=(stats[k]??0)+n;
  let sample=null,record='';
  for(let g=0;g<games;g++){
   const seats=g%2?[a,b]:[b,a];
   if(seats[0]==='wild427-miracle')seats.reverse();
   const seat=seats.indexOf(key),id=seed+g+(+offset);
   let s=newGame({lists:seats.map(loadList),seed:id}),trace=[],flags=new Set(),depth=0,coin=false,prepared=false;
   for(;depth<1500&&winner(s)==null;depth++){
    const legal=moves(s),ours=s.seat===seat,{steps,value}=(ours?net:foe).rank(s,legal);
    if(!steps.length||!Number.isFinite(value)||!Number.isFinite(steps[0].p))throw Error('bad action '+key+' '+id);
    const m=steps[0].move;
    if(ours){
     const c=s.hand.find(c=>c.id===m.id),k=c?.raw.cardId,t=[...s.me,...s.opp].find(x=>x.id===m.targetId);
     if(!sample)trace.push(s.turn+' '+(m.kind==='play'?c.name:m.kind==='choose'?s.choice.kind+' '+m.id:m.kind+' '+(s.me.find(x=>x.id===m.id)?.name??''))+(t?' → '+t.name:''));
     if(m.kind==='play'||m.kind==='power'||m.kind==='trade')coin=false;
     if(m.kind==='play'){
      if(c.type==='SPELL')prepared=k==='EX1_145';
      coin=['GAME_005','CFM_630'].includes(k);
      if(['SW_433','SW_433t3','SW_433t3a','KAR_711','BE_721','TOY_519','JAIL_504','KAR_114','ICC_235','GDB_726','TTN_429','BE_017','UNG_830','BT_020','ICC_820'].includes(k))flags.add(k);
      if(['BT_025','GDB_138','UNG_961','SCH_302'].includes(k)&&t?.side==='opp')inc('buffEnemy');
      if(['GAME_005','EX1_145','CFM_630'].includes(k)&&!legal.some(x=>x.kind==='play'&&x.id!==m.id))inc('isolatedPrepCoin');
     }
     if(m.kind==='end'){
      if(coin&&s.mana>0)inc('coinThenPass');
      if(prepared)inc('prepThenPass');
      coin=false;prepared=false;
      inc('turns');inc('manaLeft',s.mana);
      if(legal.some(x=>x.kind==='attack'&&x.targetId===hero(s,'opp').id))inc('skippedFace');
      if(legal.some(x=>x.kind==='play'))inc('passWithPlay');
      if(legal.some(x=>x.kind==='play'&&s.hand.find(c=>c.id===x.id)?.raw.cardId==='SW_433'))inc('skipQuest');
     }
     if(s.questStep>=2)flags.add('stage2');
     if(s.weapon?.cardId==='SW_075t')flags.add('sword');
     if(s.librams>=3)flags.add('cut3');
     if(s.lostMinions?.some(c=>c.cardId==='BE_017'))flags.add('discardNzoth');
    }
    s=apply(s,m).s;
   }
   const result=winner(s);
   if(result==null)throw Error('unfinished '+key+' '+id);
   const w=result===seat?'wins':result==='draw'?'draws':'losses';
   inc(w);record+=w[0];
   if(!sample&&w==='losses')sample={id,trace};
   for(const k of flags)inc(k);
  }
  return {key,other,seed:seed+(+offset),stats,record,sample};
 });
 parentPort.postMessage(results);
}

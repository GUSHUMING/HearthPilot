// node train/wild-focus.mjs OUTPUT N SEED [policies directory for on-policy rollouts]
import {readFileSync,writeFileSync,openSync,closeSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {Worker,isMainThread,workerData} from 'node:worker_threads';
import {loadList,newGame,winner,rushPolicy} from '../src/selfplay.mjs';
import {apply,moves} from '../src/sim.mjs';
import {loadNet} from '../src/selfplay-net.mjs';
import {simVersion} from '../src/sim-version.mjs';
import {focusEncode,focusDims} from '../src/wild-focus-encode.mjs';
import {refine} from './wild-focus-combo.mjs';
import {demonstrate} from './wild-focus-teacher.mjs';

const [out,n,first,policies]=process.argv.slice(2);
const refined=process.env.WILD_COMBO==='1';
const decks=refined?['boar','miracle']:['libram','boar','miracle','guidance'];
const root='runtime/wild-upgrade/e427';
const keys=Object.keys(JSON.parse(readFileSync(root+'/training.json')).models);
if(isMainThread){
 if(!out||!(+n>0)||!Number.isInteger(+first))throw Error('expected OUTPUT N SEED');
 mkdirSync(out,{recursive:true});
 await Promise.all(decks.map((deck,i)=>new Promise((resolve,reject)=>{
  const w=new Worker(new URL(import.meta.url),{workerData:{deck,start:+first+100000*i},argv:process.argv.slice(2)});
  w.on('error',reject);w.on('exit',code=>code?reject(Error(deck)):resolve());
 })));
}else{
 const {deck,start}=workerData,key='wild427-'+deck;
 const dir=join(out,key);
 mkdirSync(dir);
 const opp=keys.filter(x=>x!==key),nets={},base=k=>nets[k]??=loadNet(join(root,'models',k+'.json'));
 const agent=policies?loadNet(join(policies,key+'.json')):null;
 const v=base(key).vocab,dim=focusDims(v),lists=Object.fromEntries(keys.map(k=>[k,loadList(k)]));
 const fd=openSync(join(dir,'train.f32'),'wx');
 let wins=0,rows=0,draws=0;
 try{
  for(let i=0;i<+n;i++){
   const seed=start+i,foe=opp[Math.floor(i/2)%opp.length],seats=i%2?[key,foe]:[foe,key];
   if(seats[0]==='wild427-miracle')seats.reverse();
   const seat=seats.indexOf(key),random=rushPolicy(seed);
   const game=[],versusNet=!!agent||Math.floor(i/20)%3===0;
   let s=newGame({lists:seats.map(k=>lists[k]),seed}),rng=seed;
   const unit=()=>((rng=Math.imul(rng,1664525)+1013904223|0)>>>0)/4294967296;
   for(let j=0;j<1500&&winner(s)==null;j++){
    const legal=moves(s);
    if(!legal.length)throw Error('empty '+seed);
    if(s.seat!==seat){
     s=apply(s,versusNet?base(foe).rank(s,legal).steps[0].move:random(s,legal)).s;
     continue;
    }
    let m,weight=1;
    if(agent){
     const {steps}=agent.rank(s,legal);
     let z=unit();
     const selected=steps.find(x=>(z-=x.p)<=0)??steps.at(-1);
     m=selected.move;weight=selected.p;
    }else{
     m=(refined?refine:demonstrate)(deck,s,legal);
     if(m.kind==='use'||m.kind==='choose'||m.targetId!=null)weight=1.25;
     if(versusNet)weight*=1.3;
    }
    if(legal.length>1){
     const {obs,acts}=focusEncode(s,legal,v);
     if(obs.length!==dim.obs||acts.some(x=>x.length!==dim.act)||!legal.includes(m))throw Error('invalid row '+seed);
     const row=new Float32Array(4+obs.length+acts.length*dim.act);
     row.set([acts.length,legal.indexOf(m),weight,0]);row.set(obs,4);
     acts.forEach((x,h)=>row.set(x,4+obs.length+h*dim.act));
     game.push(row);
    }
    if(!agent&&i%5===4&&unit()<.25)m=base(key).rank(s,legal).steps[0].move;
    s=apply(s,m).s;
   }
   const w=winner(s);
   if(w==null)throw Error('unfinished '+seed);
   if(w===seat)wins++;if(w==='draw')draws++;
   for(const row of game)row[3]=w===seat?1:w==='draw'?0:-1;
   rows+=game.length;
   writeFileSync(fd,Buffer.concat(game.map(x=>Buffer.from(x.buffer))));
  }
 }finally{closeSync(fd)}
 const meta={key,refined,start,games:+n,wins,draws,rows,...dim,sim:simVersion(),policies:policies??null};
 writeFileSync(join(dir,'train.json'),JSON.stringify(meta));
 console.log(meta);
}

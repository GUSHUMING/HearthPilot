import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {mainDeck} from '../src/game-decks.mjs';
import {cardDb,rawCard,loadList,newGame,playout,randomPolicy,rushPolicy} from '../src/selfplay.mjs';
import {handCard,modelOf} from '../src/sim.mjs';
import {simVersion} from '../src/sim-version.mjs';
import {assembleZilliax,sideboards} from '../src/highlander.mjs';

const target={
 'hsmonk:shadow-priest':'priest-shadow','hsmonk:pirate-warrior':'warrior-pirate',
 'hsmonk:boarlock':'warlock-boar','hsmonk:xl-hl-igneous-warrior':'warrior-highlander',
 'hsmonk:xl-highlander-warlock':'warlock-highlander'
};
const db=new Map(Object.values(cardDb()).map(c=>[c.dbfId,c]));
export function inspect(cards,deckCode){
  const list={deckCode,cards:Object.fromEntries(cards.map(([dbf,n])=>[db.get(dbf)?.id,n]))};
  const missing=[];
  let copies=0,recognized=0;
  for(const [dbf,n] of cards){
    const c=db.get(dbf);
    copies+=n;
    let raw=c&&rawCard(c,1);
    if(c?.id==='TOY_330')raw=assembleZilliax(raw,sideboards(list,cardDb()).modules,cardDb());
    if(raw&&modelOf({game:{},full:true,additive:true,hasWild:true},handCard(raw,true)))recognized+=n;
    else missing.push({id:c?.id??dbf,name:c?.name??'?',n});
  }
  return {copies,recognized,missing};
}
export function checkDeck(name,games=8){
  const list=loadList(name),cards=Object.entries(list.cards).map(([id,n])=>[cardDb()[id].dbfId,n]);
  const result=inspect(cards,list.deckCode);
  let finished=0;
  for(let i=0;i<games;i++){
    const lists=[list,loadList(i%4<2?'priest-shadow':'warrior-control')];
    if(i%2)lists.reverse();
    const seed=9800001+i;
    const match=playout(newGame({lists,seed}),i%8<4?randomPolicy(seed):rushPolicy(seed),{maxSteps:1500});
    if(match.winner!=null)finished++;
  }
  return {...result,finished,games};
}
export function report(snapshot,candidates){
  const byId=new Map(),seen=new Set();
  for(const [id,code,hash,,size] of candidates.lists){
    const parsed=mainDeck(code);
    if(parsed.size!==size)throw Error('wrong size '+hash);
    const row={hash,...inspect(parsed.cards,code)};
    if(!byId.has(id))byId.set(id,[]);
    byId.get(id).push(row);
  }
  const rows=[];
  for(const [source,title,id,hashes,,share,win] of snapshot.entries){
    if(source!=='hsmonk-wild-legend')continue;
    if(seen.has(id)||share!=null&&(!Number.isFinite(share)||share<0))throw Error('invalid row '+id);
    seen.add(id);
    const lists=byId.get(id)??[];
    if(lists.some(l=>!hashes.includes(l.hash)))throw Error('snapshot mismatch '+id);
    const local=target[id],checks=local?checkDeck(local):null;
    rows.push({id,title,share,win,local,checks,lists});
  }
  const sum=filter=>rows.filter(filter).reduce((s,r)=>s+(r.share??0),0);
  const unknown=100-sum(()=>true);
  if(unknown<0||!rows.length)throw Error('invalid snapshot totals');
  return {sim:simVersion(),snapshot:snapshot.snapshot_id,unknown,localShare:sum(r=>r.local),
    recognizedShare:sum(r=>r.checks&&r.checks.missing.length===0&&r.checks.finished===r.checks.games),
    rows:rows.sort((a,b)=>(b.share??0)-(a.share??0))};
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  const [dir='runtime/wild-upgrade/lineC',out='runtime/wild-upgrade/coverage-r3.json',snap='snapshot-2026-12-12.json']=process.argv.slice(2);
  const read=f=>JSON.parse(readFileSync(join(dir,f),'utf8'));
  const r=report(read(snap),read('candidate-decklists.json'));
  writeFileSync(out,JSON.stringify(r,null,2)+'\n');
  console.log(r.sim,r.rows.length,'archetypes,',r.rows.flatMap(x=>x.lists).length,'lists,',r.unknown,'% unknown');
  for(const {local,checks:c,share} of r.rows.filter(x=>x.local))console.log(local,share+'%',c.recognized+'/'+c.copies,'recognized',c.finished+'/'+c.games,'finished');
  console.log('Local',r.localShare+'%, fully recognized and smoke tested',r.recognizedShare+'%. Rule fidelity and pilot strength are not certified.');
}

// Offline only: identify a plausible archetype from publicly played cards.
// Never accepts raw engine entities, labels, future turns or an inferred opponent hand.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {mainDeck} from './game-decks.mjs';
import {cardDb} from './selfplay.mjs';

const canonical=id=>String(id).replace(/^CORE_/,'');
export function wildIndex(candidates,snapshot){
  const db=cardDb(),byDbf=new Map(Object.values(db).map(c=>[c.dbfId,c.id]));
  const rates=new Map(snapshot.entries.filter(r=>r[0]==='hsmonk-wild-legend').map(r=>[r[2],r[5]]));
  return candidates.lists.map(([id,code,hash,hero,size])=>{
    const list=mainDeck(code);
    if(list.size!==size||!rates.has(id)||!db[hero])throw Error('unmatched deck '+hash);
    return {id,hash,heroClass:db[hero].cardClass,size,share:rates.get(id),
      ids:new Set(list.cards.map(([k])=>byDbf.get(k)).filter(Boolean).map(canonical))};
  });
}

export function identify(state,index){
  const {heroClass,publicPlays=[],initialHealth}=state.opponent??{};
  const cards=[...new Set(publicPlays.filter(p=>p.public===true&&p.engineTurn>0&&p.engineTurn<=state.turn&&
    p.cardId&&!p.generated&&!p.createdBy&&p.cardId!=='GAME_005').map(p=>canonical(p.cardId)))];
  const eligible=index.filter(d=>d.heroClass===heroClass&&(initialHealth!==40||d.size===40));
  const best=new Map();
  for(const d of eligible){
    const matched=cards.filter(c=>d.ids.has(c));
    if(!matched.length)continue;
    // Compare a single observed variant, never the union of a whole archetype.
    if((best.get(d.id)?.matched.length??0)<matched.length)
      best.set(d.id,{id:d.id,hash:d.hash,matched,share:d.share});
  }
  const ranked=[...best.values()].sort((a,b)=>b.matched.length-a.matched.length||(b.share??0)-(a.share??0));
  const n=ranked[0]?.matched.length??0;
  // Popularity orders ties for review, never breaks one for training labels.
  const supported=n>=2&&n>=0.6*cards.length&&n>(ranked[1]?.matched.length??0);
  return {label:supported?ranked[0].id:'unknown',observed:cards.length,matched:n,alternatives:ranked.slice(0,3)};
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  const [path,dir='runtime/wild-upgrade/lineC',snap='snapshot-2026-12-12.json']=process.argv.slice(2);
  if(!path)throw Error('usage: node src/wild-opponent.mjs <archived-decisions.jsonl> [snapshot directory] [snapshot name]');
  const read=f=>JSON.parse(readFileSync(dir+'/'+f,'utf8'));
  const index=wildIndex(read('candidate-decklists.json'),read(snap));
  const turns=new Map();
  for(const line of readFileSync(path,'utf8').split(/\r?\n/).filter(Boolean)){
    const {state}=JSON.parse(line);
    if(state?.opponent&&state.turn>0)turns.set(state.turn,identify(state,index));
  }
  console.log(JSON.stringify([...turns].map(([turn,r])=>({turn,...r})),null,2));
}

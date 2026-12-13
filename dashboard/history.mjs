import {createHash} from 'node:crypto';
import {open,readFile,readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

const results=new Set(['Win','Loss','Tie']);
const number=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const iso=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
const text=value=>typeof value==='string'?value.slice(0,140):null;
const priestNames={
  SCH_514:'亡者复生',SW_448:'黑暗主教本尼迪塔斯',DS1_233:'心灵震爆',GVG_009:'暗影投弹手',
  YOD_032:'狂暴邪翼蝠',SW_012:'暗影布缝针',SW_444:'暮光欺诈者',SW_446:'虚触侍从',
  NX2_019:'精神灼烧',WW_331:'奇迹推销员',TOY_381:'纸艺天使',VAC_419:'针灸',
  GDB_310:'虚灵神谕者',BE_221:'古言术：预',BE_223:'古言术：笞',BE_012:'黑暗执事',
};
function cleanSelection(value){
  if(!Array.isArray(value?.keep)||!Array.isArray(value.replace))return null;
  const cards=[...value.keep,...value.replace];
  if(!cards.length||cards.length>8||cards.some(c=>typeof c!=='string'||!c.trim()))return null;
  return {keep:value.keep.map(text),replace:value.replace.map(text)};
}
function cleanMulligan(value){
  const plan=cleanSelection(value?.plan);
  return plan?{plan,receipt:cleanSelection(value.receipt)}:null;
}
function openingChoice(row){
  const {action,state}=row;
  if(action?.type!=='MULLIGAN'||!Array.isArray(action.replace)||!Number.isSafeInteger(action.choiceId)||!Array.isArray(state?.choice?.entities))return null;
  const entities=state.choice.entities;
  const cards=entities.filter(c=>c.name!=='The Coin'&&c.cardId!=='GAME_005'&&!/^\w*_COIN\d*$/i.test(c.cardId??''));
  if(action.replace.some(id=>!cards.some(c=>c.entityId===id)))return null;
  const selection=keep=>{
    const selected={keep:[],replace:[]};
    for(const c of cards)selected[keep(c.entityId)?'keep':'replace'].push(priestNames[c.cardId]??c.name);
    return cleanSelection(selected);
  };
  const plan=selection(id=>!action.replace.includes(id));
  if(!plan)return null;
  return {plan,receipt:null,confirm(result){
    if(result?.choiceId===action.choiceId&&result.complete===true&&Array.isArray(result.kept)&&
       result.kept.every(id=>entities.some(c=>c.entityId===id)))this.receipt=selection(id=>result.kept.includes(id));
  }};
}
export function cleanGame(raw){
  if(!raw||typeof raw.id!=='string'||!raw.id||raw.id.length>160||!results.has(raw.result)||!iso(raw.finishedAt))return null;
  return {id:raw.id,result:raw.result,finishedAt:iso(raw.finishedAt),startedAt:iso(raw.startedAt),
    turn:number(raw.turn),actions:number(raw.actions),modelCalls:number(raw.modelCalls),
    fallbacks:number(raw.fallbacks),opponent:text(raw.opponent),hero:text(raw.hero),model:text(raw.model),
    ...(typeof raw.deck==='string'&&/^[a-z0-9-]{1,64}$/.test(raw.deck)&&raw.deck!=='random'?{deck:raw.deck}:{}),
    ...(typeof raw.deckId==='string'&&/^\d{1,20}$/.test(raw.deckId)?{deckId:raw.deckId,deckName:text(raw.deckName)}:{}),
    environment:raw.environment==='guest'?'guest':'archive',mulligan:cleanMulligan(raw.mulligan)};
}
export function combineGames(...sets){
  const byId=new Map();
  for(const set of sets)for(const row of set){
    const game=cleanGame(row);
    if(!game)continue;
    const known=byId.get(game.id);
    if(!known)byId.set(game.id,game);
    else if(known.result===game.result){
      if(game.mulligan&&(!known.mulligan||(!known.mulligan.receipt&&game.mulligan.receipt)))known.mulligan=game.mulligan;
      if((!known.deckId||!game.deckId||known.deckId===game.deckId)&&(!known.deck||!game.deck||known.deck===game.deck)){
        if(!known.deck&&game.deck)known.deck=game.deck;
        if(!known.deckId&&game.deckId){known.deckId=game.deckId;known.deckName=game.deckName}
      }
    }
  }
  return [...byId.values()].sort((a,b)=>b.finishedAt.localeCompare(a.finishedAt));
}
export function summarize(games){
  const wins=games.filter(g=>g.result==='Win').length;
  const losses=games.filter(g=>g.result==='Loss').length;
  const turns=games.map(g=>g.turn).filter(Number.isFinite);
  return {games:games.length,wins,losses,ties:games.length-wins-losses,
    winRate:games.length?Math.round(wins*1000/games.length)/10:null,
    averageTurns:turns.length?Math.round(turns.reduce((sum,x)=>sum+x,0)*10/turns.length)/10:null};
}
async function readOptional(path){
  try{return await readFile(path,'utf8')}catch(e){if(e.code==='ENOENT')return '';throw e}
}
async function gameIdentity(path,row){
  // CREATE_GAME time plus the first entity records are common to all copies and resumed segments.
  // Hash the header locally; no account or opponent identifiers leave this module.
  let file;
  try{
    file=await open(path,'r');const buffer=Buffer.alloc(8192);
    const {bytesRead}=await file.read(buffer,0,buffer.length,0);
    const header=buffer.toString('utf8',0,bytesRead).split(/\r?\n/).slice(0,12).join('\n');
    if(header.includes('CREATE_GAME'))return 'hs-'+createHash('sha256').update(header).digest('hex').slice(0,32);
  }catch(e){if(e.code!=='ENOENT')throw e}finally{await file?.close()}
  return 'batch-'+createHash('sha256').update(JSON.stringify([row.since,row.finishedAt,row.result,row.gameNumber])).digest('hex').slice(0,32);
}
async function decisionFacts(path){
  const facts={modelCalls:null,fallbacks:null,model:null,hero:null,opponent:null};
  let opening=null;
  let file;
  try{
    file=await open(path,'r');
    const lines=createInterface({input:file.createReadStream({autoClose:false}),crlfDelay:Infinity});
    facts.modelCalls=0;facts.fallbacks=0;
    for await(const line of lines){
      if(!line)continue;
      let row;try{row=JSON.parse(line)}catch{continue}
      opening=openingChoice(row)??opening;
      opening?.confirm(row.state?.mulliganResult);
      if(row.model){facts.modelCalls++;facts.model??=row.model}
      if(row.source==='rule_fallback')facts.fallbacks++;
      facts.hero??=row.state?.me?.heroClass;facts.opponent??=row.state?.opponent?.heroClass;
    }
  }catch(e){if(e.code!=='ENOENT')throw e}finally{await file?.close()}
  return {...facts,mulligan:cleanMulligan(opening)};
}
// Older games can be attributed by an evidence-checked review of that exact
// batch, ordinal and result. Excluded games and the hero class are insufficient.
async function readReviewDecks(dir){
  const decks=new Map();
  let files;try{files=await readdir(dir)}catch(e){if(e.code==='ENOENT')return decks;throw e}
  for(const f of files.filter(f=>/^[\da-f]{64}\.json$/.test(f))){
    let r;try{r=JSON.parse(await readFile(join(dir,f),'utf8'))}catch(e){if(e instanceof SyntaxError||e.code==='ENOENT')continue;throw e}
    if(r?.version!==2||typeof r.deck!=='string'||!Array.isArray(r.results))continue;
    for(const g of r.results){
      if(!Number.isInteger(g?.ordinal)||!results.has(g.result)||!(g.decisions>0))continue;
      const key=[r.batch,g.ordinal,g.result].join('/');
      decks.set(key,!decks.has(key)||decks.get(key)===r.deck?r.deck:null);
    }
  }
  return decks;
}
export function makeArchiveReader(runtime,{metadataOnly=false}={}){
  const cache=new Map();
  let reviewVersion,reviewDecks=new Map();
  return async function archivedGames(){
    const all=[];let entries;
    try{entries=await readdir(runtime,{withFileTypes:true})}catch(e){if(e.code==='ENOENT')return [];throw e}
    if(!metadataOnly){
      const dir=join(runtime,'deck-reviews');
      const version=await stat(dir).then(s=>s.mtimeMs).catch(e=>{if(e.code!=='ENOENT')throw e;return null});
      if(version!==reviewVersion){reviewDecks=await readReviewDecks(dir);reviewVersion=version}
    }
    for(const ent of entries){
      if(!ent.isDirectory()||!/^ranked-\d{4}-/.test(ent.name))continue;
      const dir=join(runtime,ent.name),p=join(dir,'status.json');
      let info;try{info=await stat(p)}catch(e){if(e.code==='ENOENT')continue;throw e}
      let cached=cache.get(dir);
      if(!cached||cached.time!==info.mtimeMs){
        const state=JSON.parse(await readOptional(p)||'{}'),games=[];
        for(const row of state.results??[]){
          if(!results.has(row.result)||!iso(row.finishedAt)||!Number.isSafeInteger(row.ordinal)||row.ordinal<1)continue;
          const stem=join(dir,'game-'+String(row.ordinal).padStart(4,'0'));
          const log=metadataOnly?'':await readOptional(stem+'.log');
          const facts=metadataOnly?{}:await decisionFacts(stem+'-decisions.jsonl');
          const turnMatch=log.match(/对局结束，第\s*(\d+)\s*回合/);
          const actionMatch=[...log.matchAll(/done,\s*(\d+) action\(s\)/g)];
          games.push({id:await gameIdentity(stem+'-Power.log',row),result:row.result,ordinal:row.ordinal,deck:row.deck??state.deck,
            finishedAt:row.finishedAt,startedAt:row.since,deckId:row.deckId,deckName:row.deckName,turn:row.turn??(turnMatch?Number(turnMatch[1]):null),
            actions:actionMatch.length?actionMatch.reduce((s,m)=>s+Number(m[1]),0):null,...facts});
        }
        cached={time:info.mtimeMs,games};cache.set(dir,cached);
      }
      for(const g of cached.games)all.push({...g,deck:g.deck??reviewDecks.get([ent.name,g.ordinal,g.result].join('/'))});
    }
    return combineGames(all);
  };
}

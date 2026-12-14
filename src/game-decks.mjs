import {readFile,readdir,stat,writeFile} from 'node:fs/promises';
import {renameWithRetry} from './rename-retry.mjs';
import {join} from 'node:path';
import {randomInt} from 'node:crypto';

export const gameDeckId=id=>typeof id==='string'&&/^[1-9]\d{0,19}$/.test(id);
export const deckProfiles=new Map([
  ['priest-shadow',{name:'暗牧',hero:'PRIEST',size:30}],
  ['warrior-control',{name:'40 张防战',hero:'WARRIOR',size:40}],
  ['warrior-pirate-rage',{name:'海盗战 2',hero:'WARRIOR',size:30}],
  ['warrior-pirate',{name:'海盗战',hero:'WARRIOR',size:30}],
  ['warlock-discard',{name:'弃牌术',hero:'WARLOCK',size:30}],
]);

// Each contents packet replaces the collection. A subsequent matchmaking
// packet only reports one deck and must never replace the inventory.
export function parseDeckCollection(text){
  let decks=new Map(),snapshot=null,editing=false,name=null,id=null;
  function finishSnapshot(){
    if(snapshot?.size)decks=snapshot;
    snapshot=null;
  }
  for(const line of text.split(/\r?\n/)){
    const s=line.replace(/^[A-Z] [\d:.]+ /,'').trim();
    if(s.endsWith(':')){
      finishSnapshot();name=id=null;
      if(s==='Deck Contents Received:')snapshot=new Map();
      editing=s==='Finished Editing Deck:';
      continue;
    }
    if(!snapshot&&!editing)continue;
    if(s.startsWith('### ')){name=s.slice(4).trim();id=null;continue}
    if(s.startsWith('# Deck ID: ')){id=s.slice(11).trim();continue}
    if(name&&gameDeckId(id)&&/^[A-Za-z0-9+/]{6,}={0,2}$/.test(s)){
      (snapshot??decks).set(id,{id,name,code:s});name=id=null;editing=false;
    }
  }
  finishSnapshot();
  return [...decks.values()];
}

// Read deckstrings as unsigned varints, retaining DBF IDs (hero skins can
// differ between two copies of exactly the same constructed list).
export function mainDeck(code){
  const bytes=Buffer.from(code,'base64');let pos=0;
  function read(){
    let value=0;
    for(let shift=0;shift<35&&pos<bytes.length;shift+=7){
      const byte=bytes[pos++];value+=(byte&127)*2**shift;
      if(byte<128)return value;
    }
    throw Error('套牌代码不完整');
  }
  if(read()!==0||read()!==1)throw Error('套牌代码版本无效');
  const format=read(),heroes=read();
  if(heroes!==1)throw Error('套牌英雄数量无效');
  const hero=read(),cards=[];
  for(const count of [1,2,0]){
    const n=read();if(n>100)throw Error('套牌张数无效');
    for(let i=0;i<n;i++){const dbf=read(),qty=count||read();if(qty<1||qty>100)throw Error('套牌张数无效');cards.push([dbf,qty])}
  }
  return {format,hero,cards,size:cards.reduce((sum,c)=>sum+c[1],0)};
}

export async function latestDeckLog(logRoot){
  let dirs;try{dirs=await readdir(logRoot,{withFileTypes:true})}catch(e){if(e.code==='ENOENT')return null;throw e}
  const files=await Promise.all(dirs.filter(d=>d.isDirectory()).map(async d=>{
    const file=join(logRoot,d.name,'Decks.log');
    try{return {file,info:await stat(file)}}catch(e){if(e.code!=='ENOENT')throw e}
  }));
  return files.filter(Boolean).sort((a,b)=>b.info.mtimeMs-a.info.mtimeMs)[0]??null;
}
export async function matchedDeckId(logRoot,before){
  const after=await latestDeckLog(logRoot);if(!after)return null;
  const bytes=await readFile(after.file);
  const offset=before?.file===after.file&&bytes.length>=before.info.size?before.info.size:0;
  const matches=[...bytes.subarray(offset).toString('utf8').matchAll(/Finding Game With Deck:[^\n]*\n[^\n]*### [^\n]*\n[^\n]*# Deck ID: (\d+)/g)];
  return matches.at(-1)?.[1]??null;
}
export function createDeckCatalog(logRoot,bindingsFile,{readList=readFile}={}){
  let lastKey,previous,definitions;
  async function cardData(){
    const cards=JSON.parse(await readFile(new URL('../data/cards.enUS.json',import.meta.url),'utf8'));
    const byDbf=new Map(cards.map(c=>[c.dbfId,c])),profiles=new Map();
    const key=entries=>JSON.stringify(entries.sort((a,b)=>a[0].localeCompare(b[0])));
    for(const profile of deckProfiles.keys()){
      const base=new URL('../decks/'+profile+'/',import.meta.url);
      // Older VMware installs may lack newer optional decks.
      // Only a missing optional file is tolerated, never a corrupt definition.
      let raw;
      try{raw=await readList(new URL('list.json',base),'utf8')}
      catch(error){if(['warrior-pirate','warrior-pirate-rage','warlock-discard'].includes(profile)&&error.code==='ENOENT')continue;throw error}
      const list=JSON.parse(raw);
      profiles.set(key(Object.entries(list.cards).map(([id,n])=>[id.replace(/^CORE_/,''),n])),profile);
    }
    return {byDbf,profiles,key};
  }
  return async()=>{
    const newest=await latestDeckLog(logRoot);if(!newest)return [];
    const bindings=await readFile(bindingsFile,'utf8').catch(e=>{if(e.code==='ENOENT')return '{}';throw e});
    const key=[newest.file,newest.info.size,newest.info.mtimeMs,bindings].join('|');
    if(key===lastKey)return previous;
    definitions??=cardData();const data=await definitions,refs=JSON.parse(bindings.replace(/^\uFEFF/,''));
    const rows=parseDeckCollection(await readFile(newest.file,'utf8'));
    const decks=rows.flatMap(row=>{
      let decoded;try{decoded=mainDeck(row.code)}catch{return []}
      if(![1,2].includes(decoded.format)||![30,40].includes(decoded.size))return [];
      const list=decoded.cards.map(([dbf,n])=>[(data.byDbf.get(dbf)?.id??String(dbf)).replace(/^CORE_/,''),n]);
      const profile=data.profiles.get(data.key(list));
      if(deckProfiles.get(profile)?.size!==decoded.size)return [];
      const binding=refs[row.id];
      return [{...row,size:decoded.size,hero:data.byDbf.get(decoded.hero)?.cardClass,
        profile,
        binding:binding?.name===row.name&&binding?.code===row.code?binding:null}];
    });
    lastKey=key;previous=decks;return decks;
  };
}

export function chooseGameDeck(decks,selection,draw=randomInt){
  const pool=decks.filter(d=>d.binding);
  if(selection==='random'&&pool.length)return pool[draw(pool.length)];
  const picked=pool.find(d=>d.id===selection);
  if(!picked)throw Error('所选套牌尚未绑定到当前天梯套牌页，或牌表已经变更。');
  return picked;
}

export async function bindSelectedDeck(decks,id,menu,file){
  const deck=decks.find(d=>d.id===id);
  const slot=menu?.selectedSlot;
  if(!deck||!menu.ready||!Number.isInteger(slot)||!menu.tiles?.[slot]||!menu.title||!menu.mode)
    throw Error('请在狂野天梯页选中同一副游戏套牌，再登记。');
  const refs=JSON.parse(await readFile(file,'utf8').catch(e=>{if(e.code==='ENOENT')return '{}';throw e}));
  if(Object.entries(refs).some(([other,r])=>other!==id&&r.title===menu.title&&r.mode===menu.mode))
    throw Error('当前选中的画面已经登记给另一副套牌。');
  refs[id]={name:deck.name,code:deck.code,tile:menu.tiles[slot],title:menu.title,mode:menu.mode};
  await writeFile(file+'.tmp',JSON.stringify(refs));await renameWithRetry(file+'.tmp',file);
}

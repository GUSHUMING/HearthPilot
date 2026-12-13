import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,appendFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseDeckCollection,mainDeck,chooseGameDeck,createDeckCatalog,matchedDeckId,latestDeckLog} from '../src/game-decks.mjs';
import {maskMatch,selectedDeckMatches,selectGameDeck} from '../src/select-game-deck.mjs';
const code='AAEBAZqrBALXzgO79wMOoQSRD7q2A/TxA6P3A633A92kBYWOBsSoBtXBBuTqBuH6B+T6B/yJCAAA';
const packet=(header,rows)=>[header,...rows.flatMap(([id,name])=>['### '+name,'# Deck ID: '+id,code])]
  .map(s=>'I 12:00:00.1234567 '+s).join('\n');
test('collection changes replace old decks; finding a match does not collapse duplicate decklists',()=>{
  const rows=[['10000000001','暗牧 10000000001'],['10000000002','同牌表另一个名字']];
  const text=packet('Deck Contents Received:',[['41','已删除']])+'\n'+packet('Deck Contents Received:',rows)
    +'\n'+packet('Finding Game With Deck:',[rows[0]]);
  assert.deepEqual(parseDeckCollection(text),rows.map(([id,name])=>({id,name,code})));
  assert.equal(mainDeck(code).size,30);
  assert.throws(()=>mainDeck('AA=='));
});
test('saving a rename immediately updates its native ID and leaves the other saved decks available',()=>{
  const rows=[['51','龙战'],['52','同牌表']];
  const initial=packet('Deck Contents Received:',rows);
  const edit=packet('Finished Editing Deck:',[['52','龙战二 52']]);
  const queue=packet('Finding Game With Deck:',[['51','龙战']]);
  assert.deepEqual(parseDeckCollection([initial,queue,edit,queue].join('\n')).map(d=>d.name),['龙战','龙战二 52']);
});
test('fixed and per-game random both use bound native IDs',()=>{
  const decks=[{id:'1',binding:{}},{id:'2',binding:null},{id:'3',binding:{}}];
  assert.equal(chooseGameDeck(decks,'3').id,'3');
  assert.deepEqual([0,1].map(i=>chooseGameDeck(decks,'random',n=>{assert.equal(n,2);return i}).id),['1','3']);
  assert.throws(()=>chooseGameDeck(decks,'2'));assert.throws(()=>chooseGameDeck([],'random'));
});
test('only the exact shadow priest and 40-card warrior are selectable, and only a fresh queue receipt confirms the deck',async t=>{
  const root=await mkdtemp(join(tmpdir(),'lushi-dual-deck-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'session');await mkdir(dir);
  const file=join(dir,'Decks.log'),bindings=join(root,'bindings.json');
  const warrior='AAEBAaPLAwZLoIAD+cIDk9ADl+8EquoGEaIE1AT/B6kVz+cCs/wCpLYDuLkDkuQDm4EE+YwE+owE784EofsFi5QGn54Gh6AGAAA=';
  // A misleading display name or an existing binding cannot authorize another list.
  const other=Buffer.from(code,'base64');other[other.indexOf(0xa1)]=0xa2;
  const rows=[['1','暗牧',code],['2','防战',warrior],['3','防战40',other.toString('base64')]];
  const lines=rows.map(([id,name,c])=>packet('',[[id,name]]).split('\n').slice(1).join('\n').replace(code,c));
  await writeFile(file,['I 12:00:00.0 Deck Contents Received:',...lines].join('\n')+'\n');
  await writeFile(bindings,JSON.stringify(Object.fromEntries(rows.map(([id,name,code])=>[id,{name,code}]))));
  const catalog=createDeckCatalog(root,bindings);
  const legacy=(profile,code)=>createDeckCatalog(root,bindings,{readList:async(url,encoding)=>{
    if(url.pathname.endsWith('/'+profile+'/list.json'))throw Object.assign(Error('missing file'),{code});
    return readFile(url,encoding);
  }});
  assert.deepEqual(await legacy('warrior-pirate','ENOENT')(),await catalog());
  await assert.rejects(legacy('priest-shadow','ENOENT')(),{code:'ENOENT'});
  await assert.rejects(legacy('warrior-pirate','EACCES')(),{code:'EACCES'});
  const pair=await catalog();assert.deepEqual(pair.map(d=>[d.id,d.profile,d.size]),[['1','priest-shadow',30],['2','warrior-control',40]]);
  assert.throws(()=>chooseGameDeck(pair,'3'));
  const before=await latestDeckLog(root);
  await appendFile(file,packet('Finished Editing Deck:',[['1','改名']])+'\n');
  assert.equal(await matchedDeckId(root,before),null);
  assert.equal((await catalog())[0].binding,null);
  await appendFile(file,packet('Finding Game With Deck:',[['2','防战']])+'\n');
  assert.equal(await matchedDeckId(root,before),'2');
  assert.equal(await matchedDeckId(root,await latestDeckLog(root)),null);
});
const a=Buffer.alloc(20,0xf0).toString('base64'),b=Buffer.alloc(20,0x0f).toString('base64');
test('menu selection searches pages and confirms the intended title in the right game mode',async()=>{
  const deck={id:'1',name:'Deck',binding:{title:a,mode:a,tile:a}};
  let page=1,chosen=false;const clicks=[];
  const read=async()=>({ready:true,mode:a,title:chosen?a:b,tiles:Array.from({length:9},(_,i)=>page===0&&i===4?a:b)});
  const click=async(x,y)=>{clicks.push([x,y]);if(x===132)page=0;if(x===339&&y===234)chosen=true};
  await selectGameDeck(deck,{read,click,wait:async()=>{}});
  assert.ok(selectedDeckMatches(await read(),deck.binding));assert.ok(clicks.some(c=>c[0]===132));
  assert.equal(maskMatch(a,b),0);
  await assert.rejects(selectGameDeck(deck,{read:async()=>({...await read(),mode:b}),click}),/狂野/);
  await assert.rejects(selectGameDeck(deck,{read,click,stopping:async()=>true}),/停止/);
  await assert.rejects(selectGameDeck(deck,{read:async()=>({...await read(),title:b}),click:async()=>{},wait:async()=>{}}),/未能确认/);
});

test('an unresponsive known tile retries once without paging and requires fresh evidence before recovery',async()=>{
  const deck={id:'2',name:'test',binding:{title:b,mode:a,tile:b}};
  const menu={ready:true,title:a,selectedSlot:1,tiles:[b,a],mode:a};
  const clicks=[];
  const options={read:async()=>menu,click:async(x,y)=>clicks.push([x,y]),wait:async()=>{}};
  await assert.rejects(selectGameDeck(deck,options),e=>{
    assert.equal(e.code,'DECK_TILE_STUCK');
    assert.equal(e.stillStuck(menu),true);
    for(const change of [{selectedSlot:0},{ready:false},{mode:b},{tiles:[a,b]},{title:b}])
      assert.ok(!e.stillStuck({...menu,...change}));
    return true;
  });
  assert.deepEqual(clicks,[[226,129],[226,129]]);
  let attempts=0;
  await selectGameDeck(deck,{...options,click:async()=>{if(++attempts===2){menu.selectedSlot=0;menu.title=b}}});
  assert.equal(attempts,2);
});

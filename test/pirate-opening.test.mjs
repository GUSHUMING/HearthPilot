import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {cardDb,loadList,rawCard} from '../src/selfplay.mjs';
import {createDeckCatalog,chooseGameDeck,mainDeck} from '../src/game-decks.mjs';
import {deckFor,deckName} from '../src/deck.mjs';
import {candidates} from '../src/power.mjs';
import {constrainActions} from '../src/policy.mjs';
import {prepare} from '../src/choose.mjs';

const cards=cardDb(),list=loadList('warrior-pirate');
const card=(id,i)=>rawCard(cards[id],i+1);
function chooseProfile(t){
  const previous=process.env.JEV_DECK;
  t.after(()=>{if(previous===undefined)delete process.env.JEV_DECK;else process.env.JEV_DECK=previous});
  process.env.JEV_DECK='warrior-pirate';
}
function opening(ids){
  const hand=ids.map(card);
  return {status:'RUNNING',step:'BEGIN_MULLIGAN',turn:0,
    me:{heroClass:'WARRIOR',hand,board:[card('HERO_01',100)]},
    opponent:{heroClass:'PRIEST',board:[card('HERO_09',200)]},
    choice:{id:9,type:'MULLIGAN',entities:hand,min:0,max:4}};
}

test('pirate: catalog recognizes only the trained 30-card list, even when names are swapped',async t=>{
  const root=await mkdtemp(join(tmpdir(),'pirate-opening-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'log'));
  const rows=[['10','防战',list.deckCode],['11','海盗战',loadList('warrior-control').deckCode],
    ['12','海盗战',loadList('warrior-pirate-holdout').deckCode]];
  const entries=rows.flatMap(([id,name,code])=>['### '+name,'# Deck ID: '+id,code]);
  await writeFile(join(root,'log','Decks.log'),['Deck Contents Received:',...entries].join('\n'));
  const bindings=join(root,'bindings.json');
  await writeFile(bindings,JSON.stringify(Object.fromEntries(rows.map(([id,name,code])=>[id,{name,code}]))));
  const decks=await createDeckCatalog(root,bindings)();
  assert.equal(chooseGameDeck(decks,'10').profile,'warrior-pirate');
  assert.equal(chooseGameDeck(decks,'11').profile,'warrior-control');
  assert.throws(()=>chooseGameDeck(decks,'12'));
  assert.deepEqual(Object.fromEntries(mainDeck(list.deckCode).cards),
    Object.fromEntries(Object.entries(list.cards).map(([id,n])=>[cards[id].dbfId,n])));
});

test('pirate: retained one-drop enables both Brigands but only one Cannon or Engineer, Coin and Patches do not',t=>{
  chooseProfile(t);
  for(const [ids,expected] of [
    [['TOY_518','DRG_056','DRG_056'],[]],
    [['CFM_637','DRG_056','GVG_075','CAP_104','GAME_005'],[1,2,3,4]],
    [['YOD_022','YOD_022','GVG_075','GVG_075','GAME_005'],[2,4]],
    [['NX2_050','CAP_104','CAP_104','CFM_637','GAME_005'],[3,4]],
    [['JAIL_421','JAIL_384','CAP_106'],[1,2,3]],
    [['OG_312','DRG_024','CAP_107','CAP_103','GAME_005'],[4]]
  ]){
    const s=opening(ids),menu=constrainActions(s,candidates(null,s));
    assert.deepEqual(menu.map(a=>a.replace),[expected],ids.join(','));
    assert.deepEqual(prepare(s,menu).forced.action.replace,expected);
  }
});

test('pirate: every listed keep is a main-deck card, and the Warrior class fallback stays control',t=>{
  chooseProfile(t);
  const s=opening(['CAP_107','JAIL_384','CFM_637']);
  const {keepOne,keepOneWithOpener,keepAllWithOpener}=deckFor(s).mulligan;
  const names=new Set(Object.keys(list.cards).map(id=>cards[id].name));
  for(const name of [...keepOne,...keepOneWithOpener,...keepAllWithOpener])assert.ok(names.has(name),name);
  delete process.env.JEV_DECK;
  assert.equal(deckName(s),'warrior-control');
});

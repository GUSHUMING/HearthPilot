import test from 'node:test';
import assert from 'node:assert/strict';
import {loadList,newGame,cardDb,rawCard} from '../src/selfplay.mjs';
import {apply,body,drawCards,flip,handCard,hero,moves} from '../src/sim.mjs';
import {vocabulary} from '../src/selfplay-encode.mjs';

const lists=['warrior-highlander','warlock-highlander'].map(loadList);
const raw=(id,i)=>rawCard(cardDb()[id],i);
const hand=(...ids)=>ids.map((id,i)=>handCard(raw(id,500+i),true));
const deck=(...ids)=>ids.map((id,i)=>raw(id,700+i));
function setup(...ids){
  const s=newGame({lists,seed:7});
  s.hand=hand(...ids);s.mana=s.crystals=10;
  return s;
}
function play(s,id,targetId){
  const card=s.hand.find(c=>c.raw.cardId===id);
  const step=moves(s).find(m=>m.kind==='play'&&m.id===card?.id&&m.targetId===targetId);
  assert.ok(step,'expected a legal play for '+id);
  return apply(s,step).s;
}
function active(...ids){
  const t=play(setup('DEEP_020',...ids),'DEEP_020');
  t.mana=10;t.me=t.me.filter(b=>b.type==='HERO');
  return t;
}
const ids=cards=>cards.map(c=>c.raw?.cardId??c.cardId);
const end=s=>apply(s,{kind:'end'}).s;

test('Deepminer checks the initial deck and doubles Boomboss on his side after leaving play',()=>{
  const s=active('WW_372');
  s.them.deck=deck('REV_018','REV_018');
  const t=play(flip(flip(s)),'WW_372');
  const bombs=t.them.deck.filter(c=>c.cardId==='WW_372t');
  assert.equal(bombs.length,6);assert.equal(new Set(bombs.map(c=>c.entityId)).size,6);
  assert.equal(s.them.deck.length,2);
  assert.deepEqual(t.them.deck.map(x=>x.entityId),play(s,'WW_372').them.deck.map(x=>x.entityId));
  const other=flip(t);other.hand=hand('WW_372');other.mana=10;
  assert.equal(play(other,'WW_372').them.deck.filter(c=>c.cardId==='WW_372t').length,3);
  const u=setup('DEEP_020','WW_372');
  hero(u,'me').startedSingleton=false;u.deck=[];
  const v=play(u,'DEEP_020');v.mana=10;
  assert.equal(play(v,'WW_372').them.deck.filter(c=>c.cardId==='WW_372t').length,3);
});

test('T.N.T. chains, never destroys another T.N.T., and triggers deaths but not discard payoffs',()=>{
  const s=setup('SW_075','WW_372t');
  s.deck=deck('WW_372t','WW_372t','EX1_606','EX1_606','EX1_606');
  s.me.push(body(raw('GVG_076',900),'me'));
  s.opp.push(body(raw('CFM_790',901),'opp'));
  const before=s.opp[1].hp;
  drawCards(s,1);
  assert.deepEqual(ids(s.hand),['WW_372t','EX1_606']);
  assert.equal(s.deck.length,0);assert.equal(s.discardCount,0);assert.equal(s.fatigue,0);
  assert.equal(s.grave.at(-1).cardId,'GVG_076');assert.equal(s.opp[1].hp,before-2);
});

test('Astalor adds two cards per Battlecry but only the last form doubles its Manathirst damage',()=>{
  const s=active('RLK_222');
  const t=play(s,'RLK_222',hero(s,'opp').id);
  assert.equal(hero(t,'opp').hp,38);
  assert.deepEqual(ids(t.hand),['RLK_222t1','RLK_222t1']);
  const u=play(t,'RLK_222t1');
  assert.equal(hero(u,'me').armor,5);assert.deepEqual(ids(u.hand),['RLK_222t1','RLK_222t2','RLK_222t2']);
  u.mana=10;
  const v=play(u,'RLK_222t2');
  assert.equal(hero(v,'opp').hp,10);assert.equal(v.faceDealt,30);
  const low=setup('RLK_222');low.crystals=4;
  assert.deepEqual(ids(play(low,'RLK_222').hand),['RLK_222t1']);
  const names=vocabulary(lists).names;
  assert.ok(names.includes(cardDb().RLK_222t1.name)&&names.includes(cardDb().RLK_222t2.name));
});

test('Brann repeats Dredge only after the first choice and rerolls Dirty Rat from the remaining cards',()=>{
  const s=active('TID_714','CFM_790');
  s.deck=deck('REV_018','TSC_908','CFM_790','LOE_011');
  s.them.hand=hand('REV_018','LOE_011','EX1_606');
  const t=play(s,'TID_714');
  const u=apply(t,{kind:'choose',id:703}).s;
  assert.deepEqual(u.choice.options,[700,701,702]);
  const v=apply(u,{kind:'choose',id:702}).s;
  assert.equal(v.choice,null);assert.equal(hero(v,'me').armor,8);
  assert.equal(play(v,'CFM_790').them.hand.length,1);
});

test('Tickatus corrupts only when a higher cost card is played, then destroys the opposing top five',()=>{
  const s=setup('DMF_118','LOE_011','RLK_539');
  const t=play(s,'LOE_011');assert.equal(t.hand[0].raw.cardId,'DMF_118');
  t.mana=10;
  const u=play(t,'RLK_539');assert.equal(u.hand[0].raw.cardId,'DMF_118t');
  assert.equal(u.hand[0].id,s.hand[0].id);
  u.mana=10;
  const v=play(u,'DMF_118t');
  assert.deepEqual(v.them.deck,u.them.deck.slice(5));assert.deepEqual(v.deck,u.deck);
  const w=play(s,'DMF_118');assert.deepEqual(w.deck,s.deck.slice(5));assert.deepEqual(w.them.deck,s.them.deck);
});

test('Hamm eats a minion from the opposing deck before its draw, leaving spells in place',()=>{
  const s=setup('VAC_340');
  s.them.deck=deck('EX1_606','LOE_011','EX1_606');
  const t=end(play(s,'VAC_340'));
  assert.deepEqual(ids(t.deck),['EX1_606']);
  assert.equal(t.opp.at(-1).atk,s.hand[0].atk+2);
  assert.equal(t.opp.at(-1).hp,s.hand[0].hp+2);
});

test('Rin on the opposite side draws, discards and mills for both sides after dying',()=>{
  const s=setup('GDB_142');s.hand[0].cost=0;
  s.opp.push(body(raw('ETC_071',901),'opp'));
  s.them.hand=[];
  s.deck=deck(...Array(5).fill('EX1_606'));s.them.deck=deck(...Array(5).fill('EX1_606'));
  const t=play(s,'GDB_142');
  for(const side of [t,t.them]){
    assert.equal(side.deck.length,1);assert.equal(side.discardCount,2);assert.equal(side.hand.length,0);
  }
  assert.equal(s.deck.length+s.them.deck.length,10);
});

test('E.T.C. reads each list’s encoded band, removes selected cards and offers the remaining two after Brann',()=>{
  const s=active('ETC_080');
  const t=play(s,'ETC_080');
  assert.deepEqual(t.choice.options,['CFM_790','LOOT_516','TID_714']);
  const u=apply(t,{kind:'choose',id:'CFM_790'}).s;
  assert.deepEqual(u.choice.options,['LOOT_516','TID_714']);
  const v=apply(u,{kind:'choose',id:'LOOT_516'}).s;
  assert.equal(v.choice,null);assert.deepEqual(ids(v.hand),['CFM_790','LOOT_516']);
  const w=play(v,'LOOT_516',t.me.at(-1).id);
  assert.deepEqual(ids(w.hand),['CFM_790','ETC_080','ETC_080']);
  const other=flip(s);other.hand=hand('ETC_080');other.mana=10;
  assert.deepEqual(play(other,'ETC_080').choice.options,['BOT_913','BAR_913','GDB_145']);
});

test('Zilliax uses actual modules per deck, twin copies respect board limit and Haywire triggers at turn end',()=>{
  const s=active();
  const fetch=t=>handCard([...t.deck,...t.hand.map(c=>c.raw)].find(c=>c.cardId==='TOY_330'),true);
  const w=setup(),u=flip(w);
  s.hand=[fetch(w)];
  assert.deepEqual([s.hand[0].cost,s.hand[0].atk,s.hand[0].hp],[9,6,5]);
  const t=play(s,'TOY_330');
  assert.equal(t.me.length,4);
  for(const b of t.me.slice(1))assert.ok(b.taunt&&b.ds&&b.lifesteal&&b.rushOnly);
  s.locations=6;
  assert.equal(play(s,'TOY_330').me.length,2);
  u.hand=[fetch(u)];u.mana=10;
  assert.deepEqual([u.hand[0].cost,u.hand[0].atk,u.hand[0].hp],[7,7,6]);
  assert.equal(hero(end(play(u,'TOY_330')),'opp').hp,37);
});

test('Unleash the Crocolisks grants armor and summons opposing beasts only where space exists',()=>{
  const s=setup('TIME_873');s.them.locations=6;
  const t=play(s,'TIME_873');
  assert.equal(hero(t,'me').armor,10);assert.equal(t.opp.length,2);
  assert.equal(t.opp.at(-1).cardId,'TIME_873t');
});

test('Sleep Under the Stars allows repeat picks, caps refresh and resolves all three choices',()=>{
  let s=play(setup('VAC_907'),'VAC_907');
  s.mana=9;
  for(const id of ['VAC_907t3','VAC_907t2','VAC_907t2']){
    assert.ok(moves(s).some(m=>m.id===id));
    s=apply(s,{kind:'choose',id}).s;
  }
  assert.equal(s.choice,null);assert.equal(s.mana,10);assert.equal(hero(s,'me').armor,10);
  s=play(setup('VAC_907'),'VAC_907');
  for(let i=0;i<3;i++)s=apply(s,{kind:'choose',id:'VAC_907t1'}).s;
  assert.equal(s.hand.length,6);
});

test('Void Contract destroys the larger half of each deck without fatigue',()=>{
  const s=setup('TRL_246');
  s.deck=deck('EX1_606','LOE_011','REV_018');s.them.deck=deck('CFM_790');
  const t=play(s,'TRL_246');
  assert.equal(t.deck.length,1);assert.equal(t.them.deck.length,0);assert.equal(t.them.fatigue,0);
  assert.equal(t.cardEvents,s.cardEvents+4);
});

test('Demonic Project replaces one minion from each hand, never a spell or the parent state',()=>{
  const s=setup('BOT_913','EX1_606','REV_018');s.them.hand=hand('EX1_606','CFM_790');
  const t=play(s,'BOT_913');
  for(const side of [t,t.them]){
    assert.equal(side.hand[0].raw.cardId,'EX1_606');
    assert.ok(side.hand[1].raw.races.some(x=>x==='DEMON'||x==='ALL'));
  }
  assert.equal(s.them.hand[1].raw.cardId,'CFM_790');
});

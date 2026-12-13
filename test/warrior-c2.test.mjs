import test from 'node:test';
import assert from 'node:assert/strict';
import {moves,apply,hero,handCard,costOf} from '../src/sim.mjs';
import {newGame,cardDb,rawCard} from '../src/selfplay.mjs';

// decks/warrior, card layer c2 (2026-12-11): Bladestorm, Man the Cannons, Aftershocks, Sanitize (and
// its Forge), Shield Shatter, Brawl and The Ceaseless Expanse. Every number below is read from the
// printed card; the spec is runtime/warrior-control-spec.md (§6.10/6.13/6.14/6.15/6.17/6.22/6.23).
const DB=cardDb();
const LIST={hero:'HERO_01',power:'HERO_01bp',cards:{}};
const C=(id,entityId)=>rawCard(DB[id],entityId);
const H=(id,entityId)=>handCard(C(id,entityId),true);
const table=({hand=[],deck=[],mana=10,seed=7,lists=[LIST,LIST]}={})=>{
  const s=newGame({lists,seed});
  return {...s,mana,crystals:mana,hand,deck,them:{...s.them,hand:[],deck:[]}};
};
const live=s=>({...s,game:null});
const step=(s,m)=>apply(s,m);
const play=(s,id,targetId)=>step(s,{kind:'play',id,...(targetId!=null?{targetId}:{})}).s;
const filler=(n,at=80)=>Array.from({length:n},(_,i)=>C('RLK_532',at+i));
const minion=(s,side,over={})=>({...hero(s,side),id:-9,type:'MINION',name:'Boar',text:'',raw:{CARDTYPE:'MINION',name:'Boar'},
  atk:1,hp:5,maxHp:5,armor:0,cardId:'BOAR',
  taunt:false,ds:false,stealth:false,poison:false,lifesteal:false,windfury:false,rush:false,ignoreTaunt:false,
  dormant:false,immune:false,frozen:false,elusive:false,reborn:false,legendary:false,canAttack:false,attacks:0,
  maxAttacks:1,side,...over});

test('Bladestorm: 1 damage per wave, and a death stops the repeat after one wave', ()=>{
  let s=table({hand:[H('BT_117',50)],deck:filler(5)});
  s={...s,opp:[...s.opp,minion(s,'opp',{id:-8,hp:1,maxHp:1}),minion(s,'opp',{id:-9,hp:5,maxHp:5})]};
  assert.equal(costOf(s,s.hand[0]),2);
  const r=step(s,{kind:'play',id:50});
  assert.equal(r.exact,true);
  assert.equal(r.s.opp.some(b=>b.id===-8),false,'the 1-Health minion dies in the first wave');
  assert.equal(r.s.opp.find(b=>b.id===-9).hp,4,'the repeat stops: the 5-Health body took exactly one wave');
  assert.equal(r.s.mana,8);
});

test('Bladestorm: a death earlier in the turn does not stop the repeat', ()=>{
  let s=table({hand:[H('BT_117',50)],deck:filler(5)});
  // Something already died this turn: s.died is turn-cumulative, so the wave stop must use the
  // deaths of these waves only.
  s={...s,died:1,opp:[...s.opp,minion(s,'opp',{id:-8,hp:5,maxHp:5}),minion(s,'opp',{id:-9,hp:6,maxHp:6})]};
  const r=step(s,{kind:'play',id:50});
  assert.equal(r.exact,true);
  assert.equal(r.s.opp.some(b=>b.id===-8),false,'the 5-Health body dies on the fifth wave');
  assert.equal(r.s.opp.find(b=>b.id===-9).hp,1,'the 6-Health body took five waves');
  assert.equal(r.s.mana,8);
});

test('Man the Cannons: 3 to the enemy minion and 1 to every other minion on both sides', ()=>{
  let s=table({hand:[H('DED_518',50)],deck:filler(5)});
  s={...s,me:[...s.me,minion(s,'me',{id:-7,hp:5,maxHp:5})],
    opp:[...s.opp,minion(s,'opp',{id:-8,hp:2,maxHp:2}),minion(s,'opp',{id:-9,hp:6,maxHp:6})]};
  assert.equal(costOf(s,s.hand[0]),2);
  assert.ok(moves(s).some(m=>m.kind==='play'&&m.id===50&&m.targetId===-8),'it points at an enemy minion');
  const r=step(s,{kind:'play',id:50,targetId:-8});
  assert.equal(r.exact,true);
  assert.equal(r.s.opp.some(b=>b.id===-8),false,'3 damage kills the 2-Health target');
  assert.equal(r.s.opp.find(b=>b.id===-9).hp,5,'the other enemy took 1');
  assert.equal(r.s.me.find(b=>b.id===-7).hp,4,'our own minion is "other" and took 1');
  assert.equal(r.s.mana,8);
});

test('Aftershocks: three waves of 1, so a 6-Health minion is left at 3', ()=>{
  let s=table({hand:[H('DEEP_010',50)],deck:filler(5)});
  s={...s,opp:[...s.opp,minion(s,'opp',{id:-8,hp:6,maxHp:6})]};
  assert.equal(costOf(s,s.hand[0]),4,'printed 4');
  assert.equal(costOf({...s,lastCastSpell:true},s.hand[0]),2,'2 less after a spell last turn');
  const r=step(s,{kind:'play',id:50});
  assert.equal(r.exact,true);
  assert.equal(r.s.opp.find(b=>b.id===-8).hp,3,'1 x 3 waves');
  assert.equal(r.s.mana,6);
});

test('Sanitize: damage equal to Armor, and the Armor is not spent', ()=>{
  let s=table({hand:[H('YOG_502',50)],deck:filler(5)});
  s={...s,me:s.me.map(b=>b.type==='HERO'?{...b,armor:6}:b),
    opp:[...s.opp,minion(s,'opp',{id:-8,hp:5,maxHp:5}),minion(s,'opp',{id:-9,hp:7,maxHp:7})]};
  assert.equal(costOf(s,s.hand[0]),4);
  const r=step(s,{kind:'play',id:50});
  assert.equal(r.exact,true);
  assert.equal(r.s.opp.some(b=>b.id===-8),false,'6 damage kills the 5-Health minion');
  assert.equal(r.s.opp.find(b=>b.id===-9).hp,1,'the 7-Health body took 6');
  assert.equal(hero(r.s,'me').armor,6,'the Armor itself is not spent');
});

test('Sanitize (forged): +3 Armor first, so 6 becomes 9 damage', ()=>{
  let s=table({hand:[H('YOG_502t',50)],deck:filler(5)});
  s={...s,me:s.me.map(b=>b.type==='HERO'?{...b,armor:6}:b),
    opp:[...s.opp,minion(s,'opp',{id:-8,hp:5,maxHp:5}),minion(s,'opp',{id:-9,hp:10,maxHp:10})]};
  assert.equal(costOf(s,s.hand[0]),4);
  const r=step(s,{kind:'play',id:50});
  assert.equal(r.exact,true);
  assert.equal(hero(r.s,'me').armor,9,'Gain 3 Armor first');
  assert.equal(r.s.opp.some(b=>b.id===-8),false,'9 damage kills the 5-Health minion');
  assert.equal(r.s.opp.find(b=>b.id===-9).hp,1,'the 10-Health body is left at 1');
  assert.equal(r.s.mana,6);
});

test('Shield Shatter: 5 to every minion, cost 10 minus the Armor', ()=>{
  let s=table({hand:[H('AV_108',50)],deck:filler(5)});
  s={...s,me:s.me.map(b=>b.type==='HERO'?{...b,armor:3}:b),
    opp:[...s.opp,minion(s,'opp',{id:-8,hp:5,maxHp:5}),minion(s,'opp',{id:-9,hp:6,maxHp:6})]};
  assert.equal(costOf(s,s.hand[0]),7,'10 - 3 Armor');
  const r=step(s,{kind:'play',id:50});
  assert.equal(r.exact,true);
  assert.equal(r.s.opp.some(b=>b.id===-8),false,'5 damage kills the 5-Health minion');
  assert.equal(r.s.opp.find(b=>b.id===-9).hp,1,'the 6-Health body took 5');
  assert.equal(hero(r.s,'me').armor,3,'the card does not spend the Armor');
  assert.equal(r.s.mana,3);
});

test('Brawl: five minions leave one, and a live plan refuses to guess which', ()=>{
  let s=table({hand:[H('EX1_407',50)],deck:filler(5)});
  s={...s,me:[...s.me,minion(s,'me',{id:-7}),minion(s,'me',{id:-8})],
    opp:[...s.opp,minion(s,'opp',{id:-9}),minion(s,'opp',{id:-10}),minion(s,'opp',{id:-11})]};
  assert.equal(costOf(s,s.hand[0]),5);
  const r=step(s,{kind:'play',id:50});
  assert.equal(r.exact,true);
  const left=[...r.s.me,...r.s.opp].filter(b=>b.type==='MINION'&&b.hp>0);
  assert.equal(left.length,1,'four of the five are destroyed');
  assert.equal(r.s.mana,5);
  // With one minion there is no randomness; with five, a live plan cannot know the survivor.
  let one=table({hand:[H('EX1_407',51)],deck:filler(5)});
  one={...one,opp:[...one.opp,minion(one,'opp',{id:-8})]};
  assert.equal(step(one,{kind:'play',id:51}).exact,true);
  const blind=step(live(s),{kind:'play',id:50});
  assert.equal(blind.exact,false);
  assert.match(blind.note,/random survivor/);
  assert.equal([...blind.s.me,...blind.s.opp].filter(b=>b.type==='MINION'&&b.hp>0).length,5,'a live guess does not move the board');
});

test('The Ceaseless Expanse: costs 100 minus the card events, and its Battlecry destroys the rest', ()=>{
  let s=table({hand:[H('GDB_142',50)],deck:filler(5)});
  s={...s,cardEvents:90,me:[...s.me,minion(s,'me',{id:-7,hp:3,maxHp:3})],
    opp:[...s.opp,minion(s,'opp',{id:-8,hp:8,maxHp:8})]};
  assert.equal(costOf(s,s.hand[0]),10,'100 - 90');
  const r=step(s,{kind:'play',id:50});
  assert.equal(r.exact,true);
  assert.equal(r.s.mana,0);
  assert.equal(r.s.me.some(b=>b.id===-7),false,'our own other minion is destroyed');
  assert.equal(r.s.opp.some(b=>b.id===-8),false,'the enemy minion is destroyed');
  const body=r.s.me.find(b=>b.cardId==='GDB_142');
  assert.ok(body,'the 10/10 body stays');
  assert.deepEqual([body.atk,body.hp],[10,10]);
  assert.equal(costOf({...s,cardEvents:130},s.hand[0]),0,'never below 0');
});

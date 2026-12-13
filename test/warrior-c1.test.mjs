import test from 'node:test';
import assert from 'node:assert/strict';
import {moves,apply,hero,handCard,costOf,beginTurn} from '../src/sim.mjs';
import {newGame,cardDb,rawCard} from '../src/selfplay.mjs';

// decks/warrior, card layer c1 (2026-12-11): Armor Vendor, Drywhisker Armorer, Stoneskin Armorer,
// Shield Slam, Safety Goggles, Frozen Buckler, Shield Block and Bash. Every number below is read
// from the printed card; the spec is runtime/warrior-control-spec.md (§6.2-6.12).
const DB=cardDb();
const LIST={hero:'HERO_01',power:'HERO_01bp',cards:{
  YOP_032:1,LOOT_367:1,TTN_469:1,EX1_410:1,TOY_907:1,AV_109:1,EX1_606:1,AT_064:1,
}};
const C=(id,entityId)=>rawCard(DB[id],entityId);
const H=(id,entityId)=>handCard(C(id,entityId),true);
const table=({hand=[],deck=[],mana=10,seed=7,lists=[LIST,LIST]}={})=>{
  const s=newGame({lists,seed});
  return {...s,mana,crystals:mana,hand,deck,them:{...s.them,hand:[],deck:[]}};
};
const step=(s,m)=>apply(s,m).s;
const play=(s,id,targetId)=>step(s,{kind:'play',id,...(targetId!=null?{targetId}:{})});
const applyPlay=(s,id,targetId)=>apply(s,{kind:'play',id,...(targetId!=null?{targetId}:{})});
const filler=(n,at=80)=>Array.from({length:n},(_,i)=>C('RLK_532',at+i));
const minion=(s,side,over={})=>({...hero(s,side),id:-9,type:'MINION',name:'Boar',text:'',raw:{CARDTYPE:'MINION',name:'Boar'},
  atk:1,hp:5,maxHp:5,armor:0,cardId:'BOAR',
  taunt:false,ds:false,stealth:false,poison:false,lifesteal:false,windfury:false,rush:false,ignoreTaunt:false,
  dormant:false,immune:false,frozen:false,elusive:false,reborn:false,legendary:false,canAttack:false,attacks:0,
  maxAttacks:1,side,...over});

test('Safety Goggles: free at 0 Armor and gives 6; the printed 2 once there is Armor', ()=>{
  let s=table({hand:[H('TOY_907',50)],deck:filler(5)});
  assert.equal(hero(s,'me').armor,0);
  assert.equal(costOf(s,s.hand[0]),0);
  assert.ok(moves(s).some(m=>m.kind==='play'&&m.id===50),'the free Goggles is a legal play');
  s=play(s,50);
  assert.equal(hero(s,'me').armor,6,'Gain 6 Armor');
  assert.equal(s.mana,10,'it cost nothing');
  let t=table({hand:[H('TOY_907',51)],deck:filler(5)});
  t={...t,me:t.me.map(b=>b.type==='HERO'?{...b,armor:6}:b)};
  assert.equal(costOf(t,t.hand[0]),2);
  t=play(t,51);
  assert.equal(hero(t,'me').armor,12,'6 more on top of the 6 already held');
  assert.equal(t.mana,8);
});

test('Shield Slam: 6 Armor deals 6 to a 5-Health minion and kills it', ()=>{
  let s=table({hand:[H('EX1_410',50)],deck:filler(5)});
  s={...s,me:s.me.map(b=>b.type==='HERO'?{...b,armor:6}:b),
    opp:[...s.opp,minion(s,'opp',{id:-8,hp:5,maxHp:5})]};
  assert.ok(moves(s).some(m=>m.kind==='play'&&m.id===50&&m.targetId===-8),'it points at an enemy minion');
  const r=applyPlay(s,50,-8);
  assert.equal(r.exact,true);
  assert.equal(r.s.opp.some(b=>b.id===-8),false,'6 damage kills the 5-Health body');
  assert.equal(hero(r.s,'me').armor,6,'Shield Slam does not spend the Armor');
});

test('Shield Slam: 0 Armor deals 0', ()=>{
  let s=table({hand:[H('EX1_410',51)],deck:filler(5)});
  s={...s,opp:[...s.opp,minion(s,'opp',{id:-8,hp:5,maxHp:5})]};
  const r=applyPlay(s,51,-8);
  assert.equal(r.exact,true);
  assert.equal(r.s.opp.find(b=>b.id===-8).hp,5,'0 Armor is 0 damage');
});

test('Bash: 3 to the enemy hero and 3 Armor', ()=>{
  let s=table({hand:[H('AT_064',50)],deck:filler(5)});
  const foe=hero(s,'opp');
  assert.ok(moves(s).some(m=>m.kind==='play'&&m.id===50&&m.targetId===foe.id),'Bash can point at a hero');
  s=play(s,50,foe.id);
  assert.equal(hero(s,'opp').hp,30-3,'Deal 3 damage');
  assert.equal(hero(s,'me').armor,3,'Gain 3 Armor');
  assert.equal(s.mana,8);
});

test('Frozen Buckler: 10 Armor now, 5 lost once at the next turn start', ()=>{
  let s=table({hand:[H('AV_109',50)],deck:filler(5)});
  s=play(s,50);
  assert.equal(hero(s,'me').armor,10,'Gain 10 Armor');
  assert.deepEqual(s.timers.map(t=>[t.left,t.effect,t.n]),[[1,'loseArmor',5]]);
  beginTurn(s);
  assert.equal(hero(s,'me').armor,5);
  assert.deepEqual(s.timers,[]);
  beginTurn(s);
  assert.equal(hero(s,'me').armor,5,'the loss happens only once');
});

test('Frozen Buckler: the delayed loss cannot take Health', ()=>{
  let s=table({hand:[H('AV_109',51)],deck:filler(5)});
  s=play(s,51);
  // 8 damage already ate Armor down to 2; the timer then takes max(0, 2-5).
  s={...s,me:s.me.map(b=>b.type==='HERO'?{...b,armor:2}:b)};
  const hp=hero(s,'me').hp;
  beginTurn(s);
  assert.equal(hero(s,'me').armor,0);
  assert.equal(hero(s,'me').hp,hp,'the timer only removes Armor');
  const zero=play(table({hand:[H('AV_109',51)],deck:filler(5)}),51);
  hero(zero,'me').armor=0;
  beginTurn(zero);
  assert.equal(zero.armorChanged,false);
});

test('Shield Block: 5 Armor and one card', ()=>{
  let s=table({hand:[H('EX1_606',50)],deck:filler(3)});
  const deck0=s.deck.length,hand0=s.hand.length;
  s=play(s,50);
  assert.equal(hero(s,'me').armor,5,'Gain 5 Armor');
  assert.equal(s.deck.length,deck0-1,'Draw a card');
  assert.equal(s.hand.length,hand0,'the played card is replaced by the drawn one');
  assert.equal(s.armorChanged,true);
  assert.equal(s.hand[0].raw.cardId,'RLK_532');
});

test('Armor Vendor: 4 Armor to both heroes, 1/3 body stays', ()=>{
  let s=table({hand:[H('YOP_032',50)],deck:filler(3)});
  s=play(s,50);
  assert.equal(hero(s,'me').armor,4);
  assert.equal(hero(s,'opp').armor,4);
  const b=s.me.find(x=>x.cardId==='YOP_032');
  assert.ok(b,'the minion itself lands');
  assert.deepEqual([b.atk,b.hp],[1,3]);
});

test('Drywhisker Armorer: 2 Armor per enemy minion', ()=>{
  let s=table({hand:[H('LOOT_367',50)],deck:filler(3)});
  s={...s,opp:[...s.opp,minion(s,'opp',{id:-8}),minion(s,'opp',{id:-9}),minion(s,'opp',{id:-10})]};
  s=play(s,50);
  assert.equal(hero(s,'me').armor,6,'3 enemy minions x 2 Armor');
  let e=table({hand:[H('LOOT_367',51)],deck:filler(3)});
  e=play(e,51);
  assert.equal(hero(e,'me').armor,0,'an empty enemy board gains nothing');
});

test('Stoneskin Armorer: draws 2 only when Armor changed this turn', ()=>{
  let s=table({hand:[H('EX1_606',50),H('TTN_469',51)],deck:filler(5)});
  assert.equal(s.armorChanged,false);
  s=play(s,50);                                   // Shield Block: +5 Armor this turn
  assert.equal(s.armorChanged,true);
  const before=s.deck.length;
  s=play(s,51);
  assert.equal(s.deck.length,before-2,'draw 2 cards');
  assert.equal(s.hand.length,3,'1 drawn by Shield Block + 2 by Stoneskin');
  // Without a change, the body is all you get.
  let t=table({hand:[H('TTN_469',52)],deck:filler(3)});
  const deck0=t.deck.length;
  t=play(t,52);
  assert.equal(t.deck.length,deck0,'no Armor change, no draw');
  assert.equal(t.hand.length,0);
  assert.ok(t.me.some(b=>b.cardId==='TTN_469'),'the 2/2 body still lands');
});

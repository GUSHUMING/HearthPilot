import test from 'node:test';
import assert from 'node:assert/strict';
import {moves,apply,hero,handCard,costOf,stateCost,beginTurn} from '../src/sim.mjs';
import {newGame,cardDb,rawCard} from '../src/selfplay.mjs';
import {vocabulary,obsSize,encode} from '../src/selfplay-encode.mjs';

// decks/warrior, the engine layer (2026-12-11): Armor is a channel of its own, the four cards whose
// price follows the game's state, Forge, and the warrior cells of the observation. The spec is
// runtime/warrior-control-spec.md (§5); the numbers below are read from the cards.
const DB=cardDb();
const LIST={hero:'HERO_01',power:'HERO_01bp',cards:{
  TOY_907:2,AV_108:2,DEEP_010:2,GDB_142:1,YOG_502:2,
  EX1_402:2,BOT_059:2,BT_781:1,SCH_526:1,YOD_022:2,
}};
const RENATHAL={...LIST,cards:{...LIST.cards,REV_018:1}};
const C=(id,entityId)=>rawCard(DB[id],entityId);
const H=(id,entityId)=>handCard(C(id,entityId),true);
const table=({hand=[],deck=[],mana=10,seed=7,lists=[LIST,LIST]}={})=>{
  const s=newGame({lists,seed});
  return {...s,mana,crystals:mana,hand,deck,them:{...s.them,hand:[],deck:[]}};
};
const step=(s,m)=>apply(s,m).s;
const play=(s,id,targetId)=>step(s,{kind:'play',id,...(targetId!=null?{targetId}:{})});
const filler=(n,at=80)=>Array.from({length:n},(_,i)=>C('RLK_532',at+i));
const body=(s,side,over={})=>({...hero(s,side),id:-9,type:'MINION',name:'Boar',text:'',raw:{CARDTYPE:'MINION',name:'Boar'},
  atk:1,hp:5,maxHp:5,armor:0,cardId:'BOAR',
  taunt:false,ds:false,stealth:false,poison:false,lifesteal:false,windfury:false,rush:false,ignoreTaunt:false,
  dormant:false,immune:false,frozen:false,elusive:false,reborn:false,legendary:false,canAttack:false,attacks:0,
  maxAttacks:1,side,...over});

test('Safety Goggles is 0 mana with no Armor and gives 6 Armor', ()=>{
  let s=table({hand:[H('TOY_907',50)],deck:filler(5)});
  assert.equal(hero(s,'me').armor,0);
  assert.equal(costOf(s,s.hand[0]),0,'Costs (0) if you don\'t have any Armor');
  assert.ok(moves(s).some(m=>m.kind==='play'&&m.id===50),'the free Goggles are a legal play');
  const before=s.mana;
  s=play(s,50);
  assert.equal(hero(s,'me').armor,6,'Gain 6 Armor');
  assert.equal(s.mana,before,'it cost nothing');
  assert.equal(s.armorChanged,true,'Armor changed this turn');
  // Once there is Armor, the printed 2 is the price.
  let t=table({hand:[H('TOY_907',51)],deck:filler(5)});
  t={...t,me:t.me.map(b=>b.type==='HERO'?{...b,armor:6}:b)};
  assert.equal(costOf(t,t.hand[0]),2);
});

test('Shield Shatter costs 10 minus the Armor, never below 0', ()=>{
  const s=table({deck:filler(5)});
  const c=H('AV_108',50);
  const at=a=>costOf({...s,me:s.me.map(b=>b.type==='HERO'?{...b,armor:a}:b)},c);
  assert.equal(at(0),10);
  assert.equal(at(3),7);
  assert.equal(at(10),0);
  assert.equal(at(14),0);
});

test('Aftershocks is 2 mana after a spell last turn, its printed 4 otherwise', ()=>{
  const s=table({deck:filler(5)}),c=H('DEEP_010',50);
  assert.equal(costOf({...s,lastCastSpell:false},c),4);
  assert.equal(costOf({...s,lastCastSpell:true},c),2);
});

test('The Ceaseless Expanse is 100 minus every drawn, played or destroyed card', ()=>{
  const s=table({hand:[H('TOY_907',50)],deck:filler(5)});
  const c=H('GDB_142',60);
  assert.equal(costOf({...s,cardEvents:0},c),100);
  assert.equal(costOf({...s,cardEvents:90},c),10);
  assert.equal(costOf({...s,cardEvents:130},c),0,'never below 0');

  // A play counts, a destroyed minion counts, a draw counts; Fatigue is not a card.
  let t=table({hand:[H('TOY_907',51)],deck:filler(5)});
  t={...t,cardEvents:0};
  assert.equal(costOf(t,c),100);
  t=play(t,51);
  assert.equal(t.cardEvents,1,'one card played');
  assert.equal(costOf(t,c),99);

  let k=table({hand:[],deck:filler(5)});
  k={...k,cardEvents:0,me:[...k.me,body(k,'me',{id:-9,atk:5,hp:5,maxHp:5,canAttack:true})],
    opp:[...k.opp,body(k,'opp',{id:-8,atk:1,hp:1,maxHp:1})]};
  k=step(k,{kind:'attack',id:-9,targetId:-8});
  assert.equal(k.cardEvents,1,'one minion destroyed');
  assert.equal(costOf(k,c),99);

  let d=table({hand:[],deck:[]});
  d={...d,cardEvents:0};
  beginTurn(d);
  assert.equal(d.cardEvents,0,'Fatigue damage is not a card');
});

test('the Frost Shield timer takes 5 Armor once, on the next turn of its owner', ()=>{
  let s=table({deck:filler(5)});
  s={...s,me:s.me.map(b=>b.type==='HERO'?{...b,armor:10}:b),timers:[{left:1,effect:'loseArmor',n:5}]};
  beginTurn(s);
  assert.equal(hero(s,'me').armor,5,'10 - 5');
  assert.equal(s.armorChanged,true,'the net can see the loss');
  assert.deepEqual(s.timers,[],'the one-turn clock is spent');
  beginTurn(s);
  assert.equal(hero(s,'me').armor,5,'no second loss');
});

test('Armor Up stays usable after the hero has attacked: 2 mana for 2 Armor', ()=>{
  let s=table({deck:filler(5)});
  s={...s,me:s.me.map(b=>b.type==='HERO'?{...b,attacks:1,maxAttacks:1,canAttack:false}:b)};
  assert.equal(s.power.armor,2,'Armor Up! gains 2');
  const acts=moves(s).filter(m=>m.kind==='power');
  assert.equal(acts.length,1,'a pure Armor skill does not wait for the hero to be able to attack');
  const mana=s.mana;
  s=step(s,{kind:'power',id:s.power.id});
  assert.equal(hero(s,'me').armor,2);
  assert.equal(s.mana,mana-2);
  assert.equal(s.power.used,true);
});

test('Prince Renathal starts both heroes at 40 Health', ()=>{
  const s=newGame({lists:[RENATHAL,RENATHAL],seed:7});
  for(const side of ['me','opp']){
    const h=hero(s,side);
    assert.deepEqual([h.hp,h.maxHp],[40,40],side);
  }
  const plain=newGame({lists:[LIST,LIST],seed:7});
  assert.deepEqual([hero(plain,'me').hp,hero(plain,'me').maxHp],[30,30],'every other list keeps 30');
});

test('Forge: two mana, and the hand card becomes its forged definition under the same id', ()=>{
  let s=table({hand:[H('YOG_502',50),H('TOY_907',51)],deck:filler(5),mana:10});
  const r=apply(s,{kind:'forge',id:50});
  assert.equal(r.exact,true);
  s=r.s;
  assert.equal(s.mana,8,'two mana');
  const c=s.hand.find(x=>x.id===50);
  assert.equal(c.id,50,'the same entity');
  assert.equal(c.raw.cardId,'YOG_502t','the forged definition');
  assert.equal(c.forged,true);
  assert.equal(c.cost,4);
  assert.equal(c.raw.FORGE,undefined,'a second Forge is not offered');
  assert.match(c.text,/Gain 3 Armor/,'the forged Sanitize gains the Armor first');
  assert.equal(s.hand.length,2);
  assert.equal(costOf(s,c),4);
  assert.equal(apply(s,{kind:'forge',id:50}).exact,false,'already forged');
});

test('Armorsmith gains 1 Armor when a friendly minion survives damage', ()=>{
  let s=table({deck:filler(5)});
  s={...s,me:[...s.me,body(s,'me',{id:-9,atk:1,hp:5,maxHp:5,canAttack:true}),
    body(s,'me',{id:-10,cardId:'EX1_402',atk:1,hp:3,maxHp:3})],
    opp:[...s.opp,body(s,'opp',{id:-8,atk:1,hp:2,maxHp:2})]};
  s=step(s,{kind:'attack',id:-9,targetId:-8});
  assert.equal(s.me.find(b=>b.id===-9).hp,4,'our 1/5 survived the 1-Attack hit');
  assert.equal(hero(s,'me').armor,1,'Armorsmith saw a friendly minion take damage');
});

test('Eternium Rover gains 2 Armor when it survives its own attack', ()=>{
  let s=table({deck:filler(5)});
  s={...s,me:[...s.me,body(s,'me',{id:-9,cardId:'BOT_059',atk:1,hp:2,maxHp:2,canAttack:true})],
    opp:[...s.opp,body(s,'opp',{id:-8,atk:1,hp:2,maxHp:2})]};
  s=step(s,{kind:'attack',id:-9,targetId:-8});
  assert.equal(s.me.find(b=>b.cardId==='BOT_059').hp,1,'took 1, survived');
  assert.equal(hero(s,'me').armor,2);
});

test('Risky Skipper deals 1 to all minions after the next minion is played', ()=>{
  let s=table({hand:[H('DINO_410',60)],deck:filler(5)});
  s={...s,me:[...s.me,body(s,'me',{id:-9,cardId:'YOD_022',atk:2,hp:3,maxHp:3}),
    body(s,'me',{id:-10,atk:1,hp:4,maxHp:4})],
    opp:[...s.opp,body(s,'opp',{id:-8,atk:0,hp:3,maxHp:3})]};
  s=play(s,60);
  assert.equal(s.me.find(b=>b.id===-9).hp,2,'the Skipper itself takes 1');
  assert.equal(s.me.find(b=>b.id===-10).hp,3);
  assert.equal(s.opp.find(b=>b.id===-8).hp,2);
});

test('Lord Barov deals 1 to all minions when he dies', ()=>{
  let s=table({deck:filler(5)});
  s={...s,me:[...s.me,body(s,'me',{id:-9,cardId:'SCH_526',atk:1,hp:1,maxHp:1,canAttack:true}),
    body(s,'me',{id:-10,atk:1,hp:4,maxHp:4})],
    opp:[...s.opp,body(s,'opp',{id:-8,atk:3,hp:3,maxHp:3})]};
  s=step(s,{kind:'attack',id:-9,targetId:-8});
  assert.equal(s.me.some(b=>b.id===-9),false,'Barov died to the 3-Attack counter');
  assert.equal(s.me.find(b=>b.id===-10).hp,3,'our other minion took 1');
  assert.equal(s.opp.find(b=>b.id===-8).hp,1,'their 3/3: 3 damage, then the Deathrattle');
});

test('the four state-priced cards are rebuilt by stateCost, everyone else is not', ()=>{
  for(const id of ['TOY_907','AV_108','DEEP_010','GDB_142'])assert.equal(stateCost(H(id,50)),true,id);
  assert.equal(stateCost(H('YOG_502',52)),false);
  assert.equal(stateCost(H('RLK_532',53)),false);
});

test('the warrior cells add exactly five numbers, and only when the vocabulary asks for them', ()=>{
  let s=table({hand:[H('YOG_502',50)],deck:filler(5)});
  s={...s,armorChanged:true,me:s.me.map(b=>b.type==='HERO'?{...b,armor:6}:b)};
  const base=vocabulary([LIST]),war=vocabulary([LIST],undefined,{warrior:true});
  assert.equal(base.warrior,false);
  assert.equal(war.warrior,true);
  assert.equal(obsSize(war),obsSize(base)+5);
  assert.equal(obsSize(base),30+7*8+7*6+4*base.size,'the default state is unchanged');
  assert.equal(encode(s,moves(s),base).obs.length,obsSize(base));
  const obs=encode(s,moves(s),war).obs;
  assert.equal(obs.length,obsSize(war));
  assert.deepEqual(obs.slice(-5),[0.6,0,1,0,0],'my Armor / their Armor / changed / Dredge / forged');
  s.hand[0].forged=true;
  assert.equal(encode(s,moves(s),war).obs.at(-1),1,'a forged card shows in hand');
  // Forge is a step like prepare/trade: it takes the 'use' slot, so the step vector keeps its size.
  const a=encode(s,[{kind:'forge',id:50}],base).acts[0];
  assert.equal(a[3],1,'use');
  assert.equal(a.length,6+base.size+3+7+base.size);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {moves,apply,hero,handCard,costOf} from '../src/sim.mjs';
import {newGame,cardDb,rawCard} from '../src/selfplay.mjs';

// decks/warrior, card layer c3 (2026-12-11): Risky Skipper, Eternium Rover, Armorsmith, Igneous
// Lavagorger, Prince Renathal, Lord Barov, Bulwark of Azzinoth and Zilliax. Every number below is
// read from the printed card; the spec is runtime/warrior-control-spec.md
// (§6.1/6.2/6.8/6.16/6.18/6.19/6.20/6.21).
const DB=cardDb();
const LIST={hero:'HERO_01',power:'HERO_01bp',cards:{RLK_532:20}};
const LIST40={hero:'HERO_01',power:'HERO_01bp',cards:{REV_018:1,RLK_532:20}};
const C=(id,entityId)=>rawCard(DB[id],entityId);
const H=(id,entityId)=>handCard(C(id,entityId),true);
const table=({hand=[],deck=[],mana=10,seed=7,lists=[LIST,LIST]}={})=>{
  const s=newGame({lists,seed});
  return {...s,mana,crystals:mana,hand,deck,them:{...s.them,hand:[],deck:[]}};
};
const step=(s,m)=>apply(s,m);
const play=(s,id,targetId)=>step(s,{kind:'play',id,...(targetId!=null?{targetId}:{})}).s;
const filler=(n,at=80)=>Array.from({length:n},(_,i)=>C('RLK_532',at+i));
const minion=(s,side,over={})=>({...hero(s,side),id:-9,type:'MINION',name:'Boar',text:'',raw:{CARDTYPE:'MINION',name:'Boar'},
  atk:1,hp:5,maxHp:5,armor:0,cardId:'BOAR',race:null,
  taunt:false,ds:false,stealth:false,poison:false,lifesteal:false,windfury:false,rush:false,ignoreTaunt:false,
  dormant:false,immune:false,frozen:false,elusive:false,reborn:false,legendary:false,canAttack:false,attacks:0,
  maxAttacks:1,side,...over});

test('Risky Skipper: every minion takes 1 after another minion is played', ()=>{
  let s=table({hand:[H('YOD_022',50),H('CS2_120',51)]});
  s=play(s,50);
  const skipper=()=>s.me.find(b=>b.cardId==='YOD_022');
  // After-play triggers have to be active at the start of the play sequence.
  assert.equal(skipper().hp,3,'playing the first Skipper does not trigger itself');
  s=play(s,51);
  assert.equal(skipper().hp,2,'the second play deals 1 damage');
  assert.equal(s.me.find(b=>b.cardId==='CS2_120').hp,2,'the 2/3 Crocolisk is left at 2');
});

test('Eternium Rover: taking damage while alive gains 2 Armor', ()=>{
  let s=table({hand:[H('YOD_022',50),H('BOT_059',51)]});
  s=play(s,50);
  assert.equal(hero(s,'me').armor,0);
  s=play(s,51);
  assert.equal(s.me.find(b=>b.cardId==='BOT_059').hp,2,'1 damage, 3 -> 2 Health');
  assert.equal(hero(s,'me').armor,2,'one damage event, +2 Armor');
});

test('Armorsmith: each friendly minion that takes damage gains 1 Armor', ()=>{
  let s=table({hand:[H('YOD_022',50),H('EX1_402',51)]});
  s=play(s,50);
  s=play(s,51);
  assert.equal(s.me.find(b=>b.cardId==='EX1_402').hp,3,'Armorsmith itself took 1');
  assert.equal(s.me.find(b=>b.cardId==='YOD_022').hp,2,'the Skipper took 1');
  assert.equal(hero(s,'me').armor,2,'two damaged friendly minions, +1 each');
});

test('Eternium Rover: only its owner gains the Armor (mirror chair)', ()=>{
  let s=table();
  s={...s,me:[...s.me,minion(s,'me',{id:-7,atk:1,hp:2,maxHp:2,canAttack:true})],
    opp:[...s.opp,minion(s,'opp',{id:-8,cardId:'BOT_059',race:'MECHANICAL',atk:1,hp:3,maxHp:3})]};
  const r=step(s,{kind:'attack',id:-7,targetId:-8});
  assert.equal(r.s.opp.find(b=>b.id===-8).hp,2,'1 damage, 3 -> 2 Health');
  assert.equal(hero(r.s,'me').armor,0,'the other chair damaging it never pays us');
  assert.equal(hero(r.s,'opp').armor,2,'its owner gains 2 Armor');
});

test('Armorsmith: only its owner gains the Armor (mirror chair)', ()=>{
  let s=table();
  s={...s,me:[...s.me,minion(s,'me',{id:-7,atk:2,hp:3,maxHp:3,canAttack:true})],
    opp:[...s.opp,minion(s,'opp',{id:-8,cardId:'EX1_402',atk:1,hp:4,maxHp:4}),
      minion(s,'opp',{id:-9,atk:1,hp:5,maxHp:5})]};
  const r=step(s,{kind:'attack',id:-7,targetId:-9});
  assert.equal(r.s.opp.find(b=>b.id===-9).hp,3,'2 damage');
  assert.equal(hero(r.s,'me').armor,0,'their Armorsmith does not pay us');
  assert.equal(hero(r.s,'opp').armor,1,'its owner gains 1 Armor');
});

test('Igneous Lavagorger: Dredge puts the pick on top and gains Armor equal to its Cost', ()=>{
  let s=table({hand:[H('TID_714',50)],deck:[C('RLK_532',81),C('CS2_120',82),C('CS2_119',83)]});
  assert.equal(costOf(s,s.hand[0]),4);
  s=play(s,50);
  assert.equal(hero(s,'me').armor,0,'no Armor before the Dredge pick');
  assert.ok(s.choice);
  assert.equal(s.choice.kind,'dredge');
  assert.equal(s.choice.options.length,3,'the three bottom cards');
  const pick=82;
  assert.equal(s.deck.find(d=>d.entityId===pick).COST,2);
  s=step(s,{kind:'choose',id:pick}).s;
  assert.equal(hero(s,'me').armor,2,'Armor equals the picked card Cost');
  assert.equal(s.deck[0].entityId,pick,'the pick is on top');
  assert.equal(s.deck.length,3);
  assert.equal(s.choice,null);
});

test('Prince Renathal: the deck size card raises the starting Health to 40', ()=>{
  const s=table({lists:[LIST40,LIST]});
  assert.equal(hero(s,'me').maxHp,40);
  assert.equal(hero(s,'me').hp,40);
});

test('Lord Barov: Battlecry sets the other minions to 1 Health, Deathrattle deals 1', ()=>{
  let s=table({hand:[H('SCH_526',50),H('AT_064',51)]});
  s={...s,me:[...s.me,minion(s,'me',{id:-7,atk:4,hp:5,maxHp:5})],
    opp:[...s.opp,minion(s,'opp',{id:-8,atk:4,hp:5,maxHp:5})]};
  assert.equal(costOf(s,s.hand[0]),3);
  s=play(s,50);
  assert.equal(s.me.find(b=>b.id===-7).hp,1,'our other minion is set to 1');
  assert.equal(s.opp.find(b=>b.id===-8).hp,1,'the enemy minion is set to 1');
  assert.equal(s.opp.find(b=>b.id===-8).maxHp,1,'healing cannot restore the old maximum');
  assert.equal(s.me.find(b=>b.id===50).hp,2,'Barov keeps his own 2 Health');
  s=play(s,51,50);
  assert.equal(s.me.some(b=>b.id===50),false,'3 damage kills Barov');
  assert.equal(s.me.some(b=>b.id===-7),false,'the Deathrattle 1 damage kills the 1-Health body');
  assert.equal(s.opp.some(b=>b.id===-8),false,'and the enemy one too');
  assert.equal(hero(s,'me').armor,3,'Bash also gained its 3 Armor');
});

test('Bulwark of Azzinoth: a 10-damage hit costs 1 Durability and no Health', ()=>{
  let s=table({hand:[H('BT_781',50),H('AV_109',51),H('EX1_410',52)]});
  s=play(s,50);
  assert.equal(s.weapon.cardId,'BT_781');
  assert.equal(s.weapon.durability,4,'printed 4 Durability');
  assert.equal(hero(s,'me').atk,1);
  s=play(s,51);
  assert.equal(hero(s,'me').armor,10,'Frozen Buckler');
  const hp=hero(s,'me').hp,id=hero(s,'me').id;
  s=play(s,52,id);
  assert.equal(hero(s,'me').hp,hp,'the 10 damage never reaches the hero');
  assert.equal(hero(s,'me').armor,10,'and the Armor is not spent either');
  assert.equal(s.weapon.durability,3,'one damage event, one Durability');
});

test('Zilliax: with no friendly Mech it lands as 3/2 Divine Shield Taunt Lifesteal Rush', ()=>{
  let s=table({hand:[H('BOT_548',50)]});
  const menu=moves(s);
  assert.ok(menu.some(m=>m.kind==='play'&&m.id===50&&m.targetId==null));
  assert.ok(!menu.some(m=>m.kind==='play'&&m.id===50&&m.targetId!=null),'no Mech, no merge');
  s=play(s,50);
  const z=s.me.find(b=>b.cardId==='BOT_548');
  assert.equal(z.atk,3);
  assert.equal(z.hp,2);
  assert.equal(z.ds,true);
  assert.equal(z.taunt,true);
  assert.equal(z.lifesteal,true);
  assert.equal(z.rush,true);
  assert.equal(z.canAttack,true,'Rush lets it swing at minions now');
});

test('Zilliax: a friendly Mech is a merge target and takes the stats and keywords', ()=>{
  let s=table({hand:[H('BOT_548',50)]});
  s={...s,me:[...s.me,minion(s,'me',{id:-7,cardId:'BOT_059',race:'MECHANICAL',atk:1,hp:2,maxHp:3})]};
  assert.ok(moves(s).some(m=>m.kind==='play'&&m.id===50&&m.targetId===-7));
  s=play(s,50,-7);
  const b=s.me.find(x=>x.id===-7);
  assert.equal(s.me.filter(x=>x.type==='MINION').length,1,'nothing extra landed');
  assert.equal(b.atk,4,'1 + 3 Attack');
  assert.equal(b.hp,4,'2 + 2 Health');
  assert.equal(b.maxHp,5,'3 + 2 max Health');
  assert.equal(b.ds,true);
  assert.equal(b.taunt,true);
  assert.equal(b.lifesteal,true);
  assert.equal(b.rush,true);
});

test('Zilliax: with a friendly Mech both the merge and a plain landing are legal', ()=>{
  let s=table({hand:[H('BOT_548',50)]});
  s={...s,me:[...s.me,minion(s,'me',{id:-7,cardId:'BOT_059',race:'MECHANICAL'})]};
  const menu=moves(s);
  assert.ok(menu.some(m=>m.kind==='play'&&m.id===50&&m.targetId===-7),'merge is offered');
  assert.ok(menu.some(m=>m.kind==='play'&&m.id===50&&m.targetId==null),'Magnetic is optional: it may land alone');
});

test('Zilliax: a full board can still take the merge, but not a plain landing', ()=>{
  let s=table({hand:[H('BOT_548',50)]});
  const seven=Array.from({length:7},(_,i)=>minion(s,'me',{id:-10-i,cardId:i===0?'BOT_059':'BOAR',race:i===0?'MECHANICAL':null}));
  s={...s,me:[...s.me,...seven]};
  const menu=moves(s);
  assert.ok(menu.some(m=>m.kind==='play'&&m.id===50&&m.targetId===-10),'merging needs no board slot');
  assert.ok(!menu.some(m=>m.kind==='play'&&m.id===50&&m.targetId==null),'a plain landing has no room');
  const r=step(s,{kind:'play',id:50,targetId:-10});
  assert.equal(r.s.me.filter(b=>b.type==='MINION').length,7,'it merged: nothing extra landed');
  assert.equal(r.s.me.find(b=>b.id===-10).atk,4,'1 + 3 Attack');
});

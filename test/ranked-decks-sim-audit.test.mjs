import test from 'node:test';
import assert from 'node:assert/strict';
import {mainDeck} from '../src/game-decks.mjs';
import {cardDb,loadList,newGame,rawCard} from '../src/selfplay.mjs';
import {apply,body,costOf,handCard,hero,moves} from '../src/sim.mjs';
import {encode,vocabulary} from '../src/selfplay-encode.mjs';

const db=cardDb(),lists=['priest-shadow','warrior-control'].map(loadList);
const raw=(id,entityId)=>rawCard(db[id],entityId);
const hand=(id,n)=>handCard(raw(id,n),true);
const minion=(id,n,side)=>body(raw(id,n),side);
const table=(hand=[],deck=[])=>({...newGame({lists}),mana:10,hand,deck});
function step(s,kind,id,targetId){
  const m=moves(s).find(m=>m.kind===kind&&m.id===id&&m.targetId===targetId);
  assert.ok(m,`legal ${kind} for ${id} -> ${targetId}`);
  return apply(s,m).s;
}

for(const [i,name] of ['priest-shadow','warrior-control'].entries()){
  test(`${name}: imported deck equals list.json and every card has a legal simulated play`,()=>{
    const list=lists[i],parsed=mainDeck(list.deckCode);
    assert.equal(parsed.size,i===0?30:40);
    assert.equal(parsed.format,1);
    assert.deepEqual(new Map(parsed.cards),new Map(Object.entries(list.cards).map(([id,n])=>[db[id].dbfId,n])));
    for(const id of Object.keys(list.cards)){
      const s=table([hand(id,90)],[raw('CS2_182',92)]);
      s.cardEvents=100;
      s.opp.push(minion('CS2_182',93,'opp'),minion('CS2_182',94,'opp'));
      const legal=moves(s).filter(m=>m.kind==='play'&&m.id===90);
      assert.ok(legal.length,`${id} ${db[id].name}`);
      for(const m of legal)assert.ok(Number.isFinite(apply(s,m).s.mana),id);
    }
  });
}

test('opening Shadowform looks at the original deck for both chairs, before drawing the Coin',()=>{
  let s=newGame({lists:[lists[0],lists[0]]});
  assert.equal(s.power.name,'Mind Spike');
  assert.equal(s.them.power.name,'Mind Spike');
  const offSchool={...lists[0],cards:{SW_448:1,CS2_004:1,DS1_233:1}};
  s=newGame({lists:[offSchool,lists[1]]});
  assert.equal(s.power.name,'Lesser Heal');
});

test('Bulwark blocks Mind Blast, Mind Spike and fatigue without consuming durability in sibling branches',()=>{
  let s=table([hand('DS1_233',90)]);
  s.them.weapon={cardId:'BT_781',atk:1,durability:2};
  const spell=step(s,'play',90);
  const power=step(s,'power',s.power.id,hero(s,'opp').id);
  assert.equal(hero(spell,'opp').hp,40);
  assert.equal(hero(power,'opp').hp,40);
  assert.equal(spell.them.weapon.durability,1);
  assert.equal(power.them.weapon.durability,1);
  assert.equal(s.them.weapon.durability,2);
  spell.them.deck=[];
  s=step(spell,'end');
  assert.equal(s.fatigue,1);
  assert.equal(s.weapon,null);
  assert.equal(hero(s,'me').hp,40);
});

test('Armorsmith and Rover award armor on the lethal wave, including when Armorsmith dies',()=>{
  let s=table([hand('VAC_419',90),hand('NX2_019',91)]);
  const rover=minion('BOT_059',92,'opp'),smith=minion('EX1_402',93,'opp');
  rover.hp=1;
  s.opp.push(rover,smith);
  s=step(s,'power',s.power.id,92);
  assert.equal(hero(s,'opp').armor,3);
  const w=table([hand('AV_108',90)]);
  hero(w,'me').armor=10;
  w.opp.push(minion('EX1_402',92,'opp'),minion('BOT_059',93,'opp'));
  const after=step(w,'play',90);
  assert.equal(after.opp.length,1);
  assert.equal(hero(after,'opp').armor,4);
});

test('armor-only damage activates Deceptor and discounts Felwing',()=>{
  const s=table([hand('SW_444',90),hand('YOD_032',91)],[raw('DS1_233',92)]);
  hero(s,'opp').armor=3;
  let after=step(s,'power',s.power.id,hero(s,'opp').id);
  assert.equal(hero(after,'opp').hp,40);
  assert.equal(costOf(after,after.hand.find(c=>c.id===91)),2);
  const beforeDraw=after.cardEvents;
  after=step(after,'play',90);
  assert.equal(after.hand.at(-1).raw.cardId,'DS1_233');
  assert.equal(after.cardEvents,beforeDraw+2);
});

test('Armor gained while an opposing Deathrattle resolves is recorded for the acting seat',()=>{
  const s=table();
  s.me.push(minion('EX1_402',90,'me'));
  s.opp.push(minion('SCH_526',91,'opp'));
  const after=step(s,'power',s.power.id,91);
  assert.equal(hero(after,'me').armor,1);
  assert.equal(after.armorChanged,true);
});

test('two Oracles stack spell damage for Flay, Raise Dead and Snake Oil',()=>{
  const s=table([hand('BE_223',90),hand('SCH_514',91),hand('WW_331t',92)]);
  s.me.push(minion('GDB_310',93,'me'),minion('GDB_310',94,'me'));
  assert.equal(hero(step(s,'play',90),'opp').hp,35);
  assert.equal(hero(step(s,'play',91),'me').hp,25);
  assert.equal(hero(step(s,'play',92,hero(s,'opp').id),'opp').hp,38);
});

test('Snake Oil trades for one mana, keeps the other cards in order and does not cast a spell',()=>{
  const s=table([hand('WW_331t',90)],[raw('DS1_233',91),raw('VAC_419',92),raw('SW_446',93)]);
  const v=vocabulary(lists),legal=moves(s);
  assert.equal(encode(s,legal,v).acts[legal.findIndex(m=>m.kind==='trade')][6+v.size],0.1);
  const out=step(s,'trade',90);
  assert.equal(out.mana,s.mana-1);
  assert.deepEqual(out.hand.map(c=>c.id),[91]);
  assert.deepEqual(out.deck.filter(c=>c.entityId!==90).map(c=>c.entityId),[92,93]);
  assert.ok(out.deck.some(c=>c.entityId===90));
  assert.equal(out.castSpellThisTurn,false);
});

test('Shield Slam and Man the Cannons can target friendly minions, Brawl needs two',()=>{
  const s=table([hand('EX1_410',90),hand('DED_518',91),hand('EX1_407',92)]);
  s.me.push(minion('CS2_182',93,'me'));
  assert.ok(moves(s).some(m=>m.id===90&&m.targetId===93));
  assert.ok(!moves(s).some(m=>m.id===92));
  s.opp.push(minion('CS2_182',94,'opp'));
  assert.ok(moves(s).some(m=>m.id===92));
  const after=step(s,'play',91,93);
  assert.equal(after.me.at(-1).hp,2);
  assert.equal(after.opp.at(-1).hp,4);
});

test('Warrior mirror encodes discounted spells and the cost of Forge without the extra deck flag',()=>{
  const s=table([hand('AV_108',90),hand('DEEP_010',91),hand('YOG_502',92)]);
  hero(s,'me').armor=7;
  s.lastCastSpell=true;
  s.spellTax=1;
  const v=vocabulary([lists[1],lists[1]],db,{warrior:true});
  const legal=moves(s),costCell=6+v.size;
  const {acts}=encode(s,legal,v);
  assert.equal(acts[legal.findIndex(m=>m.id===90)][costCell],0.4);
  assert.equal(acts[legal.findIndex(m=>m.id===91)][costCell],0.3);
  assert.equal(acts[legal.findIndex(m=>m.kind==='forge')][costCell],0.2);
});

test('Papercraft Angel makes Mind Spike both legal and visible as available with zero mana',()=>{
  const s=table();
  s.mana=0;
  s.me.push(minion('TOY_381',90,'me'));
  const legal=moves(s),v=vocabulary(lists);
  assert.ok(legal.some(m=>m.kind==='power'));
  assert.equal(encode(s,legal,v).obs[19],1);
});

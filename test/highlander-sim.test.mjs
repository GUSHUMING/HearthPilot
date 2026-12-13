import test from 'node:test';
import assert from 'node:assert/strict';
import {loadList,newGame,cardDb,rawCard,playout,rushPolicy} from '../src/selfplay.mjs';
import {mainDeck} from '../src/game-decks.mjs';
import {encode,vocabulary} from '../src/selfplay-encode.mjs';
import {apply,body,costOf,flip,handCard,hero,moves} from '../src/sim.mjs';

const lists=['warrior-highlander','warlock-highlander'].map(loadList);
const raw=(id,i)=>rawCard(cardDb()[id],i);
const hand=(...ids)=>ids.map((id,i)=>handCard(raw(id,500+i),true));
const deck=(...ids)=>ids.map((id,i)=>raw(id,700+i));
function setup(...ids){
  const s=newGame({lists,seed:7});
  s.hand=hand(...ids);s.mana=10;
  return s;
}
function play(s,id){
  const card=s.hand.find(c=>c.raw.cardId===id);
  const step=moves(s).find(m=>m.kind==='play'&&m.id===card.id);
  assert.ok(step,'expected a legal play for '+id);
  return apply(s,step).s;
}
function choose(s,id){
  const step=moves(s).find(m=>m.kind==='choose'&&m.id===id);
  assert.ok(step);
  return apply(s,step).s;
}

test('HSMonk XL lists match all 40 DBF IDs, start at 40 and can end from either seat',()=>{
  for(const list of lists){
    const pairs=Object.entries(list.cards).map(([id,n])=>[cardDb()[id].dbfId,n]);
    assert.deepEqual(pairs,mainDeck(list.deckCode).cards);
    assert.equal(pairs.length,40);
    assert.ok(pairs.every(([,n])=>n===1));
    for(const pair of [[list,loadList('priest-shadow')],[loadList('priest-shadow'),list]]){
      const s=newGame({lists:pair,seed:23});
      assert.equal(hero(s,pair[0]===list?'me':'opp').hp,40);
      assert.notEqual(playout(s,rushPolicy(15)).winner,null);
    }
  }
});

test('Reno Jackson checks the remaining deck, not the starting list or the hand',()=>{
  const s=setup('LOE_011','EX1_606','EX1_606');
  hero(s,'me').hp=4;hero(s,'me').armor=6;
  s.deck=deck('EX1_606','EX1_606');
  assert.equal(hero(play(s,'LOE_011'),'me').hp,4);
  for(const d of [deck('EX1_606'),[]]){
    s.deck=d;
    const h=hero(play(s,'LOE_011'),'me');
    assert.equal(h.hp,40);assert.equal(h.armor,6);
    assert.equal(hero(s,'me').hp,4);
  }
});

test('Dirty Rat and Call to the Stand summon an enemy minion without triggering its Battlecry',()=>{
  for(const id of ['CFM_790','MAW_027']){
    const s=setup(id);
    s.them.hand=hand('EX1_606','LOE_011');hero(s,'opp').hp=2;
    const r=play(s,id);
    assert.equal(r.opp.at(-1).cardId,'LOE_011');assert.equal(hero(r,'opp').hp,2);
    assert.equal(r.them.hand.length,1);assert.equal(s.them.hand.length,2);
    if(id==='CFM_790')assert.ok(r.me.at(-1).taunt);
    s.them.locations=7;
    assert.equal(play(s,id).them.hand.length,2);
  }
});

test('Mutanus eats a minion from hand and uses its current stats without summoning it',()=>{
  const s=setup('WC_030');s.them.hand=hand('EX1_606','CFM_790');
  s.them.hand[1].atk=9;
  const r=play(s,'WC_030'),b=r.me.at(-1);
  assert.equal(b.atk,s.hand[0].atk+9);assert.equal(b.hp,s.hand[0].hp+s.them.hand[1].hp);
  assert.equal(b.maxHp,b.hp);assert.equal(r.them.hand.length,1);assert.equal(r.opp.length,1);
});

test('Finley takes the bottom cards bottom first, without drawing, even if the deck is short',()=>{
  const s=setup('TSC_908','CFM_790','EX1_606');
  s.deck=deck('REV_018','LOE_011','TID_714');
  const r=play(s,'TSC_908');
  assert.deepEqual(r.hand.map(c=>c.id),[702,701]);assert.deepEqual(r.deck.map(c=>c.entityId),[700,501,502]);
  assert.equal(r.cardEvents,s.cardEvents+1);
  s.deck=deck('REV_018');
  const t=play(s,'TSC_908');
  assert.equal(t.hand.length,1);assert.equal(t.deck.length,2);assert.equal(t.fatigue,0);
});

test('From the Depths discounts the bottom five before Dredge and never grants Armor',()=>{
  const s=setup('TSC_940');s.deck=deck('REV_018','REV_018','REV_018','LOE_011','CFM_790','TID_714');
  const r=play(s,'TSC_940');
  assert.deepEqual(r.choice.options,[703,704,705]);
  assert.deepEqual(r.deck.map(c=>c.COST),s.deck.map((c,i)=>Math.max(0,c.COST-(i?3:0))));
  const t=choose(r,703);
  assert.equal(t.deck[0].entityId,703);assert.equal(hero(t,'me').armor,0);
});

test('warrior control spells follow live minion and deck counts, draw only Taunts and resolve both waves',()=>{
  const s=setup('TIME_715','JAIL_307','TOY_605');
  s.opp.push(body(raw('CFM_790',799),'opp'));
  assert.equal(costOf(s,s.hand[0]),s.hand[0].cost-1);
  assert.equal(costOf(s,s.hand[1]),s.hand[1].cost-2);
  s.deck=deck('CFM_790','EX1_606','LOE_011','TID_714');
  assert.equal(costOf(s,s.hand[1]),s.hand[1].cost);
  assert.equal(play(s,'JAIL_307').opp.at(-1).hp,s.opp.at(-1).hp-4);
  assert.deepEqual(play(s,'TOY_605').deck.map(c=>c.cardId),['EX1_606','LOE_011']);
  assert.equal(play(s,'TIME_715').deck.length,2);
});

test('Gnomeferatu and Altar of Fire remove from the top without fatigue or hand gain',()=>{
  const s=setup('ICC_407','BAR_913');
  s.deck=deck('EX1_606');s.them.deck=deck('CFM_790','LOE_011','EX1_606','REV_018');
  const t=play(s,'ICC_407');assert.equal(t.them.deck[0].cardId,'LOE_011');
  const u=play(t,'BAR_913');
  assert.equal(u.deck.length+u.them.deck.length+u.fatigue+u.them.fatigue,0);
  assert.equal(u.cardEvents,s.cardEvents+7);
});

test('Defile repeats when a minion dies, then stops after the first nonlethal wave',()=>{
  const s=setup('ICC_041');
  for(const hp of [1,2,6])s.opp.push({...body(raw('CFM_790',800+hp),'opp'),hp});
  const t=play(s,'ICC_041');
  assert.equal(t.opp.length,2);assert.equal(t.opp[1].hp,3);
});

test('Altar of Fire destroys both batches before Furnace Fuel draws for its owner',()=>{
  const s=setup('BAR_913');
  s.deck=deck('WW_441','EX1_606','CFM_790','LOE_011','TID_714');
  s.them.deck=deck('EX1_606','CFM_790','WW_441','TID_714','REV_018');
  s.them.hand=[];
  const r=play(s,'BAR_913');
  assert.deepEqual(r.hand.map(c=>c.raw.cardId),['LOE_011','TID_714']);
  assert.deepEqual(r.them.hand.map(c=>c.raw.cardId),['TID_714','REV_018']);
  assert.equal(s.them.hand.length,0);
});

test('Ysera raises the mana cap of both players before opening draws; New Heights affects just the caster',()=>{
  const s=setup('VAC_949');s.crystals=10;
  assert.equal(s.maxMana,15);assert.equal(flip(s).maxMana,15);
  const r=play(s,'VAC_949');
  assert.equal(r.maxMana,18);assert.equal(r.them.maxMana,15);assert.equal(r.crystals,11);
  assert.equal(r.mana,10-s.hand[0].cost);
});

test('Theotar shows offered cards only, then swaps actual entities without drawing or discarding',()=>{
  const s=setup('REV_238','TSC_908','EX1_606');
  s.them.hand=deck('EX1_606','TID_714','REV_018','TSC_908').map(r=>handCard(r,true));
  const r=play(s,'REV_238'),v=vocabulary(lists);
  assert.equal(r.choice.kind,'theotarTake');assert.equal(r.choice.options.length,3);
  const a=encode(r,moves(r),v);
  assert.notDeepEqual(a.acts[0],a.acts[1]);
  const hidden=r.them.hand.find(c=>!r.choice.options.includes(c.id));
  hidden.name='Reno Jackson';hidden.cost=6;
  assert.deepEqual(encode(r,moves(r),v),a);
  const id=r.choice.options[0],t=choose(r,id),u=choose(t,501);
  assert.equal(u.them.hand.at(-1).id,501);assert.equal(u.hand.at(-1).id,id);
  assert.equal(u.cardEvents,s.cardEvents+1);assert.equal(u.choice,null);
});

test('Hellfire deals damage to both heroes and all minions including the friendly minion',()=>{
  const s=setup('CS2_062');s.me.push(body(raw('CFM_790',800),'me'));
  const t=play(s,'CS2_062');
  assert.equal(hero(t,'me').hp,37);assert.equal(hero(t,'opp').hp,37);
  assert.equal(t.me[1].hp,s.me[1].hp-3);assert.equal(t.faceDealt,3);
});

test('Reno, Lone Ranger uses the starting deck, preserves locations and bypasses Deathrattles',()=>{
  const s=setup('WW_0700');
  s.deck=deck('EX1_606','EX1_606');
  s.opp.push(body(raw('SCH_526',900),'opp'));
  s.me.push(body(raw('CFM_790',800),'me'));s.them.locations=1;
  const t=play(s,'WW_0700');
  assert.equal(t.opp.length,1);assert.equal(t.me[1].hp,s.me[1].hp);
  assert.equal(t.them.locations,1);assert.equal(t.them.grave.length,0);
  assert.equal(hero(t,'me').armor,5);assert.ok(t.power.bullet);
  const u=newGame({lists:[loadList('priest-shadow'),lists[0]]});
  u.hand=hand('WW_0700');u.deck=[];u.mana=10;u.opp=s.opp;
  assert.equal(play(u,'WW_0700').opp.length,2);
});

test('Reno bullets deal two and resolve all seven secondary effects',()=>{
  for(let bullet=1;bullet<=7;bullet++){
    const s=play(setup('WW_0700'),'WW_0700');
    s.power.bullet=bullet;s.crystals=10;
    s.me.push(body(raw('CFM_790',800),'me'));s.opp.push(body(raw('CFM_790',900),'opp'));
    const m=moves(s).find(x=>x.kind==='power'&&x.targetId===hero(s,'opp').id);
    const t=apply(s,m).s;
    assert.equal(hero(t,'opp').hp,38);assert.ok(t.power.used);
    if(bullet===1)assert.equal(t.mana,2);
    if(bullet===2)assert.equal(hero(t,'me').armor,9);
    if(bullet===3)assert.equal(t.opp[1].hp,s.opp[1].hp-1);
    if(bullet===4)assert.equal(t.me[1].atk,s.me[1].atk+2);
    if(bullet===5){
      assert.equal(t.choice.options.length,3);
      assert.equal(choose(t,t.choice.options[0]).hand[0].type,'SPELL');
    }
    if(bullet===6)assert.equal(t.me.length,3);
    if(bullet===7)assert.equal(t.hand.length,1);
  }
});

test('a policy can rank each current Reno bullet using the existing source card features',()=>{
  const v=vocabulary(lists),s=play(setup('WW_0700'),'WW_0700');
  const power=moves(s).find(m=>m.kind==='power');
  const act=encode(s,[power],v).acts[0];
  const t={...s,power:{...s.power,id:s.power.id==='WW_0700p1'?'WW_0700p2':'WW_0700p1'}};
  assert.notDeepEqual(encode(t,[{...power,id:t.power.id}],v).acts[0],act);
});

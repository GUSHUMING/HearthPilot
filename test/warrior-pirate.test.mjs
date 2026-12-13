import test from 'node:test';
import assert from 'node:assert/strict';
import {loadList,newGame,cardDb,rawCard,playout,rushPolicy} from '../src/selfplay.mjs';
import {apply,body,moves,handCard,hero,beginTurn} from '../src/sim.mjs';
import {encode,vocabulary} from '../src/selfplay-encode.mjs';
import {piratePool,pirate} from '../src/pirate-warrior.mjs';

const deck=loadList('warrior-pirate'),cards=cardDb();
const raw=(id,n)=>rawCard(cards[id],n);
const table=(hand=[],draw=[],board=[])=>{
  const s=newGame({lists:[deck,deck],seed:13});
  s.hand=hand.map((id,i)=>handCard(raw(id,500+i),true));
  s.deck=draw.map((id,i)=>raw(id,600+i));
  s.me.push(...board.map((id,i)=>({...body(raw(id,700+i),'me'),canAttack:true,maxAttacks:1})));
  s.mana=10;
  s.warpTracking=[...hand,...draw].includes('JAIL_421');
  return s;
};
const step=(s,kind,id,targetId)=>{
  const m=moves(s).find(m=>m.kind===kind&&m.id===id&&m.targetId===targetId);
  assert.ok(m,`missing ${kind} ${id} -> ${targetId}`);
  return apply(s,m).s;
};
const play=(s,i=0)=>step(s,'play',500+i);

test('pirate: random and Discover pools replay by seed and give distinct, playable vocabulary entries',()=>{
  const v=vocabulary([loadList('warrior-pirate-rage')]);
  assert.ok(piratePool.length>=27);
  assert.equal(new Set(piratePool.map(id=>cards[id].name)).size,piratePool.length);
  const hook=table(['CAP_105']),sky=table(['DRG_024']),recruit=table(['VAC_430']);
  const offered=new Set(),generated=new Set(),sets=new Set();
  for(let seed=1;seed<=512;seed++){
    const s={...hook,seed},t=play(s),opts=t.choice.options;
    assert.equal(new Set(opts).size,3);
    assert.deepEqual(opts,play(s).choice.options);
    sets.add([...opts].sort().join(','));
    for(const id of opts)offered.add(id);
    const skyId=play({...sky,seed}).hand[0].raw.cardId;
    assert.notEqual(skyId,'DRG_024');
    generated.add(skyId);
    const chain=play({...recruit,seed});
    assert.equal(chain.choice.kind,'recruitPirate');
    assert.ok(!chain.choice.options.includes('VAC_430'));
    const pick=step(chain,'choose',chain.choice.options[0]);
    assert.equal(pick.me.length,2);
    assert.equal(pick.hand[0].raw.cardId,chain.choice.options[0]);
  }
  assert.ok(sets.size>400);
  assert.deepEqual(offered,new Set(piratePool));
  assert.deepEqual(generated,new Set(piratePool.filter(id=>id!=='DRG_024')));
  for(const id of offered){
    const c=cards[id];
    assert.ok(c.collectible&&pirate(c)&&['WARRIOR','NEUTRAL'].includes(c.cardClass),id);
    assert.ok(v.index.has(c.name),id);
    const s=step({...hook,choice:{kind:'hookPirate',options:[id]}},'choose',id);
    const card=s.hand.find(c=>c.raw.cardId===id);
    assert.ok(card&&moves(s).some(m=>m.kind==='play'&&m.id===card.id),id);
    assert.ok(step(s,'play',card.id).me.some(b=>b.id===card.id),id);
  }
});

test('pirate: generated weapon battlecries use current attack, durability and other friendly Pirates',()=>{
  const armed=(id,board=[])=>play(table(['OG_312',id],[],board));
  for(const id of ['BAR_061','CFM_651','NEW1_024','OG_315']){
    const s=armed(id),t=play(s,1);
    assert.equal(t.weapon.atk,2);
    assert.equal(hero(t,'me').atk,2);
    assert.equal(t.weapon.durability,['BAR_061','CFM_651'].includes(id)?3:4);
    assert.equal(s.weapon.atk,1);
  }
  const lone=armed('OG_315');lone.me=lone.me.slice(0,1);
  assert.equal(play(lone,1).weapon.atk,1);
  for(const id of ['ICC_018','NEW1_018']){
    const s=armed(id);s.weapon.durability=2;
    const b=play(s,1).me.at(-1);
    assert.equal(b.atk,cards[id].attack+1);
    assert.equal(b.hp,cards[id].health+(id==='ICC_018'?2:0));
  }
});

test('pirate: generated attack and armor triggers apply once and temporary attack expires',()=>{
  const s=play(table(['SW_093'],['GVG_070'],['NX2_028','DED_519','SW_030']));
  const t=step(s,'attack',1,2);
  assert.equal(hero(t,'opp').hp,24);
  assert.equal(hero(t,'me').armor,4);
  assert.equal(t.hand[0].raw.cardId,'GVG_070');
  const u=step(t,'end');
  assert.equal(hero(u,'opp').armor,7);
  assert.equal(hero(u,'opp').atk,0);
});

test('pirate: every main card is playable and encodable, Hogger copies only other legendaries',()=>{
  assert.equal(Object.values(deck.cards).reduce((a,b)=>a+b),30);
  const v=vocabulary([deck]);
  assert.ok(v.index.has('Cannoneer'));
  const s=newGame({lists:[deck,deck]});
  for(const seat of [s,s.them]){
    const list=[...seat.deck,...seat.hand.map(c=>c.raw)].filter(c=>c.cardId!=='GAME_005');
    assert.equal(list.length,33);
    assert.equal(new Set(list.map(c=>c.entityId)).size,33);
    for(const id of ['CFM_637','CAP_106','JAIL_421','JAIL_384'])
      assert.equal(list.filter(c=>c.cardId===id).length,id==='JAIL_384'?1:2);
  }
  for(const id of Object.keys(deck.cards)){
    const t=table([id]),x=encode(t,moves(t),v);
    assert.ok([...x.obs,...x.acts.flat()].every(Number.isFinite),id);
    assert.equal(play(t).mana,10-cards[id].cost,id);
  }
});

test('pirate: hand and deck reinforcements keep IDs, obey the seven-body limit and fire Ship’s Cannon',()=>{
  const s=table(['NX2_050','DRG_056','DRG_056'],['CFM_637','CFM_637'],['TOY_518','GVG_075','GVG_075']);
  const t=play(s);
  assert.deepEqual(t.me.slice(4).map(b=>b.id),[500,501,502,600]);
  assert.ok(t.me.slice(4).every(b=>b.atk===cards[b.cardId].attack+1));
  assert.equal(t.deck[0].entityId,601);
  assert.equal(hero(t,'opp').hp,30-4*2*2);
  assert.equal(s.deck.length,2);
  assert.equal(s.hand.length,3);
});

test('pirate: Cannonmaster gives a card, Land Ho draws and summons, Hook discovers then summons',()=>{
  const first=play(table(['CAP_107']));
  assert.equal(first.hand[0].raw.cardId,'CAP_107t');
  assert.equal(first.me.length,2);
  const land=play(table(['CAP_102'],['OG_312','GVG_075']));
  assert.equal(land.hand.length,2);
  assert.deepEqual(land.me.slice(1).map(b=>b.cardId),['CAP_107t','CAP_107t']);
  const hook=play(table(['CAP_105']));
  assert.equal(new Set(hook.choice.options).size,3);
  for(const id of hook.choice.options){
    const t=step(hook,'choose',id);
    assert.equal(t.me.length,3);
    assert.equal(t.hand[0].raw.cardId,id);
    assert.ok(moves(t).some(m=>m.kind==='play'));
  }
});

test('pirate: Crowley and Engineer enhance the Cannoneer volley on the last weapon swing and at turn end',()=>{
  let s=play(play(table(['CAP_106','CAP_103'],[],['CAP_104'])),1);
  s.weapon.durability=1;
  const next=step(s,'attack',1,2);
  assert.equal(next.weapon,null);
  assert.equal(hero(next,'opp').hp,30-3-8);
  const end=step(next,'end');
  assert.equal(hero(end,'me').hp,30-3-8-8);
});

test('pirate: Roughhouser grows other attacking Pirates before combat, Engineer adds damage only',()=>{
  let s=table([],[],['VAC_938','CAP_104']);
  const atk=s.me[2].atk;
  s=step(s,'attack',701,2);
  assert.equal(s.me[2].atk,atk+1);
  assert.equal(s.me[2].hp,cards.CAP_104.health+1);
  assert.equal(hero(s,'opp').hp,30-atk-2);
  const old=s.me[1].atk;
  s=step(s,'attack',700,2);
  assert.equal(s.me[1].atk,old);
});

test('pirate: First Mate equips a fresh hook and Applause assigns one unique tribe per body',()=>{
  const s=play(table(['OG_312']));
  assert.equal(s.weapon.durability,3);
  assert.equal(hero(step(s,'attack',1,2),'opp').hp,29);
  const t=play(table(['ETC_372'],Array(9).fill('OG_312'),['CFM_637','CAP_107','OG_312','OG_312','NX2_050','GVG_075']));
  assert.equal(t.hand.length,5); // base, Demon, Draenei, Pirate, Amalgam
});

test('pirate: Warptooth counts distinct friendly damage, summons both copies with Charge and resets',()=>{
  const s=table(['TOY_518','JAIL_421'],['JAIL_421'],['YOD_022','GVG_075','VAC_938']);
  const t=play(s);
  assert.equal(t.warpHits.length,4);
  assert.equal(t.hand.length+t.deck.length,0);
  for(const id of [501,600])assert.ok(moves(t).some(m=>m.kind==='attack'&&m.id===id&&m.targetId===2));
  const u=play(table(['VAC_938','JAIL_421'],[],['YOD_022','YOD_022']));
  assert.equal(u.warpHits.length,3);
  assert.equal(u.hand[0].raw.cardId,'JAIL_421');
  u.deck=[raw('OG_312',990)];
  beginTurn(u);
  assert.deepEqual(u.warpHits,[]);
});

test('pirate: only the existing Skipper fires, before the hand and deck Pirates enter',()=>{
  const s=play(table(['YOD_022','DRG_056'],['CFM_637'],['YOD_022','CAP_104']));
  assert.deepEqual(s.me.slice(1).map(b=>b.cardId),['YOD_022','CAP_104','YOD_022','DRG_056','CFM_637']);
  assert.deepEqual(s.me.slice(1).map(b=>b.hp),[1,1,1,cards.DRG_056.health,cards.CFM_637.health]);
});

test('pirate: full games finish against both training decks in either seat',()=>{
  for(const rival of ['priest-shadow','warrior-control'])for(const lists of [[deck,loadList(rival)],[loadList(rival),deck]]){
    const game=playout(newGame({lists,seed:43}),rushPolicy(123));
    assert.notEqual(game.winner,null);
  }
});

test('pirate holdout: Cache buffs both weapon stats, Scamp pulls a Pirate, Captain aura falls off cleanly',()=>{
  const s=play(table(['BT_124'],['NX2_050','CAP_103']));
  const w=step(s,'play',601).weapon;
  assert.equal(w.atk,4);
  assert.equal(w.durability,3);
  let t=play(table(['SW_029','NEW1_027'],['GVG_075','CAP_107']));
  assert.equal(t.hand.at(-1).raw.cardId,'CAP_107');
  t=play(t,1);
  assert.equal(t.me[1].atk,3);
  assert.equal(t.me[1].hp,3);
  assert.equal(t.me[2].atk,3);
  t.me[2].hp=0;
  t=step(t,'power',t.power.id);
  assert.equal(t.me[1].atk,2);
  assert.equal(t.me[1].hp,2);
  const l=loadList('warrior-pirate-holdout');
  for(const id of Object.keys(l.cards))assert.ok(play(table([id])));
  assert.notEqual(playout(newGame({lists:[l,deck],seed:33}),rushPolicy(42)).winner,null);
});

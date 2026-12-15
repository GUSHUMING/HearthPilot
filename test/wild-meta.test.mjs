import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {mainDeck} from '../src/game-decks.mjs';
import {cardDb,loadList,newGame,rawCard,playout,randomPolicy,rushPolicy} from '../src/selfplay.mjs';
import {apply,body,costOf,handCard,hero,moves,modelOf} from '../src/sim.mjs';
import {Arena} from '../src/selfplay-env.mjs';
import {vocabulary,encode} from '../src/selfplay-encode.mjs';

const pool=JSON.parse(fs.readFileSync(new URL('../train/pools/wild-2026-12-14.json',import.meta.url))).decks;
const db=cardDb(),list=k=>loadList('wild427-'+k);
const raw=(k,i)=>rawCard(db[k],i);
const fixture=(keys,deck=[])=>{
 const s=newGame({lists:[list('miracle'),list('libram')],seed:9});
 return {...s,hasWild:true,mana:10,crystals:10,hand:keys.map((k,i)=>handCard(raw(k,10+i),true)),
  deck:deck.map((k,i)=>raw(k,40+i)),drawnNow:0};
};
const step=(s,m)=>{
 const act=moves(s).find(x=>Object.entries(m).every(([k,v])=>x[k]===v));
 assert.ok(act,'legal '+JSON.stringify(m));
 const t=apply(s,act).s;
 assert.ok(Number.isFinite(t.mana)&&t.mana>=0);
 return t;
};
const play=(s,id,targetId)=>step(s,{kind:'play',id,...(targetId?{targetId}:{})});

test('all ten distinct Wild lists round-trip their deck codes, have rules and complete games',()=>{
 assert.equal(pool.length,10);
 assert.equal(new Set(pool.map(x=>loadList(x.key).deckCode)).size,10);
 for(const [i,x] of pool.entries()){
  assert.equal(x.rank,i+1);assert.ok(x.games>=1000&&(!i||x.win<=pool[i-1].win));
  const l=loadList(x.key),decoded=mainDeck(l.deckCode);
  assert.equal(decoded.size,30);assert.equal(decoded.format,1);
  assert.equal(db[l.hero].dbfId,decoded.hero);
  assert.deepEqual(Object.fromEntries(Object.entries(l.cards).map(([k,n])=>[db[k].dbfId,n])),Object.fromEntries(decoded.cards));
  for(const k of Object.keys(l.cards))assert.ok(modelOf({game:{},full:true,additive:true,hasWild:true},handCard(raw(k,1),true)),k);
  for(let j=0;j<4;j++){
   const seed=427090+i*4+j,lists=[l,loadList('warlock-discard')];
   if(j%2)lists.reverse();
   const r=playout(newGame({lists,seed}),j<2?randomPolicy(seed):rushPolicy(seed));
   assert.notEqual(r.winner,null);
  }
 }
});

test('Aya gets the Coin under both training seatings and Questline starts in hand',()=>{
 const lists=[list('miracle'),list('guidance')];
 const a=new Arena({lists,swap:true,n:4,seed:1});
 for(const t of a.tables){
  assert.deepEqual(t.seats,[1,0]);assert.ok(t.s.hand.some(c=>c.raw.cardId==='SW_433'));
  assert.ok(t.s.them.hand.some(c=>c.raw.cardId==='GAME_005'));
 }
});

test('Preparation, Swindle, Shadow of Demise and draw discounts stay with one player',()=>{
 let s=fixture(['EX1_145','DMF_515','RLK_567','TOY_519','KAR_711'],['GDB_137','SW_448']);
 assert.ok(!moves(s).some(x=>x.id===12));
 s=play(s,10);assert.equal(costOf(s,s.hand[0]),0);
 assert.equal(s.hand.find(x=>x.id===12).raw.cardId,'EX1_145');
 s=play(s,11);
 assert.equal(s.hand.find(x=>x.id===12).raw.cardId,'DMF_515');
 assert.equal(costOf(s,s.hand.find(x=>x.id===13)),6);
 assert.equal(costOf(s,s.hand.find(x=>x.id===14)),10);
 assert.equal(s.mana,10);
});

test('Libram of Divinity only returns at zero mana and Wisdom returns on death',()=>{
 let s=fixture(['BT_020','GDB_138','BT_025','GDB_726']);
 s=play(s,10);s=play(s,13);assert.equal(s.librams,2);
 s.librams=4;s=play(s,11,10);s=play(s,12,10);
 assert.equal(s.me.find(b=>b.id===10).atk,5);
 s.me.find(b=>b.id===10).hp=0;
 s=step(s,{kind:'end'});
 assert.deepEqual(s.them.hand.map(c=>c.raw.cardId).sort(),['BT_025','GDB_138']);
});

test('Razorscale applies a cost floor after discounts, Ghosts make a real Reborn token',()=>{
 let s=fixture(['TTN_924','EX1_145','CAP_802','GIL_203']);
 s=play(s,10);
 assert.equal(costOf(s,s.hand[0]),2);
 s=play(s,12);
 assert.ok(s.me.some(b=>b.cardId==='CAP_802t'&&b.reborn));
 assert.equal(s.hand.filter(c=>c.follow).length,1);
 const tag=s.hand.find(c=>c.follow);
 s=play(s,tag.id);
 assert.equal(s.me.filter(b=>b.cardId==='CAP_802t').length,2);
});

test('questline stages use the cost paid, final reward shuffles a playable lethal shard',()=>{
 let s=fixture(['SW_433','BT_020','TTN_924','TTN_924','TTN_924','TTN_924','TTN_924','TTN_924']);
 s=play(s,10);
 for(let i=2;i<=8;i++){
  const c=s.hand.find(x=>x.id===i+9);c.cost=i;s.mana=10;
  s.me=s.me.filter(b=>b.type==='HERO');
  s=play(s,c.id);
 }
 const x=s.hand.find(c=>c.raw.cardId==='SW_433t3');assert.ok(x);
 s.mana=10;s=play(s,x.id);assert.equal(s.deck[0].cardId,'SW_433t3a');
 s.mana=10;s.hand=[handCard(s.deck[0],true)];s=play(s,s.hand[0].id);
 assert.equal(hero(s,'opp').hp,0);
});

test('Shadowstep on a generated Dancer has a finite cost and does not mutate the parent state',()=>{
 let s=fixture(['ETC_076','EX1_144','BT_020']);
 s=play(s,12);const t=play(s,10,12),d=t.me.find(b=>b.cardId==='ETC_076t');
 assert.ok(d?.rushOnly);assert.ok(s.me.some(b=>b.id===12));
 const r=play(t,11,d.id);
 assert.ok(r.hand.every(c=>Number.isFinite(costOf(r,c))));
});

test('fixed vocabulary for an existing network keeps evaluation input sizes stable',()=>{
 const lists=[list('miracle'),list('libram')],old=['The Coin','Aqir Goliath'];
 const a=new Arena({lists,n:1,seed:27,names:old});
 assert.deepEqual(a.dims.names,old);
 const v=vocabulary(lists,db,{names:old}),s=a.tables[0].s;
 assert.equal(encode(s,moves(s),v).obs.length,a.dims.obs);
});

test('Army cannot loop forever on Sheep and Dinomancer without a Boar',()=>{
 let s=fixture(['BE_017']);
 s.mana=30;s=play(s,10);
 s.lostMinions=[raw('BE_017',501)];
 s.grave=['GVG_076','UNG_830'].map((key,i)=>body(raw(key,510+i),'me'));
 for(let i=0;i<6;i++){
  const b=s.me.find(x=>x.cardId==='BE_017'&&!x.nzothUsed);
  assert.ok(b);
  s=step(s,{kind:'use',id:b.id,targetId:'BE_017t5'});
  s=step(s,{kind:'use',id:b.id,targetId:'BE_017t4'});
  s=step(s,{kind:'choose',id:s.me.find(x=>x.cardId==='GVG_076').id});
 }
 assert.ok(!moves(s).some(m=>m.targetId==='BE_017t5'));
 assert.ok(moves(s).some(m=>m.kind==='end'));
 s.grave=[...s.grave,body(raw('SW_075',513),'me')];
 assert.ok(moves(s).some(m=>m.targetId==='BE_017t5'));
});

test('Wild rules and legacy generation pools have separate card model caches',()=>{
 const c=handCard(raw('SW_433',514),true);
 const s=fixture([]);
 assert.ok(modelOf(s,c));
 assert.equal(modelOf({...s,hasWild:false},c),null);
 assert.ok(modelOf(s,c));
});

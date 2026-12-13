import test from 'node:test';
import assert from 'node:assert/strict';
import {cardDb,rawCard,newGame,loadList} from '../src/selfplay.mjs';
import {apply,handCard,body,hero,moves} from '../src/sim.mjs';
const raw=(id,k)=>rawCard(cardDb()[id],k);
function setup(...ids){
  const s=newGame({lists:['warlock-highlander','warlock-boar'].map(loadList),seed:72});
  s.hand=ids.map((id,k)=>handCard(raw(id,700+k),true));
  s.mana=10;
  return s;
}
function add(s,id,side='opp',hp=1){
  const b=body(raw(id,900+s.me.length+s.opp.length),side);
  b.hp=hp;s[side].push(b);
  return b.id;
}
function cast(s,targetId){
  const m=moves(s).find(x=>x.kind==='play'&&x.id===700&&x.targetId===targetId);
  assert.ok(m,s.hand[0].name);
  return apply(s,m).s;
}
test('Darkbomb tutors only a Shadow spell on kill, Shadow Rounds chains only on kills',()=>{
  const s=setup('GVG_015');
  s.deck=[raw('LOE_011',1001),raw('ICC_041',1002)];
  const target=add(s,'LOE_011');
  assert.equal(cast(s,target).hand[0].raw.cardId,'ICC_041');
  assert.equal(cast(s,hero(s,'opp').id).hand.length,0);
  const r=setup('JAIL_515'),first=add(r,'LOE_011');
  add(r,'LOE_011','opp',3);
  assert.equal(cast(r,first).opp.at(-1).hp,1);
  assert.equal(r.opp.at(-1).hp,3);
});
test('Mortal Eradication heals per kill, Dark Skies scales with hand, Cataclysm clears and discards',()=>{
  const s=setup('TTN_460');
  hero(s,'me').hp=5;
  add(s,'LOE_011');add(s,'LOE_011');add(s,'LOE_011','me');
  const t=cast(s);
  assert.equal(hero(t,'me').hp,9);assert.equal(t.me.length,2);
  const r=setup('DRG_204','ICC_041','LOE_011');
  add(r,'LOE_011','me',4);
  assert.equal(cast(r).me.at(-1).hp,1);
  const u=setup('LOOT_417','LOE_011','LOE_011','LOE_011');
  add(u,'LOE_011');add(u,'LOE_011','me');
  const v=cast(u);
  assert.equal(v.me.length+v.opp.length,2);assert.equal(v.hand.length,1);assert.equal(v.discardCount,2);
});
test('Deathwarden suppresses sheep while alive and DarKhan drains at the end of the controller turn',()=>{
  const s=setup('GVG_015');
  add(s,'YOP_012','me',4);
  assert.equal(cast(s,add(s,'GVG_076')).me.at(-1).hp,4);
  const r=setup('RLK_539');
  hero(r,'me').hp=6;
  const v=apply(cast(r),{kind:'end'}).s;
  assert.equal(hero(v,'opp').hp,12);
  assert.equal(hero(v,'me').hp,24);
});

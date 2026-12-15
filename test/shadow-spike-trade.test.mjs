import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {shadowPreserveGuard} from '../src/ladder-tactics.mjs';
import {guardPick,GUARD_QUESTIONS} from '../src/net-guards.mjs';
import {prepare} from '../src/choose.mjs';

const fixtures=JSON.parse(readFileSync(new URL('./fixtures/shadow-ranked1215.json',import.meta.url)));
function scenario(id='spike'){
  const {state,options}=structuredClone(fixtures.find(f=>f.id===id));
  const find=(board,type)=>board.find(c=>c.CARDTYPE===type);
  const pick=options.find(a=>a.id===(id==='sear'?'o3t1':'o2t0'));
  return {state,options,pick,check:()=>shadowPreserveGuard(state,options,pick),
    target:find(state.opponent.board,'MINION'),foe:find(state.opponent.board,'HERO'),
    attacker:state.me.board.find(c=>c.entityId===(id==='sear'?pick.entityId:54)),power:find(state.me.board,'HERO_POWER')};
}
test('ranked 20: spend the taxed two mana on Mind Sear with Needle and preserve the 3/1',()=>{
  const {state,options,pick}=scenario('sear');
  const chosen=guardPick(state,options,pick);
  assert.equal(chosen.guard,'shadow_preserve_attacker');
  assert.equal(chosen.action.id,'o1t2');
  assert.ok(options.includes(chosen.action));
  assert.equal(GUARD_QUESTIONS[chosen.guard].length,2);
});
test('ranked 90: Spike the sole Taunt before face, even with a pending spell echo',()=>{
  const {state,options,pick}=scenario();
  assert.equal(guardPick(state,options,pick).action.id,'o2t3');
  assert.equal(prepare(state,options).lethal,undefined);
});
test('use Spike for a losing exchange with spare mana and a legal face swing',()=>{
  const {state,options,check}=scenario('sear');
  state.me.hand=[];state.me.handCount=0;
  options.splice(1,2);
  assert.equal(check().action.id,'o2t4');
  state.me.mana=1;
  assert.equal(check(),null);
  state.me.mana=2;
  options.splice(options.findIndex(a=>a.id==='o3t0'),1);
  assert.equal(check(),null);
});
test('keep the original decision for competing development and for a surviving attacker',()=>{
  const {state,attacker,check}=scenario('sear');
  state.me.board=state.me.board.filter(c=>c.CARDTYPE!=='WEAPON');
  assert.equal(check(),null);
  state.me.hand=[];
  attacker.HEALTH=4;
  assert.equal(check(),null);
});
test('skip other blockers, death triggers, protected targets, missing actions and secrets',()=>{
  for(const change of [
    x=>x.state.opponent.board.push({...x.target,entityId:123}),
    x=>x.state.opponent.secretCount=1,x=>x.target.TAUNT=0,x=>x.target.DAMAGE=3,
    x=>x.target.DIVINE_SHIELD=1,x=>x.target.REBORN=1,x=>x.target.IMMUNE=1,
    x=>x.target.DEATHRATTLE=1,x=>x.target.ELUSIVE=1,x=>x.attacker.FROZEN=1,
    x=>x.attacker.cardId='WW_331',x=>x.attacker.DIVINE_SHIELD=1,x=>x.power.EXHAUSTED=1,
    x=>x.options.splice(3,1),x=>x.attacker.ATK=1,x=>x.state.me.heroClass='WARLOCK'
  ]){
    const x=scenario();change(x);
    assert.equal(x.check(),null,String(change));
  }
});
test('do not redirect direct lethal to the Taunt',()=>{
  const {state,options,foe,pick,check}=scenario();
  foe.DAMAGE=foe.HEALTH-2;
  assert.equal(check(),null);
  assert.equal(guardPick(state,options,pick),null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pirateCannonLethal} from '../src/ladder-tactics.mjs';
import {loadDecisionEngine} from '../src/planner-version.mjs';
import {cardDb,loadList,newGame,rawCard} from '../src/selfplay.mjs';
import {apply,moves,hero,body,handCard} from '../src/sim.mjs';

const {prepare,constrainActions}=await loadDecisionEngine();
const fixture=JSON.parse(readFileSync(new URL('./fixtures/pirate-cannon-lethal.json',import.meta.url)));
function setup(t,deck='warrior-pirate'){
  const old=process.env.JEV_DECK;
  t.after(()=>{if(old==null)delete process.env.JEV_DECK;else process.env.JEV_DECK=old});
  process.env.JEV_DECK=deck;
  const {state,options}=structuredClone(fixture);
  const gun=state.me.board.at(-1),foe=state.opponent.board[0];
  return {state,options,gun,foe,check:()=>pirateCannonLethal(state,options)};
}
for(const deck of ['warrior-pirate','warrior-pirate-rage']){
  test(deck+' lethal: Mistake is a Pirate even when the live menu supplies no race',t=>{
    const {state,options}=setup(t,deck);
    const actions=constrainActions(state,options);
    assert.ok(actions.some(a=>a.entityId===32));
    for(const planner of [false,true]){
      const p=prepare(state,actions,{planner});
      assert.equal(p.lethal.source,'pirate_cannon_lethal');
      assert.equal(p.decisionPolicy.source,p.lethal.source);
      assert.equal(p.lethal.action,options[1]);
      assert.deepEqual(p.lethal.proof,{actions:['o1'],damage:2,enemyHealth:1});
      assert.deepEqual(p.rest,[]);
    }
    const retry=prepare(state,actions.filter(a=>a.id!=='o1'));
    assert.equal(retry.lethal.action,options[2]);
  });
}
test('simulated Ship’s Cannon fires once for Mistake, without the Pirate-only Engineer bonus',()=>{
  const db=cardDb(),list=loadList('warrior-pirate');
  const s=newGame({lists:[list,list],seed:33});
  s.deck=[];s.mana=2;
  s.hand=[handCard(rawCard(db.NX2_050,51),true)];
  for(const [i,id] of ['JAIL_421','CAP_104','CFM_637','GVG_075'].entries())
    s.me.push(body(rawCard(db[id],40+i),'me'));
  assert.equal(db.NX2_050.race,'ALL');
  const m=moves(s).find(a=>a.kind==='play'&&a.id===51);
  const after=apply(s,m).s;
  assert.equal(hero(s,'opp').hp-hero(after,'opp').hp,2);
  assert.equal(after.mana,1);
});
test('check armor, available slots, distinct copies, current costs and the refreshed menu',t=>{
  const {state,foe,options,check}=setup(t);
  foe.ARMOR=3;
  assert.deepEqual(check().proof,{actions:['o1','o2'],damage:4,enemyHealth:4});
  state.me.hand[3].COST=2;
  assert.equal(check(),null);
  state.me.hand[3].COST=1;
  state.me.board.push({CARDTYPE:'LOCATION'},{CARDTYPE:'MINION',DORMANT:1});
  assert.equal(check(),null);
  foe.ARMOR=1;
  assert.equal(check().proof.damage,2);
  options.splice(1,2);
  assert.equal(check(),null);
});
test('an affordable cannon from hand is a setup, never a queued follow-up',t=>{
  const {state,gun,options,check}=setup(t);
  state.me.board.pop();
  state.me.hand.push(gun);state.me.handCount++;
  options.push({id:'o4',type:'POWER',entityId:gun.entityId,option:4});
  assert.equal(check(),null);
  state.me.mana=3;
  const p=prepare(state,constrainActions(state,options));
  assert.equal(p.lethal.action.id,'o4');
  assert.deepEqual(p.lethal.proof.actions,['o4','o1']);
  assert.deepEqual(p.rest,[]);
});
test('multiple cannons and Captain Crowley use only shots that fit on board',t=>{
  const {state,foe,gun,check}=setup(t);
  state.me.board.push({...gun,entityId:99});
  foe.ARMOR=3;
  assert.equal(check().proof.actions.length,1);
  state.me.hand[1].cardId='CAP_106';state.me.hand[1].COST=5;
  state.me.hand[3].cardId='JAIL_421';state.me.mana=5;
  foe.ARMOR=7;
  assert.equal(check().proof.damage,8);
  foe.ARMOR=8;
  assert.equal(check(),null);
});
test('do not prove lethal through uncertainty, split shots, a disabled cannon or a non-Pirate',t=>{
  for(const change of [
    x=>x.state.opponent.board.push({CARDTYPE:'MINION',STEALTH:1}),
    x=>x.state.opponent.secretCount=1,x=>x.state.opponent.uncertainDamageEffects=true,
    x=>x.foe.IMMUNE=1,x=>x.foe.DIVINE_SHIELD=1,x=>x.foe.ARMOR=4,
    x=>x.gun.DORMANT=1,x=>x.gun.SILENCED=1,x=>x.gun.DAMAGE=3,
    x=>x.state.me.board.push({CARDTYPE:'MINION',cardId:'YOD_022'}),
    x=>x.state.me.hand.forEach(c=>c.cardId='JAIL_421'),
    x=>x.state.me.mana=0,x=>x.state.choice={type:'GENERAL'},
    x=>x.options.forEach(a=>a.targetId=60),x=>x.state.me.heroClass='PRIEST'
  ]){
    const x=setup(t);
    change(x);
    assert.equal(x.check(),null,String(change));
  }
});
test('control warrior is out of scope and a direct winning attack remains first',t=>{
  const {state,options,check}=setup(t,'warrior-control');
  assert.equal(check(),null);
  process.env.JEV_DECK='warrior-pirate';
  const swing={type:'POWER',id:'o4t0',entityId:40,targetId:60};
  state.me.board[2].EXHAUSTED=0;
  const p=prepare(state,[...options,swing]);
  assert.equal(p.forced.source,'forced_lethal');
  assert.equal(p.forced.action,swing);
});

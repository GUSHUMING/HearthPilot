import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {volley,splitVolley,weaponTrade} from '../src/pirate-damage.mjs';
import {pirateWeaponLines,pirateVolleyLethal,pirateWeaponGuard} from '../src/ladder-tactics.mjs';
import {guardPick} from '../src/net-guards.mjs';
import {prepare} from '../src/choose.mjs';
import {constrainActions} from '../src/policy.mjs';
import {loadList,newGame,rawCard,cardDb} from '../src/selfplay.mjs';
import {apply,moves,hero,handCard,body} from '../src/sim.mjs';
import {provenLethal} from '../src/selfplay-tactics.mjs';
import {deckEvent} from '../src/reward-aggro.mjs';
const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/pirate-weapon-1215.json',import.meta.url)));
const fx=id=>structuredClone(fixtures.find(f=>f.id===id));
const db=cardDb(),raw=(id,n)=>rawCard(db[id],n);
process.env.JEV_DECK='warrior-pirate';

test('archived fourth game: the live options contain both Mistakes and Armor Up',()=>{
  const {state,options,pick}=fx('lethal');
  const p=prepare(state,constrainActions(state,options));
  assert.equal(p.lethal.source,'pirate_cannon_lethal');
  assert.notEqual(p.lethal.action.id,pick);
  assert.equal(state.me.hand.find(c=>c.entityId===p.lethal.action.entityId).cardId,'NX2_050');
  assert.equal(p.lethal.proof.damage,2);
});
test('archived first game: the second Distributor is affordable before the captain',()=>{
  const {state,options,pick}=fx('captain');
  assert.equal(guardPick(state,options,options.find(a=>a.id===pick)).action.id,'o4');
});
test('archived third game: do not lose 3 life for a hit still out of range',()=>{
  const {state,options,pick}=fx('hook');
  const hit=options.find(a=>a.id===pick);
  assert.equal(pirateWeaponGuard(state,options,hit).action.id,'o2t1');
  state.me.mana=1;
  assert.equal(pirateWeaponGuard(state,options,hit),null);
  state.me.mana=3;state.me.board.find(c=>c.CARDTYPE==='HERO').DAMAGE=25;
  assert.equal(pirateWeaponGuard(state,options,hit),null);
});
test('prefer a safe hero trade that preserves a live attacker, never a fatal swing',()=>{
  const {state,options,pick}=fx('save');
  const hit=options.find(a=>a.id===pick);
  assert.equal(pirateWeaponGuard(state,options,hit).action.id,'o1t1');
  const me=state.me.board.find(c=>c.CARDTYPE==='HERO');
  me.DAMAGE=27;
  assert.equal(pirateWeaponGuard(state,options,hit),null);
  me.ARMOR=12;
  assert.equal(pirateWeaponLines(state,options).trade.paid,0);
  assert.equal(pirateWeaponGuard(state,options,hit).action.id,'o1t1');
});
test('volley recomputes random targets and overkill after each hit',()=>{
  assert.deepEqual(volley(2,1,1),{shots:4,hit:2,damage:8});
  assert.deepEqual(splitVolley(2,2,1),{face:2.5,guaranteed:2,clear:0.75});
  assert.equal(splitVolley(8,1,2).clear,247/256);
  assert.equal(splitVolley(8,1,2).face,6+10/256);
  const t=weaponTrade({swing:3,life:22,armor:0,retaliation:3,enemyHp:2,shots:8,hit:1});
  assert.equal(t.after,19);assert.equal(t.faceCost,1+10/256);
  assert.ok(t.value<0);
});
test('last durability still triggers a volley, then the end-turn volley, without queueing',()=>{
  const {state,options}=fx('setup');
  const foe=state.opponent.board[0];
  foe.DAMAGE=foe.HEALTH-11;
  const p=prepare(state,constrainActions(state,options));
  assert.equal(p.lethal.action.id,'o3');
  assert.equal(p.lethal.proof.damage,11);
  assert.deepEqual(p.rest,[]);
  foe.DAMAGE--;
  assert.equal(pirateVolleyLethal(state,options),null);
  const swing=options.find(a=>a.id==='o5t0');
  assert.equal(pirateWeaponGuard(state,options,swing).action.id,'o3');
});
test('a guaranteed kill on the last blocker funnels all shots, while a split is not a proof',()=>{
  const {state,options}=fx('setup');
  const me=state.me.board.find(c=>c.CARDTYPE==='HERO'),foe=state.opponent.board[0];
  state.me.board.push(raw('CAP_107t',301),raw('CAP_107t',302),raw('CAP_106',303));
  state.opponent.board.push(raw('DRG_024',304));
  const trade={id:'trade',type:'POWER',entityId:me.entityId,targetId:304};
  options.push(trade);
  foe.DAMAGE=foe.HEALTH-8;
  assert.equal(pirateVolleyLethal(state,options).action,trade);
  foe.ARMOR=1;
  assert.equal(pirateVolleyLethal(state,options),null);
  foe.ARMOR=0;
  for(const flag of ['DIVINE_SHIELD','REBORN','LIFESTEAL','DEATHRATTLE']){
    state.opponent.board.at(-1)[flag]=1;
    assert.equal(pirateVolleyLethal(state,options),null);
    delete state.opponent.board.at(-1)[flag];
  }
  state.opponent.board.pop();
  const proof=pirateVolleyLethal(state,options);
  assert.equal(proof.proof.damage,11);
  state.me.board=state.me.board.filter(c=>c.CARDTYPE!=='WEAPON');
  assert.equal(pirateVolleyLethal(state,options),null);
  foe.DAMAGE=foe.HEALTH-4;
  assert.equal(pirateVolleyLethal(state,options).action.type,'END_TURN');
  state.opponent.secretCount=1;
  assert.equal(pirateVolleyLethal(state,options),null);
});
function scene(hand,units=[]){
  const deck=loadList('warrior-pirate'),s=newGame({lists:[deck,deck],seed:42});
  s.hand=hand.map((id,i)=>handCard(raw(id,80+i),true));
  s.deck=[];s.mana=10;
  s.me.push(...units.map((id,i)=>body(raw(id,90+i),'me')));
  return s;
}
function take(s,kind,id,targetId){
  const legal=moves(s),m=legal.find(a=>a.kind===kind&&a.id===id&&a.targetId===targetId);
  assert.ok(m);
  const r=apply(s,m);
  return {s:r.s,event:deckEvent(s,legal,m,r,{},'warrior-pirate')};
}
test('training identifies deterministic shots without reading a random roll',()=>{
  const s=scene(['NX2_050'],['GVG_075']);
  hero(s,'opp').hp=1;
  assert.equal(provenLethal(s,moves(s)),true);
  const hit=take(s,'play',80);
  assert.equal(hit.s.seed,s.seed);
  s.opp.push(body(raw('DRG_024',377),'opp'));
  assert.equal(provenLethal(s,moves(s)),false);
  assert.notEqual(take(s,'play',80).s.seed,s.seed);
});
test('training gives credit for building a volley before swinging',()=>{
  let s=scene(['CAP_103','CAP_106']);
  s=take(s,'play',80).s;s=take(s,'play',81).s;
  const r=take(s,'attack',1,2);
  assert.equal(r.event,'burnGain');
  assert.equal(hero(r.s,'opp').hp,23);
  hero(s,'opp').hp=7;
  assert.equal(provenLethal(s,moves(s)),true);
});
test('training rewards a safe hero removal, but not the same risk at low life',()=>{
  let s=scene(['OG_312']);
  s=take(s,'play',80).s;
  s.opp.push(body(raw('CAP_107t',401),'opp'));
  assert.equal(take(s,'attack',1,401).event,'cleanTrade');
  hero(s,'me').hp=6;
  assert.equal(take(s,'attack',1,401).event,null);
});

test('live Pirate nets retire ordering guards only after passing every question for them',async()=>{
  const {runDeck,guardStatus}=await import('../src/regress.mjs');
  const prior=process.env.JEV_DECK;
  try{
    for(const deck of ['warrior-pirate','warrior-pirate-rage']){
      process.env.JEV_DECK=deck;
      const status=guardStatus(runDeck(deck,{f881:false}));
      assert.ok(status.length>=2);
      for(const g of status)assert.equal(g.retired,g.retirable,deck+' '+g.guard);
    }
  }finally{process.env.JEV_DECK=prior}
});

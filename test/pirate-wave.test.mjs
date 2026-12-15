import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pirateWave,pirateWaveGuard} from '../src/ladder-tactics.mjs';
import {guardPick} from '../src/net-guards.mjs';
import {constrainActions} from '../src/policy.mjs';
import {newGame,loadList,cardDb,rawCard} from '../src/selfplay.mjs';
import {apply,body,moves,handCard,hero} from '../src/sim.mjs';

const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/pirate-wave-1215.json',import.meta.url)));
const fx=name=>structuredClone(fixtures.find(x=>x.id===name));
const db=cardDb(),raw=(id,i)=>rawCard(db[id],i);
const deck=process.env.JEV_DECK='warrior-pirate-rage';
const model=deck+'-0.1.0+E435';
const action=(r,id=r.pick)=>r.options.find(a=>a.id===id);
const guard=(r,id)=>guardPick(r.state,r.options,action(r,id),[],{model});
const wave=(r,id)=>pirateWave(r.state,action(r,id));

test('first turn: six friendly hits, both Patches die, second Skipper does not fire itself',()=>{
  const r=fx('opening');
  assert.equal(r.state.me.warptoothsSpent,undefined);
  for(const id of ['o1','o2']){
    const w=wave(r,id);
    assert.deepEqual(w.waves,[1]);
    assert.equal(w.friendlyHits,6);
    assert.deepEqual(w.own.map(c=>c.cardId),['CFM_637','CFM_637']);
    assert.equal(w.enemy.length,2);
    assert.equal(pirateWaveGuard(r.state,r.options,action(r,id)),null);
  }
});
test('Power menu 30: sweep before wasting a 3-attack weapon on a 1/1',()=>{
  const r=fx('axe');
  const w=wave(r,'o1s0');
  assert.deepEqual(w.enemy.map(c=>c.entityId),[118,119]);
  assert.deepEqual(w.own,[]);
  assert.equal(guard(r).action.id,'o1s0');
  assert.equal(guard(r,'o2t0'),null);
  assert.equal(guard(r,'o2t3'),null);
  const cast=action(r,'o1s0');
  cast.targetId=62;
  assert.equal(wave(r,cast.id),null);
  assert.equal(guard(r),null);
});
test('Power menu 37: Jam Session keeps its target, and weapon priority leaves ready attackers available',()=>{
  const r=fx('jam');
  const legal=constrainActions(r.state,r.options);
  assert.ok(legal.some(a=>a.entityId===55&&a.targetId===62));
  assert.ok(legal.some(a=>a.entityId===62&&a.targetId===68));
  r.state.me.board.at(-1).DAMAGE=2;
  const w=wave(r,'o1t0');
  assert.deepEqual(w.own,[]);
  assert.equal(w.friendlyHits,0);
  assert.equal(wave(r,'o2').own[0].entityId,62);
});
test('Power menu 46: the two new Cannoneers die with Warptooth, captain and Skipper survive',()=>{
  const r=fx('captain'),w=wave(r);
  assert.equal(r.state.me.warptoothsSpent,true);
  assert.equal(w.tokens,2);
  assert.equal(w.played,false);
  assert.equal(w.own.length,0);
  assert.equal(w.enemy[0].cardId,'JAIL_421');
  assert.equal(w.friendlyHits,4);
  assert.equal(guard(r).action.id,'o3t1');
  // Even though the 4/4 survives the 3/1, a second decision must not
  // immediately throw both Cannoneers into its remaining health.
  const after=fx('hold');
  assert.equal(guard(after).action.id,'o2');
  after.options=after.options.filter(a=>a.id!=='o2');
  assert.equal(guard(after).action.type,'END_TURN');
  delete after.state.me.warptoothsSpent;
  assert.equal(guard(after),null);
});
test('when Skipper can die in combat, use the trade before Crowley',()=>{
  const r=fx('trade');
  assert.equal(guard(r).action.id,'o3t1');
  assert.equal(guard(r,'o3t0').action.id,'o3t1');
  const lethal=fx('trade');
  lethal.state.opponent.board.find(c=>c.CARDTYPE==='HERO').DAMAGE=29;
  assert.equal(guard(lethal,'o3t0'),null);
  r.state.me.board.at(-1).DIVINE_SHIELD=1;
  assert.equal(guard(r),null);
  delete r.state.me.board.at(-1).DIVINE_SHIELD;
  r.state.me.board.push(raw('VAC_938',902));
  delete r.state.me.warptoothsSpent;
  assert.equal(guard(r),null);
  const first=fx('before');
  assert.equal(guard(first).action.id,'o1');
  first.state.me.mana=5;
  assert.equal(guard(first),null);
});
test('do not hold the captain over immediate cannon damage, possible Warptooth or a survival play',()=>{
  for(const mutate of [
    s=>s.me.board.push(raw('GVG_075',900)),
    s=>delete s.me.warptoothsSpent,
    s=>s.me.board.find(c=>c.CARDTYPE==='HERO').DAMAGE=27,
    s=>s.opponent.secretCount=1
  ]){
    const r=fx('hold');mutate(r.state);assert.equal(guard(r),null);
  }
});
test('use the last swing before Skipper dies, or use a spare minion before Crowley',()=>{
  assert.equal(guard(fx('attack')).action.id,'o3t0');
  const r=fx('cannon');
  assert.equal(guard(r).action.id,'o4');
  delete r.state.me.warptoothsSpent;
  assert.equal(guard(r),null);
  r.state.me.warptoothsSpent=true;r.state.me.mana=5;
  assert.equal(guard(r),null);
});
test('Skipper clears both 1/1s before a trade, with no override for shield, secret or missing trigger',()=>{
  const r=fx('setup');
  assert.equal(guard(r).action.id,'o1');
  for(const mutate of [
    x=>x.opponent.board.find(c=>c.entityId===118).DIVINE_SHIELD=1,
    x=>x.me.board.at(-1).SILENCED=1,
    x=>x.me.board.at(-1).DORMANT=1,
    x=>x.opponent.secretCount=1,
    x=>x.opponent.uncertainDamageEffects=true,
    x=>x.me.mana=0,
  ]){
    const v=fx('setup');mutate(v.state);assert.equal(guard(v),null);
  }
});
test('only hold a destructive play when the board is clear and both Warptooths were spent',()=>{
  const r=fx('setup');
  r.options=r.options.slice(0,2);r.pick='o1';
  r.state.opponent.board=r.state.opponent.board.filter(c=>c.CARDTYPE!=='MINION');
  r.state.me.board.push(raw('CAP_107t',201),raw('CFM_637',202));
  assert.equal(guard(r).action.type,'END_TURN');
  delete r.state.me.warptoothsSpent;
  assert.equal(guard(r),null);
});
test('live wave and full simulator agree about surviving sources, engineer bonus and Battlecry tokens',()=>{
  const list=loadList(deck);
  for(const before of [['YOD_022'],['YOD_022','YOD_022'],['YOD_022','CAP_104'],['YOD_022','YOD_022','CAP_104']]){
    for(const play of ['YOD_022','TOY_518','CAP_104','CAP_106','GVG_075']){
      for(const hp of [1,2,3]){
        const s=newGame({lists:[list,list],seed:9});
        s.warpTracking=false;s.deck=[];s.mana=10;
        const mine=before.map((id,i)=>({...raw(id,300+i),DAMAGE:3-hp}));
        const opp=[raw('CAP_107t',400),raw('CAP_104',401)];
        const card=raw(play,500);
        s.me.push(...mine.map(c=>body(c,'me')));s.opp.push(...opp.map(c=>body(c,'opp')));
        s.hand=[handCard(card,true)];
        const w=pirateWave({me:{heroClass:'WARRIOR',board:mine,hand:[card],mana:10},opponent:{board:opp}},
          {type:'POWER',entityId:500});
        const t=apply(s,moves(s).find(m=>m.id===500)).s;
        assert.equal(hero(t,'opp').hp,hero(s,'opp').hp);
        const gone=(xs,ys)=>xs.filter(x=>!ys.some(y=>y.id===x.entityId));
        assert.deepEqual(w.own,gone(mine,t.me));
        assert.deepEqual(w.enemy,gone(opp,t.opp));
        assert.equal(w.played,!t.me.some(b=>b.id===500));
        assert.equal(w.tokens,play==='CAP_106'?2:0);
      }
    }
  }
});

test('second batch game 1: Jam Session saves the 1/1 Skipper and kills all five enemies',()=>{
  const r=fx('wipe'),w=wave(r,'o1t0');
  assert.equal(w.enemy.length,5);
  assert.equal(w.friendlyHits,0);
  assert.ok(constrainActions(r.state,r.options).some(a=>a.id==='o1t0'));
  for(const id of [r.pick,'o2','o4t0'])assert.equal(guard(r,id).action.id,'o1t0');
  assert.equal(guard(r,'o1t0'),null);
  const list=loadList(deck);
  const s=newGame({lists:[list,list],seed:9});
  s.warpTracking=false;s.deck=[];s.mana=3;
  s.me.push(...r.state.me.board.filter(c=>c.CARDTYPE==='MINION').map(c=>body(c,'me')));
  s.opp.push(...r.state.opponent.board.filter(c=>c.CARDTYPE==='MINION').map(c=>body(c,'opp')));
  s.hand=[handCard(raw('JAM_013',39),true)];
  const t=apply(s,moves(s).find(m=>m.id===39&&m.targetId===50)).s;
  assert.equal(t.opp.length,1);
  assert.deepEqual([t.me.at(-1).atk,t.me.at(-1).hp,t.mana],[4,4,1]);
});
test('the two live networks plus their guards answer all sweep order cases',async()=>{
  const {runDeck,loadQuestions}=await import('../src/regress.mjs');
  try{
    for(const d of ['warrior-pirate','warrior-pirate-rage']){
      process.env.JEV_DECK=d;
      const questions=loadQuestions().filter(q=>q.deck===d&&q.id.includes('-wave-'));
      assert.ok(questions.length>=7);
      const rep=runDeck(d,{questions,f881:false});
      for(const q of questions){
        const r=fx(q.source.id),top=rep.questions.find(item=>item.id===q.id).top;
        const actions=constrainActions(r.state,r.options);
        const pick=actions.find(a=>a.id===top);
        assert.ok(pick,q.id);
        const best=guardPick(r.state,actions,pick,[],{model:rep.model})?.action??pick;
        assert.ok(q.best.includes(best.id),q.id+' got '+best.id);
      }
    }
  }finally{process.env.JEV_DECK=deck}
});

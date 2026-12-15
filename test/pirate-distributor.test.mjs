import test from 'node:test';
import assert from 'node:assert/strict';
import {guardPick,GUARD_QUESTIONS} from '../src/net-guards.mjs';
import {distributorFirst} from '../src/ladder-tactics.mjs';
import {loadQuestions,loadPosition,loadModel,LIVE_MODELS,synthParsed} from '../src/regress.mjs';
import {constrainActions} from '../src/policy.mjs';
import {shadowView} from '../src/selfplay-shadow.mjs';
import {prepare} from '../src/choose.mjs';
import {cardDb,loadList,rawCard,newGame} from '../src/selfplay.mjs';
import {moves,apply,hero,body,handCard} from '../src/sim.mjs';

const questions=loadQuestions(),cards=cardDb();
const base=()=>loadPosition(questions.find(q=>q.id==='fx:pirate-distributor-captain'));
const asDeck=(t,deck)=>{
  const old=process.env.JEV_DECK;
  process.env.JEV_DECK=deck;
  t.after(()=>{if(old==null)delete process.env.JEV_DECK;else process.env.JEV_DECK=old});
};
for(const [deck,guard] of [['warrior-pirate','pirate_distributor_first'],['warrior-pirate-rage','rage_distributor_first']]){
  test(deck+' orders Distributor before Crowley or Cannoneers through the live menu',t=>{
    asDeck(t,deck);
    const {net}=loadModel(LIVE_MODELS[deck]);
    for(const id of GUARD_QUESTIONS[guard]){
      const q=questions.find(q=>q.id===id);
      assert.equal(q.deck,deck);
      const {state,options}=loadPosition(q);
      const actions=constrainActions(state,options);
      assert.ok(!prepare(state,actions).lethal);
      const view=shadowView(synthParsed(state),state,actions,{cards,list:loadList(deck)});
      const top=net.rank(view.s,view.legal).steps[0].move;
      const pick=actions[view.legal.indexOf(top)];
      const g=guardPick(state,actions,pick,[],{model:net.modelName});
      if(g)assert.equal(g.guard,guard);
      const action=g?.action??pick;
      assert.ok(actions.includes(action));
      assert.ok(q.best.includes(action.id),id);
      assert.equal(distributorFirst(state,actions,action),null);
    }
  });
}
test('two Distributors stack on the captain and both recruits, without increasing volley damage',()=>{
  const raw=(id,n)=>rawCard(cards[id],n);
  const list=loadList('warrior-pirate');
  const s=newGame({lists:[list,list],seed:13});
  s.mana=6;s.deck=[];
  s.hand=['CAP_106','TOY_518'].map((id,i)=>handCard(raw(id,500+i),true));
  s.me.push(body(raw('TOY_518',700),'me'),{...body(raw('DRG_024',701),'me'),atk:2});
  const play=(s,id)=>apply(s,moves(s).find(m=>m.kind==='play'&&m.id===id)).s;
  const before=play(play(s,500),501),after=play(play(s,501),500);
  const attack=s=>s.me.filter(c=>['CAP_106','CAP_107t'].includes(c.cardId)).map(c=>c.atk).sort();
  assert.deepEqual(attack(before),[2,2,5]);
  assert.deepEqual(attack(after),[3,3,6]);
  for(const position of [before,after]){
    assert.equal(position.mana,0);
    assert.equal(position.me.find(b=>b.id===501).atk,2);
    const end=apply(position,moves(position).find(m=>m.kind==='end')).s;
    assert.equal(hero(position,'opp').hp-hero(end,'me').hp,4);
  }
});
test('leave the original line with competing triggers, insufficient resources or no legal setup',t=>{
  asDeck(t,'warrior-pirate');
  for(const change of [
    s=>s.me.mana=5,s=>s.me.hand[2].COST=2,s=>s.me.hand[1].COST=6,
    s=>s.opponent.secretCount=1,s=>s.choice={type:'GENERAL'},s=>s.me.heroClass='PRIEST',
    s=>s.me.board.push({CARDTYPE:'MINION',cardId:'YOD_022'}),
    s=>s.me.board.push({CARDTYPE:'LOCATION'},{CARDTYPE:'MINION',DORMANT:1}),
    s=>s.me.hand.push({cardId:'DRG_056'},{cardId:'DRG_056'}),
    s=>s.me.hand[1].cardId='GVG_075',s=>s.me.hand[1].cardId='YOD_022',
    (s,a)=>a.splice(3,1),(s,a)=>a[3].targetId=777,(s,a)=>a[2].targetId=60
  ]){
    const {state,options}=base(),pick=options[2];
    change(state,options);
    assert.equal(distributorFirst(state,options,pick),null,String(change));
  }
});
test('do not change other decks, attacks or weapon swings, and honor current discounts',t=>{
  asDeck(t,'warrior-control');
  const {state,options}=base();
  assert.equal(distributorFirst(state,options,options[2]),null);
  process.env.JEV_DECK='warrior-pirate-rage';
  state.me.hand[1].COST=4;state.me.mana=5;
  assert.equal(distributorFirst(state,options,options[2]).action,options[3]);
  for(const entityId of [30,40,41]){
    const hit={id:'hit',type:'POWER',entityId,targetId:60};
    assert.equal(distributorFirst(state,[...options,hit],hit),null);
  }
});

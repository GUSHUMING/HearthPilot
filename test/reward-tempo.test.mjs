import test from 'node:test';
import assert from 'node:assert/strict';
import {newGame,cardDb,loadList,rawCard} from '../src/selfplay.mjs';
import {apply,body,hero,handCard,moves} from '../src/sim.mjs';
import {tempoEvent} from '../src/reward-tempo.mjs';

const lists=['warrior-pirate','warrior-control'].map(loadList),db=cardDb();
const minion=(id,n,side='me')=>({...body(rawCard(db[id],n),side),canAttack:true,maxAttacks:1});
function board(){
  const s=newGame({lists,seed:83});
  s.hand=[handCard(rawCard(db.CAP_104,51),true)];
  s.deck=[];s.mana=2;
  s.me.push(minion('DRG_056',41));
  return s;
}
function inspect(s,kind='end',targetId){
  const legal=moves(s),m=legal.find(x=>x.kind===kind&&x.targetId===targetId);
  assert.ok(m,'selected step should exist');
  const r=apply(s,m);
  return {legal,m,r,event:tempoEvent(s,legal,m,r)};
}
test('tempo: passing up a legal unprotected minion face hit, never a forced pass or an approximate result',()=>{
  const s=board(),{event,legal,m,r}=inspect(s);
  assert.equal(event,'freeHitMiss');
  assert.equal(tempoEvent(s,[m],m,r),null);
  assert.equal(tempoEvent(s,legal.filter(a=>a.kind!=='attack'),m,r),null);
  assert.equal(tempoEvent(s,legal,m,{...r,exact:false}),null);
  assert.equal(inspect(s,'attack',2).event,null,'not spending Engineer is not a mistake');
  assert.equal(inspect(s,'play').event,null,'no reward just for spending mana');
});
test('tempo: skip stealth, Taunt, shields, weapon costs, secret risks and end effects',()=>{
  for(const change of [
    s=>s.me[1].stealth=true,s=>s.me[1].frozen=true,s=>s.me[1].rushOnly=true,
    s=>s.opp.push({...minion('CS2_120',62,'opp'),taunt:true}),
    s=>hero(s,'opp').ds=true,s=>hero(s,'opp').immune=true,
    s=>s.them.weapon={cardId:'BT_781',durability:2},s=>s.them.secretCount=1,
    s=>s.hand[0].temp=true,s=>s.me.push(minion('CAP_107t',42)),
    s=>{s.me.pop();Object.assign(hero(s,'me'),{atk:4,canAttack:true});s.weapon={atk:4,durability:1}},
    s=>{s.me[1].cardId='unknown';s.me[1].text='Whenever this attacks, discard a card.'},
    s=>{s.them.deck=[];hero(s,'opp').hp=1}
  ]){
    const s=board();change(s);
    assert.equal(inspect(s).event,null,change.toString());
  }
});
test('tempo: only realized extra damage from a fresh Engineer on a clear board counts',()=>{
  const s=inspect(board(),'play').r.s;
  const {legal,m,r,event}=inspect(s,'attack',2);
  assert.equal(event,'setupGain');
  hero(r.s,'opp').hp++;
  assert.equal(tempoEvent(s,legal,m,r),null,'the apparent buff did not add any face damage');
  s.me.at(-1).canAttack=true;
  assert.equal(inspect(s,'attack',2).event,null,'existing aura alone is not a setup');
  s.me.at(-1).canAttack=false;
  s.opp.push(minion('CS2_120',64,'opp'));
  assert.equal(inspect(s,'attack',64).event,null,'never penalize trading');
  assert.equal(inspect(s,'attack',2).event,null,'do not bias a trade decision');
});
test('tempo: no hidden-card or RNG dependency',()=>{
  for(const s of [board(),inspect(board(),'play').r.s]){
    const {legal,m,r,event}=s.hand.length?inspect(s):inspect(s,'attack',2);
    for(const x of [s,r.s]){
      for(const [o,key] of [[x,'seed'],[x,'deck'],[x.them,'deck'],[x.them,'hand']]){
        Object.defineProperty(o,key,{get(){throw Error('hidden '+key)}});
      }
    }
    assert.equal(tempoEvent(s,legal,m,r),event);
  }
});

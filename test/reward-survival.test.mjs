import test from 'node:test';
import assert from 'node:assert/strict';
import {survivalEvent} from '../src/reward-survival.mjs';
import {apply,body,handCard,hero,moves} from '../src/sim.mjs';
import {cardDb,loadList,newGame,rawCard} from '../src/selfplay.mjs';

const minion=(id,side,atk,hp,extra={})=>({
  ...body({entityId:id,name:'Vanilla',CARDTYPE:'MINION',ATK:atk,HEALTH:hp,text:''},side),
  canAttack:side==='me',maxAttacks:1,...extra
});
function board(hp=5,atk=5){
  const s=newGame({lists:['warrior-control','warrior-control'].map(loadList)});
  s.mana=2;s.hand=[];hero(s,'me').hp=hp;
  s.opp.push(minion(63,'opp',atk,3));
  return s;
}
const card=id=>handCard(rawCard(cardDb()[id],51),true);
function score(s,kind='end',targetId){
  const legal=moves(s);
  const m=legal.find(m=>m.kind===kind&&m.targetId===targetId);
  assert.ok(m,'test needs a legal '+kind);
  return survivalEvent(s,legal,{...m},apply(s,m));
}

test('armor power is a legal escape only when the resulting margin is positive',()=>{
  const s=board(4);
  assert.equal(score(s),'exposed');assert.equal(score(s,'power'),'stabilized');
  hero(s,'me').hp=3;
  assert.equal(score(s),null);assert.equal(score(s,'power'),null);
  hero(s,'me').armor=3;
  assert.equal(score(s),null);assert.equal(score(s,'power'),null);
  s.mana=0;hero(s,'me').armor=1;
  assert.equal(score(s),null);
});

test('only legal actions count, not theoretical or forced escapes',()=>{
  const s=board(),legal=moves(s),end=legal.find(m=>m.kind==='end'),power=legal.find(m=>m.kind==='power');
  assert.equal(survivalEvent(s,[end],end,apply(s,end)),null);
  assert.equal(survivalEvent(s,[power],power,apply(s,power)),null);
  assert.equal(survivalEvent(s,legal,{...power,id:999},apply(s,power)),null);
  assert.equal(survivalEvent(s,legal,power,{...apply(s,power),exact:false}),null);
  assert.equal(survivalEvent(s,legal,power,{s,exact:true}),null);
});

test('surviving trades and public deterministic removal qualify, sacrificial lines do not',()=>{
  const s=board();s.mana=0;s.me.push(minion(62,'me',3,6));
  assert.equal(score(s),'exposed');assert.equal(score(s,'attack',63),'stabilized');
  s.me[1].hp=5;
  assert.equal(score(s),null);assert.equal(score(s,'attack',63),null);
  s.me.pop();s.mana=3;s.power.used=true;s.hand=[card('AT_064')];
  assert.equal(score(s,'play',63),'stabilized');
  s.hand=[card('TOY_907')];
  assert.equal(score(s,'play'),'stabilized');
  s.mana=6;s.hand=[card('DEEP_010')];
  assert.equal(score(s,'play'),'stabilized');
  s.me.push(minion(65,'me',1,1));
  assert.equal(score(s),null);assert.equal(score(s,'play'),null);
});

test('shields, blockers and uncertain or triggered lines cannot supply a witness',()=>{
  for(const alter of [
    s=>s.me.push(minion(65,'me',0,5,{taunt:true})),
    s=>s.opp[1].frozen=true,s=>s.opp[1].windfury=true,
    s=>s.opp[1].maxAttacks=2,s=>s.opp[1].dormant=true,
    s=>s.opp[1].text='Can’t attack heroes.',
    s=>s.opp[1].text='Deathrattle: Draw a card.',
    s=>s.me.push(minion(66,'me',1,3,{text:'At the end of your turn, heal your hero.'})),
    s=>s.them.timers=[{left:2}],s=>s.them.secrets=[{}],
    s=>s.weapon={cardId:'BT_781',atk:1,durability:1,text:''},
    s=>s.them.weapon={atk:1,durability:2,text:''},
    s=>s.hand=[{...card('EX1_606'),temp:true}],
    s=>hero(s,'opp').hp=1,
  ]){
    const s=board();alter(s);
    assert.equal(score(s),null,String(alter));assert.equal(score(s,'power'),null,String(alter));
  }
  const s=board();s.opp[1].ds=true;s.mana=0;s.me.push(minion(62,'me',3,6));
  assert.equal(score(s),null);assert.equal(score(s,'attack',63),null);
});

test('random, draw-dependent and hidden information do not determine the label',()=>{
  const s=board();s.mana=6;s.power.used=true;
  s.hand=[card('EX1_606')];
  assert.equal(score(s),null);assert.equal(score(s,'play'),null);
  s.opp.push(minion(64,'opp',1,1));s.hand=[card('EX1_407')];
  assert.equal(score(s),null);assert.equal(score(s,'play'),null);
  s.power.used=false;
  const legal=moves(s),end=legal.find(m=>m.kind==='end');
  const deny=()=>{throw Error('read hidden or future cards')};
  for(const [obj,key] of [[s,'deck'],[s.them,'deck'],[s.them,'hand']])Object.defineProperty(obj,key,{get:deny});
  assert.equal(survivalEvent(s,legal,end,{exact:true,get s(){deny()}}),'exposed');
});

test('known direct damage can invalidate rescue, but does not supply a board threat alone',()=>{
  const s=board();
  s.them.power={damage:2};
  assert.equal(score(s),null);assert.equal(score(s,'power'),null);
  s.hand=[card('TOY_907')];
  assert.equal(score(s),'exposed');assert.equal(score(s,'play'),'stabilized');
  hero(s,'me').armor=1;
  assert.equal(score(s),null);assert.equal(score(s,'play'),null);
});

test('an exhausted opposing battlecry body can swing next turn, and a targeted damage power can prevent it',()=>{
  const s=board(3);
  s.opp[1]=body(rawCard(cardDb().GVG_009,63),'opp');
  s.opp[1].exhausted=true;
  s.power={id:123,damage:2,cost:2};
  assert.equal(score(s),'exposed');
  assert.equal(score(s,'power',63),'stabilized');
  assert.equal(score(s,'power',hero(s,'opp').id),null);
});

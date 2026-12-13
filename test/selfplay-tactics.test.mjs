import test from 'node:test';
import assert from 'node:assert/strict';
import {apply,body,handCard,hero,moves} from '../src/sim.mjs';
import {cardDb,loadList,newGame,rawCard} from '../src/selfplay.mjs';
import {Arena,packed} from '../src/selfplay-env.mjs';
import {provenLethal,tacticalOutcome} from '../src/selfplay-tactics.mjs';
import {turnOutcome} from '../src/reward-turn.mjs';

const lists=['warrior-control','warrior-control'].map(loadList),cards=cardDb();
const hand=(id,entityId=71)=>handCard(rawCard(cards[id],entityId),true);
const minion=(id,atk,hp,side,props={})=>({
  ...body({entityId:id,CARDTYPE:'MINION',name:'Test minion',text:'',ATK:atk,HEALTH:hp},side),
  canAttack:side==='me',attacks:0,maxAttacks:1,...props,
});
function board(hp,armor=0){
  const s=newGame({lists});
  hero(s,'opp').hp=hp;
  hero(s,'opp').armor=armor;
  return {...s,hand:[],mana:3};
}
const pick=(s,kind,targetId)=>moves(s).find(m=>m.kind===kind&&(targetId===undefined||m.targetId===targetId));
const missed={lethal:true,missed:true,selfLoss:false};
const converted={lethal:true,missed:false,selfLoss:false};

test('detects a multi-step kill through Taunt and Armor, and remembers it after the wrong attack', ()=>{
  let s=board(4,2),memo={};
  s.opp.push(minion(101,1,2,'opp',{taunt:true}));
  s.me.push(minion(102,2,2,'me'),minion(103,6,2,'me'));
  assert.equal(provenLethal(s,moves(s),{budget:0}),false);
  assert.equal(provenLethal(s,moves(s)),true);
  const legal=moves(s),wrong=legal.find(m=>m.id===103&&m.targetId===101);
  const result=apply(s,wrong);
  assert.equal(tacticalOutcome(s,legal,wrong,result,memo),undefined);
  s=result.s;
  assert.equal(provenLethal(s,moves(s)),false);
  const end=pick(s,'end');
  assert.deepEqual(tacticalOutcome(s,moves(s),end,apply(s,end),memo),{...missed,missedAgo:1});
  assert.equal(memo.sinceLethal,null);
});

test('counts a deterministic spell plus attack as a chance and any same-turn win as conversion', ()=>{
  let s=board(4,1),memo={};
  s.me.push(minion(102,2,2,'me'));
  s.hand=[hand('AT_064')]; // Bash
  const face=hero(s,'opp').id;
  assert.equal(provenLethal(s,moves(s)),true);
  const hit=pick(s,'attack',face),result=apply(s,hit);
  assert.equal(tacticalOutcome(s,moves(s),hit,result,memo),undefined);
  s=result.s;
  const bash=pick(s,'play',face);
  assert.deepEqual(tacticalOutcome(s,moves(s),bash,apply(s,bash),memo),converted);
});

test('checks damage prevention and actual remaining weapon attacks', ()=>{
  const s=board(3),h=hero(s,'me');
  Object.assign(h,{atk:2,canAttack:true,maxAttacks:2});
  s.weapon={id:3,atk:2,durability:1,text:''};
  assert.equal(provenLethal(s,moves(s)),false);
  s.weapon.durability=2;
  assert.equal(provenLethal(s,moves(s)),true);
  s.them.weapon={cardId:'BT_781',durability:1,text:''}; // Bulwark of Azzinoth
  assert.equal(provenLethal(s,moves(s)),false);
});

test('passing that immediately wins through opposing fatigue has no penalty', ()=>{
  const s=board(1);
  s.them.deck=[];
  s.me.push(minion(102,2,2,'me'));
  const legal=moves(s),m=pick(s,'end');
  assert.deepEqual(tacticalOutcome(s,legal,m,apply(s,m),{}),converted);
});

test('a visible suicidal swing is penalized when passing was safe', ()=>{
  const s=board(10),h=hero(s,'me');
  s.opp.push(minion(101,3,3,'opp',{taunt:true}));
  Object.assign(h,{hp:2,atk:2,canAttack:true});
  const legal=moves(s),m=pick(s,'attack',101),result=apply(s,m);
  assert.deepEqual(tacticalOutcome(s,legal,m,result,{}),{lethal:false,missed:false,selfLoss:true});
  assert.equal(tacticalOutcome(s,[m],m,result,{}),undefined);
});

test('known fatigue can certify a self-loss but death to a hidden cast-on-draw card cannot', ()=>{
  const s=board(10);
  hero(s,'me').hp=3;
  s.power={id:'test',draw:1,gain:0,selfHit:2,used:false,cost:2};
  s.deck=[];
  const legal=moves(s),m=pick(s,'power');
  assert.deepEqual(tacticalOutcome(s,legal,m,apply(s,m),{}),{lethal:false,missed:false,selfLoss:true});
  s.deck=[{text:'Casts When Drawn. Deal 3 damage to your hero.'}];
  assert.equal(hero(apply(s,m).s,'me').hp<=0,true);
  assert.equal(tacticalOutcome(s,legal,m,apply(s,m),{}),undefined);
});

test('a simultaneous lethal hit is a draw, and a random discard cannot certify lethal', ()=>{
  const s=board(2);
  hero(s,'me').hp=2;
  s.hand=[hand('VAC_419')]; // Acupuncture
  const m=pick(s,'play'),result=apply(s,m);
  assert.equal(provenLethal(s,moves(s)),false);
  assert.equal(tacticalOutcome(s,moves(s),m,result,{}),undefined);
  const rng=board(1);
  rng.hand=[hand('EX1_308'),hand('AT_064',72),hand('EX1_606',73)]; // Soulfire with a random discard
  rng.mana=1;
  assert.notEqual(apply(rng,pick(rng,'play',hero(rng,'opp').id)).s.seed,rng.seed);
  assert.equal(provenLethal(rng,moves(rng)),false);
});

test('detailed rewards settle once and credit stabilization to the actual step',()=>{
  const s=board(15),memo={};
  hero(s,'me').hp=4;
  s.opp.push(minion(101,5,3,'opp'));
  const end=pick(s,'end');
  const exposed=turnOutcome(s,moves(s),end,apply(s,end),memo);
  assert.deepEqual(exposed.details,[{kind:'exposed',ago:0}]);
  const armor=pick(s,'power'),r=apply(s,armor);
  assert.equal(turnOutcome(s,moves(s),armor,r,memo),undefined);
  assert.deepEqual(turnOutcome(r.s,moves(r.s),end,apply(r.s,end),memo).details,[{kind:'stabilized',ago:1}]);
  assert.equal(memo.turn,null);
});

test('a lethal witness overrides armor, free attacks and danger, with no forced conversion bonus',()=>{
  const s=board(3);
  hero(s,'me').hp=4;
  s.me.push(minion(103,3,4,'me'));s.opp.push(minion(105,5,3,'opp'));
  const legal=moves(s),end=pick(s,'end'),hit=pick(s,'attack',hero(s,'opp').id);
  assert.deepEqual(turnOutcome(s,legal,end,apply(s,end),{}),missed);
  assert.deepEqual(turnOutcome(s,legal,hit,apply(s,hit),{}),{...converted,details:[{kind:'converted',ago:0}]});
  assert.deepEqual(turnOutcome(s,[hit],hit,apply(s,hit),{}),converted);
});

test('the opening coin penalty points back one step and cannot bleed into another turn',()=>{
  const s=newGame({lists:['warrior-control','priest-shadow'].map(loadList),seed:1}),memo={};
  const pass={kind:'end'},p=apply(s,pass).s;
  const coin=p.hand.find(c=>c.raw.cardId==='GAME_005');
  const m=moves(p).find(m=>m.kind==='play'&&m.id===coin.id),result=apply(p,m);
  assert.equal(turnOutcome(p,moves(p),m,result,memo),undefined);
  const next=result.s;
  assert.deepEqual(turnOutcome(next,moves(next),pass,apply(next,pass),memo).details,[{kind:'coinWaste',ago:1}]);
  assert.equal(turnOutcome(next,moves(next),pass,apply(next,pass),memo),undefined);
});

test('reporting tactical mistakes leaves the simulated game trajectory identical', ()=>{
  const mixed=['priest-shadow','warrior-control'].map(loadList);
  const active=new Arena({lists:mixed,n:2,tactics:true}),plain=new Arena({lists:mixed,n:2});
  const detailed=new Arena({lists:mixed,n:2,tactics:'detailed'});
  let envs=plain.views(),events=0,details=0;
  for(let i=0;i<400;i++){
    const actions=envs.map((e,k)=>(Math.imul(i+1,8191+k*1783)>>>0)%e.acts.length);
    envs=plain.step(actions);
    assert.deepEqual(detailed.step(actions).map(({tactics,...rest})=>{
      details+=Number(!!tactics?.details?.length);
      return rest;
    }),envs);
    assert.deepEqual(active.step(actions).map(({tactics,...rest})=>{
      events+=Number(!!tactics);
      return rest;
    }),envs);
  }
  assert.ok(events>0&&details>0);
});

test('arena passes the acting seat’s event through packed terminal replies and resets it on re-deal', ()=>{
  for(const tactics of [false,true]){
    const a=new Arena({lists,n:1,tactics,hold:true}),t=a.tables[0];
    t.s=board(10);
    t.s.opp.push(minion(101,3,3,'opp',{taunt:true}));
    Object.assign(hero(t.s,'me'),{hp:2,atk:2,canAttack:true});
    a.settle(t);
    const [env]=a.step([t.legal.findIndex(m=>m.kind==='attack')]);
    const e=packed({envs:[env]},a.dims,{raw:true}).envs[0];
    assert.equal(e.ended.winner,1);
    assert.deepEqual(e.tactics,tactics?{lethal:false,missed:false,selfLoss:true}:undefined);
    assert.equal(a.dealAt([0],[12])[0].tactics,undefined);
  }
});

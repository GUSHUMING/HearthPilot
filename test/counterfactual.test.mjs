import test from 'node:test';
import assert from 'node:assert/strict';
import {compare,evaluate,paired} from '../scripts/counterfactual.mjs';
import {newGame,loadList} from '../src/selfplay.mjs';
import {body,hero,moves} from '../src/sim.mjs';

test('paired outcomes reject ties, weak or multiple-comparison evidence and preserve draw credit',()=>{
  const wins=Array(8).fill(1),loss=Array(8).fill(0);
  assert.equal(compare([wins,loss]).accepted,true);
  assert.equal(compare([wins,wins]).accepted,false);
  assert.equal(compare([wins,wins.map((v,i)=>i<5?0:1)]).accepted,false);
  assert.equal(compare([wins,...Array(5).fill(loss)]).accepted,false);
  assert.deepEqual(paired([1,.5,0],[0,0,0]),{ahead:2,behind:0,delta:.5,p:.5});
  assert.throws(()=>compare([wins,[1]]));
  assert.throws(()=>compare([wins,[...loss.slice(1),NaN]]));
});

test('counterfactuals credit the acting seat, replay identical deals and reject truncated branches',()=>{
  const s=newGame({lists:['warrior-control','priest-shadow'].map(loadList),seed:72});
  s.hand=[];s.mana=0;
  const soldier=(id,side)=>({...body({entityId:id,CARDTYPE:'MINION',ATK:5,HEALTH:4,text:'',name:'Soldier'},side),
    canAttack:true,maxAttacks:1,attacks:0});
  s.me.push(soldier(760,'me'));s.opp.push(soldier(761,'opp'));
  hero(s,'me').hp=hero(s,'opp').hp=4;
  const legal=moves(s),hit=legal.findIndex(m=>m.kind==='attack'&&m.targetId===hero(s,'opp').id);
  const end=legal.findIndex(m=>m.kind==='end');
  const net={rank:(s,legal)=>({steps:[{move:legal.find(m=>m.kind==='attack'&&m.targetId===hero(s,'opp').id)}]})};
  const seed=s.seed,hand=s.them.hand.slice(),trial=(steps,maxSteps)=>evaluate(s,legal,steps,[net,net],{seed:212,games:8,maxSteps});
  const result=trial([end,hit]);
  assert.equal(result.accepted,true);
  assert.equal(result.best,1);
  assert.equal(result.loss,1);
  assert.deepEqual(trial([hit,end]).outcomes,[...result.outcomes].reverse());
  assert.equal(trial([end,hit],1).accepted,false);
  assert.equal(trial([end,hit],1).skipped,8);
  assert.throws(()=>trial([end,end]));
  assert.equal(s.seed,seed);
  assert.deepEqual(s.them.hand,hand);
});

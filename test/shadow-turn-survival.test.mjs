import test from 'node:test';
import assert from 'node:assert/strict';
import {shadowSurvivalOverride} from '../src/shadow-turn.mjs';

const hero=(id,hp)=>({entityId:id,CARDTYPE:'HERO',name:'Hero',HEALTH:hp});
const power={entityId:3,cardId:'EX1_625t',CARDTYPE:'HERO_POWER',name:'Mind Spike',text:'Deal $2 damage.',COST:2};
const angel={entityId:4,cardId:'TOY_381',CARDTYPE:'MINION',name:'Papercraft Angel',text:'Your Hero Power costs (0).',ATK:2,HEALTH:3,COST:2};
const blast={entityId:5,cardId:'DS1_233',CARDTYPE:'SPELL',name:'Mind Blast',text:'Deal $5 damage to the enemy hero.',COST:2};
const move=(id,entityId,targetId)=>({id,entityId,type:'POWER',...(targetId!=null?{targetId}:{})});
const raider=entityId=>({entityId,CARDTYPE:'MINION',name:'Raider',ATK:5,HEALTH:2});
function position(own,enemy,mana=4){
  const state={me:{heroClass:'PRIEST',mana,maxMana:mana,board:[hero(1,own),power],hand:[angel,blast]},
    opponent:{heroClass:'WARRIOR',board:[hero(2,enemy)],secretCount:0,uncertainDamageEffects:false}};
  const actions=[{type:'END_TURN',id:'end'},move('angel',4),move('blast',5),move('face',3,2)];
  return {state,actions};
}
test('an action that loses to the visible board is overridden when exactly one legal first action survives',()=>{
  const fixture=position(4,20);
  fixture.state.opponent.board.push(raider(6));
  fixture.actions.push(move('remove',3,6));
  const chosen=fixture.actions[0];
  const override=shadowSurvivalOverride(fixture.state,fixture.actions,chosen);
  assert.equal(override.action.id,'remove');
  assert.equal(override.action.targetId,6);
  assert.deepEqual(override.proof,{incomingBefore:5,incomingAfter:0,own:4});
  assert.ok(override.reason);
});
test('a chosen action that already survives is left alone',()=>{
  const fixture=position(4,20);
  fixture.state.opponent.board.push(raider(6));
  fixture.actions.push(move('remove',3,6));
  assert.equal(shadowSurvivalOverride(fixture.state,fixture.actions,fixture.actions[4]),null);
});
test('a secret hides the damage, so no override is offered',()=>{
  const fixture=position(4,20);
  fixture.state.opponent.board.push(raider(6));
  fixture.actions.push(move('remove',3,6));
  fixture.state.opponent.secretCount=1;
  assert.equal(shadowSurvivalOverride(fixture.state,fixture.actions,fixture.actions[0]),null);
});
test('a taunt wall that already covers the board means the turn is not losing',()=>{
  const fixture=position(4,20);
  const taunt={entityId:8,CARDTYPE:'MINION',name:'Wall',text:'Taunt',ATK:0,HEALTH:5,taunt:true};
  fixture.state.me.board.push(taunt);
  fixture.state.opponent.board.push(raider(6));
  fixture.actions.push(move('trade',8,6));
  assert.equal(shadowSurvivalOverride(fixture.state,fixture.actions,fixture.actions[0]),null);
});
test('two distinct first actions that both survive are a real choice, not an override',()=>{
  const fixture=position(8,20);
  fixture.state.opponent.board.push(raider(6),raider(7));
  fixture.actions.push(move('removeA',3,6),move('removeB',3,7));
  assert.equal(shadowSurvivalOverride(fixture.state,fixture.actions,fixture.actions[0]),null);
});
test('an unmodelled legal action might also save the turn',()=>{
  const {state,actions}=position(4,20);
  state.opponent.board.push(raider(6));
  state.me.hand.push({entityId:10,CARDTYPE:'MINION',cardId:'UNMODELLED_TAUNT',COST:2,text:'Taunt',TAUNT:1,HEALTH:6});
  actions.push(move('remove',3,6),move('taunt',10));
  assert.equal(shadowSurvivalOverride(state,actions,actions[0]),null);
  assert.equal(shadowSurvivalOverride(state,actions,actions.at(-1)),null);
});
test('current lethal takes priority over clearing incoming attack',()=>{
  const {state,actions}=position(4,5);
  state.opponent.board.push(raider(6));
  actions.push(move('remove',3,6));
  assert.equal(shadowSurvivalOverride(state,actions,actions.find(a=>a.id==='blast')),null);
});

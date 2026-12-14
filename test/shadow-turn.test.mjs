import test from 'node:test';
import assert from 'node:assert/strict';
import {commonFirstAction,prepare,resolve} from '../src/choose.mjs';
import {constrainActions} from '../src/policy.mjs';
import {publicState} from '../src/power.mjs';
import {shadowBurnLethal} from '../src/shadow-turn.mjs';

const hero=(id,hp)=>({entityId:id,CARDTYPE:'HERO',name:'Hero',HEALTH:hp});
const power={entityId:3,cardId:'EX1_625t',CARDTYPE:'HERO_POWER',name:'Mind Spike',text:'Deal $2 damage.',COST:2};
const angel={entityId:4,cardId:'TOY_381',CARDTYPE:'MINION',name:'Papercraft Angel',text:'Your Hero Power costs (0).',ATK:2,HEALTH:3,COST:2};
const blast={entityId:5,cardId:'DS1_233',CARDTYPE:'SPELL',name:'Mind Blast',text:'Deal $5 damage to the enemy hero.',COST:2};
const move=(id,entityId,targetId)=>({id,entityId,type:'POWER',...(targetId!=null?{targetId}:{})});
function position(own,enemy,mana=4){
  const state={me:{heroClass:'PRIEST',mana,maxMana:mana,board:[hero(1,own),power],hand:[angel,blast]},
    opponent:{heroClass:'WARRIOR',board:[hero(2,enemy)],secretCount:0}};
  const actions=[{type:'END_TURN',id:'end'},move('angel',4),move('blast',5),move('face',3,2)];
  return {state,actions};
}
function compare({state,actions}){
  const full=constrainActions(state,actions);
  const p=prepare(state,full,{shadowRanking:true});
  return {p,lines:p.decisionPolicy.shadowTurns??[],base:prepare(state,full,{shadowRanking:false})};
}
test('Angel enables a three-action line, using current costs, each entity once and the real first action',()=>{
  const fixture=position(20,7);
  const {p,lines,base}=compare(fixture);
  const line=lines.find(x=>x.first==='angel');
  assert.ok(line&&line.enemy===0);
  assert.equal(line.sequence.length,3);
  assert.equal(resolve(p,line.first).action.id,'angel');
  assert.equal(base.decisionPolicy.shadowTurns,undefined);
  fixture.state.opponent.board[0].ARMOR=3;
  assert.ok(compare(fixture).lines.every(x=>x.enemy>=3));
});
test('a lethal race outranks clearing, and a clear outranks taking lethal from the visible board',()=>{
  const fixture=position(4,25,2);
  fixture.state.me.hand=[];
  fixture.state.opponent.board.push({entityId:6,CARDTYPE:'MINION',name:'Raider',ATK:5,HEALTH:2});
  fixture.actions=[fixture.actions[0],move('face',3,2),move('remove',3,6)];
  assert.equal(compare(fixture).lines[0].first,'remove');
  fixture.state.opponent.board[0].HEALTH=2;
  assert.equal(compare(fixture).lines[0].first,'face');
  fixture.state.opponent.board[0].ARMOR=1;
  assert.equal(compare(fixture).lines[0].first,'remove');
});
test('secret, unmodelled trigger, immune face and a different deck do not receive a false killing line',()=>{
  const fixture=position(20,7);
  fixture.state.opponent.secretCount=1;
  assert.equal(compare(fixture).lines.length,0);
  fixture.state.opponent.secretCount=0;
  fixture.state.opponent.board[0].IMMUNE=1;
  assert.ok(compare(fixture).lines.every(x=>x.enemy===7));
  fixture.state.me.board.push({entityId:88,CARDTYPE:'MINION',HEALTH:1,ATK:1,text:'Whenever you cast a spell, draw a card.'});
  assert.equal(compare(fixture).lines.length,0);
  fixture.state.me.board.pop();
  fixture.state.me.heroClass='WARLOCK';
  assert.equal(compare(fixture).lines.length,0);
});

test('trading away the last Angel cannot finance another free Spike',()=>{
  const fixture=position(8,2,0);
  fixture.state.me.hand=[];
  fixture.state.me.board=[fixture.state.me.board[0],{...power,COST:0},angel];
  fixture.state.opponent.board.push({entityId:63,CARDTYPE:'MINION',name:'Guard',HEALTH:2,ATK:3,TAUNT:1});
  fixture.actions=[fixture.actions[0],move('trade',4,63),move('face',3,2),move('enemy',3,63)];
  const trade=compare(fixture).lines.find(x=>x.first==='trade');
  assert.ok(trade&&trade.enemy>0);
  assert.equal(compare(fixture).lines[0].first,'face');
});

test('a proved burn sequence returns its legal first action with no model menu or queued tail',()=>{
  const fixture=position(12,9,6);
  fixture.state.opponent.uncertainDamageEffects=false;
  fixture.state.me.hand[0]={...angel,cardId:'SW_446',name:'Voidtouched Attendant',COST:2,text:'Both heroes take one extra damage from all sources.'};
  const decision=()=>prepare(fixture.state,constrainActions(fixture.state,fixture.actions));
  const p=decision();
  assert.equal(p.lethal.source,'shadow_burn_lethal');
  assert.equal(p.lethal.action.id,'angel');
  assert.equal(p.lethal.proof.actions.length,3);
  assert.deepEqual(p.rest,[]);
  assert.equal(p.crit,undefined);
  fixture.state.opponent.board[0].ARMOR=1;
  assert.equal(decision().lethal,undefined);
  fixture.state.opponent.board[0].ARMOR=0;
  for(const [key,value] of [['secretCount',1],['uncertainDamageEffects',true],['uncertainDamageEffects',undefined]]){
    fixture.state.opponent.secretCount=0;fixture.state.opponent.uncertainDamageEffects=false;
    fixture.state.opponent[key]=value;
    assert.equal(decision().lethal,undefined);
  }
});
test('a direct rule never calls a simultaneous death a win',()=>{
  const {state,actions}=position(4,4,1);
  state.opponent.uncertainDamageEffects=false;
  state.me.hand=[{entityId:4,cardId:'VAC_419',name:'Acupuncture',CARDTYPE:'SPELL',text:'Deal $4 damage to both heroes.',COST:1}];
  const p=prepare(state,constrainActions(state,[actions[0],actions[1]]));
  assert.equal(p.lethal,undefined);
});
const attendant={entityId:7,cardId:'SW_446',name:'Voidtouched Attendant',CARDTYPE:'MINION',
  ATK:1,HEALTH:3,COST:1,baseCost:1,text:'Both heroes take one extra damage from all sources.'};
const swinger={entityId:8,CARDTYPE:'MINION',name:'Attacker',ATK:3,HEALTH:3};
test('an Attendant played before a swing and Mind Blast adds exactly one to each hit',()=>{
  const {state}=position(9,10,3);
  state.opponent.uncertainDamageEffects=false;
  state.me.board.push(swinger);
  state.me.hand=[attendant,blast];
  const actions=[move('attack',8,2),move('blast',5),move('summon',7)];
  const before=structuredClone(state);
  const r=shadowBurnLethal(state,actions);
  assert.equal(r.action,actions[2]);
  assert.deepEqual(r.proof.actions,['summon','attack','blast']);
  assert.deepEqual(state,before);
  state.opponent.board[0].ARMOR=1;
  assert.equal(shadowBurnLethal(state,actions),null);
  state.opponent.board[0].ARMOR=0;
  state.opponent.secretCount=1;
  assert.equal(shadowBurnLethal(state,actions),null);
});
test('enemy Attendant also boosts a swing and self-damage, silence removes both bonuses',()=>{
  const {state}=position(6,9,1);
  state.opponent.uncertainDamageEffects=false;
  state.me.board.push(swinger);
  state.opponent.board.push({...attendant});
  state.me.hand=[{entityId:9,cardId:'VAC_419',name:'Acupuncture',CARDTYPE:'SPELL',COST:1}];
  const actions=[move('hit',8,2),move('burn',9)];
  const proof=()=>shadowBurnLethal(state,actions);
  assert.equal(proof().proof.ownEffectiveHealth,1);
  state.me.board[0].HEALTH=5;
  assert.equal(proof(),null);
  state.opponent.board[1].SILENCED=1;
  assert.equal(proof(),null);
  state.opponent.board[0].HEALTH=7;
  assert.equal(proof().proof.ownEffectiveHealth,1);
});
test('the same first option skips the model, distinct targets and mulligan choices stay distinct',()=>{
  const face=move('face',3,2),trade=move('trade',3,63);
  const steps=[{kind:'power',id:3,targetId:2}];
  const p={acts:[face,trade],crit:{p1:{},face:{}},plans:{p1:steps}};
  assert.equal(commonFirstAction(p),face);
  p.crit.trade={};
  assert.equal(commonFirstAction(p),null);
  assert.equal(commonFirstAction({acts:[{id:'m1'},{id:'m2'}],crit:{m1:{},m2:{}},plans:{}}),null);
});
test('the live public state marks attached hero effects without revealing an enchantment identity',()=>{
  const entities=new Map([[1,{id:1,playerId:1,tags:{CONTROLLER:'1'}}],
    [2,{id:2,playerId:2,tags:{CONTROLLER:'2'}}],
    [13,{id:13,cardId:'hero',tags:{ZONE:'PLAY',CONTROLLER:'1',CARDTYPE:'HERO',HEALTH:'30'}}],
    [27,{id:27,cardId:'foe',tags:{ZONE:'PLAY',CONTROLLER:'2',CARDTYPE:'HERO',HEALTH:'30'}}]]);
  const parsed={entities,choices:new Map(),game:{tags:{TURN:'3'}}};
  const state=()=>publicState(parsed,1,{hero:{cardClass:'PRIEST'}});
  assert.equal(state().opponent.uncertainDamageEffects,false);
  entities.set(29,{id:29,cardId:'effect',tags:{ZONE:'PLAY',CARDTYPE:'ENCHANTMENT',ATTACHED:'27',CONTROLLER:'2'}});
  assert.equal(state().opponent.uncertainDamageEffects,true);
});

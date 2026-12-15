import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePower,candidates} from '../src/power.mjs';
import {plan,run} from '../src/execute.mjs';
import {contentBox,handGrab} from '../src/layout.mjs';
import {verdict} from '../src/verify.mjs';
import {actionFor} from '../src/plan.mjs';
import {constrainActions} from '../src/policy.mjs';
import {shadowView} from '../src/selfplay-shadow.mjs';
import {encode,vocabulary} from '../src/selfplay-encode.mjs';
import {loadList} from '../src/selfplay.mjs';
import {describe} from '../src/describe.mjs';
import {prepare} from '../src/choose.mjs';

function fixture(){
  const p='GameState.DebugPrintPower() - ',o='GameState.DebugPrintOptions() - ';
  const src='[entityName=蛇油 id=88 zone=HAND zonePos=1 cardId=WW_331t player=2]';
  const parsed=parsePower([p+'CREATE_GAME',p+'FULL_ENTITY - Creating ID=88 CardID=WW_331t',
    ...['ZONE value=HAND','CONTROLLER value=2','TRADEABLE value=1'].map(tag=>p+'    tag='+tag),
    o+'id=17',o+'  option 0 type=END_TURN mainEntity= error=NONE',
    o+'  option 1 type=POWER mainEntity='+src+' error=NONE',
    o+'    target 0 entity=[entityName=hero id=64 zone=PLAY zonePos=0 cardId=HERO_07a player=1] error=NONE',
    o+'  option 2 type=POWER mainEntity='+src+' error=NONE',''].join('\n'));
  const oil={entityId:88,cardId:'WW_331t',name:'Snake Oil',baseCost:0,CARDTYPE:'SPELL',text:'Tradeable Deal $0 damage.'};
  const state={turn:5,step:'MAIN_ACTION',status:'RUNNING',me:{playerId:2,heroClass:'PRIEST',current:true,mana:1,
    maxMana:3,deckCount:24,drawHazards:[],hand:[oil,{entityId:61,cardId:'SW_444',baseCost:2,CARDTYPE:'MINION'}],
    board:[{entityId:66,CARDTYPE:'HERO',HEALTH:30}]},
    opponent:{playerId:1,deckCount:22,handCount:5,secretCount:0,uncertainDamageEffects:false,
      board:[{entityId:64,CARDTYPE:'HERO',HEALTH:30}]}};
  const raw=candidates(parsed,state);
  return {parsed,state,raw,cast:raw.find(a=>a.id==='o1t0'),trade:raw.find(a=>a.id==='o2')};
}

test('Snake Oil options share a POWER entity but preserve the two client ids and network actions',()=>{
  const {state,parsed,raw,cast,trade}=fixture();
  assert.deepEqual(raw.map(a=>[a.id,a.type]),[['o0','END_TURN'],['o1t0','POWER'],['o2','TRADE']]);
  assert.match(describe(state,trade),/Trade Snake Oil for 1 mana/);
  assert.equal(actionFor(raw,{kind:'play',id:88}),undefined);
  assert.equal(actionFor(raw,{kind:'play',id:88,targetId:64}),cast);
  assert.equal(actionFor(raw,{kind:'trade',id:88}),trade);
  const {s,legal}=shadowView(parsed,state,raw);
  assert.deepEqual(legal.map(a=>a.kind),['end','play','trade']);
  const v=vocabulary([loadList('priest-shadow')]);
  assert.ok(v.index.has('Snake Oil'));
  const {acts}=encode(s,legal,v);
  assert.equal(acts[2][6+v.index.get('Snake Oil')],1);
  assert.equal(acts[2][6+v.size],.1);
  assert.equal(acts[1][6+v.size],0);
});

test('trade needs the actual offer, enough mana, a nonempty deck and a resolved cast option',()=>{
  for(const change of [
    (p,s)=>s.me.mana=0,(p,s)=>s.me.deckCount=0,p=>p.options.items.pop(),
    p=>p.options.items[2].error='REQ_NOT_ENOUGH_MANA',p=>p.entities.get(88).tags.TRADEABLE='0',
    p=>p.options.items.splice(1,1),p=>p.entities.get(88).tags.CONTROLLER='1'
  ]){
    const {state,parsed}=fixture();
    change(parsed,state);
    assert.ok(!candidates(parsed,state).some(a=>a.type==='TRADE'));
  }
  const {state,parsed}=fixture();
  parsed.options.items.push({...parsed.options.items[2],index:3});
  assert.equal(candidates(parsed,state).filter(a=>a.type==='TRADE').length,1);
});

test('one drag into the friendly deck across client sizes, no board drop or click',async()=>{
  const {state,trade,cast}=fixture();
  for(const [w,h,x,y] of [[1600,900,1348,535],[1366,768,1151,457],[1920,1080,1618,642]]){
    const box=contentBox(w,h),from=handGrab(box,0,2),steps=plan(box,state,trade),calls=[];
    await run(steps,{drag:async(...args)=>{calls.push(args);return {}}});
    assert.deepEqual(calls.map(c=>c.map(Math.round)),[[Math.round(from.x),Math.round(from.y),x,y]]);
    assert.match(plan(box,state,cast)[1].what,/^target/);
    assert.throws(()=>plan(box,state,{...trade,type:'POWER'}),/target/);
    assert.throws(()=>plan(box,state,{...trade,entityId:61}),/Invalid/);
  }
});

test('trade receipt requires spent mana, a replacement and stable deck size',()=>{
  const {state,trade}=fixture();
  const after=structuredClone(state);
  after.me.hand.shift();
  assert.equal(verdict(state,trade,after),'pending');
  after.me.hand.push({entityId:100});
  assert.equal(verdict(state,trade,after),'pending');
  after.me.mana=0;
  assert.equal(verdict(state,trade,after),'ok');
  after.me.deckCount--;
  assert.equal(verdict(state,trade,after),'pending');
  after.me.hand.shift();
  assert.equal(verdict(state,trade,after),'misfire');
});

test('save a blank Oil for trading, keep Oracle damage and take a visible last point',()=>{
  const {state,raw,trade,cast}=fixture();
  const legal=()=>constrainActions(state,raw);
  assert.ok(legal().includes(trade));
  assert.ok(!legal().includes(cast));
  state.me.board.push({entityId:32,cardId:'GDB_310',CARDTYPE:'MINION',HEALTH:2,ATK:2,text:'Spell Damage +1. Spellburst: Draw 2 spells.'});
  state.opponent.board[0].DAMAGE=29;
  assert.ok(legal().includes(cast));
  assert.equal(prepare(state,legal()).lethal?.action.id,cast.id);
  state.opponent.secretCount=1;
  assert.notEqual(prepare(state,legal()).lethal?.source,'shadow_burn_lethal');
  state.opponent.secretCount=0;
  state.me.board[1].SILENCED=1;
  assert.ok(!legal().includes(cast));
});

test('a forced fatal draw cannot be traded into',()=>{
  const {state,raw,trade}=fixture();
  state.me.board[0].DAMAGE=29;
  state.me.deckCount=1;state.me.drawHazards=[3];
  assert.ok(!constrainActions(state,raw).includes(trade));
});

test('spend otherwise idle mana without displacing a useful action or forcing a risky draw',()=>{
  const {state,raw,trade}=fixture();
  const canPass=()=>constrainActions(state,raw).some(a=>a.type==='END_TURN');
  assert.deepEqual(constrainActions(state,raw),[trade]);
  state.me.drawHazards=[3];
  assert.ok(canPass());
  state.me.drawHazards=[];
  state.me.hand.push({entityId:90,cardId:'GDB_310',baseCost:3,CARDTYPE:'MINION'});
  assert.ok(canPass());
  state.me.hand.pop();
  state.opponent.board.push({entityId:12,CARDTYPE:'MINION',text:'After your opponent draws a card, increase its Cost by (1).'});
  assert.ok(canPass());
  state.opponent.board[1].text='Battlecry: Draw a card.';
  assert.equal(canPass(),false);
  state.me.mana=2;
  raw.push({id:'o3',entityId:61,type:'POWER'});
  assert.ok(constrainActions(state,raw).some(a=>a.id==='o3'));
});

test('Oil lethal counts both Attendant auras only with active spell damage and enough damage through armor',async()=>{
  const {oilFinisher}=await import('../src/shadow-turn.mjs');
  const {state,raw,cast}=fixture();
  const minion=(cardId,entityId)=>({entityId,cardId,CARDTYPE:'MINION',HEALTH:3,ATK:1});
  state.me.board.push(minion('SW_446',32));
  state.opponent.board.push(minion('SW_446',33));
  const hero=state.opponent.board[0];
  hero.DAMAGE=28;hero.ARMOR=1;
  assert.equal(oilFinisher(state,raw),null);
  state.me.board.push(minion('GDB_310',34));
  assert.equal(oilFinisher(state,raw),cast);
  hero.ARMOR=2;
  assert.equal(oilFinisher(state,raw),null);
  hero.ARMOR=1;
  state.opponent.board[1].SILENCED=1;
  assert.equal(oilFinisher(state,raw),null);
});

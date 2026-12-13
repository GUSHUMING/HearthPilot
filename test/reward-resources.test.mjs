import test from 'node:test';
import assert from 'node:assert/strict';
import {newGame,loadList,rawCard,cardDb} from '../src/selfplay.mjs';
import {apply,moves,hero,handCard} from '../src/sim.mjs';
import {resourceEvent,coinWitness} from '../src/reward-resources.mjs';

const end={kind:'end'};
const pass=s=>apply(s,end).s;
const start=(mine='warrior-control',other='priest-shadow')=>newGame({lists:[mine,other].map(loadList),seed:1});
const roundTwo=()=>pass(pass(start()));
const opener=()=>pass(start());
const card=(id,i)=>handCard(rawCard(cardDb()[id],i),true);
function playCoin(s){
  const legal=moves(s),coin=s.hand.find(c=>c.raw.cardId==='GAME_005');
  const chosen=legal.find(m=>m.kind==='play'&&m.id===coin.id);
  const result=apply(s,chosen);
  return {legal,chosen,result,proof:coinWitness(s,legal,chosen,result)};
}

test('armorMiss requires the legal basic power on a voluntary end, never unused mana alone',()=>{
  const s=roundTwo(),legal=moves(s),power=legal.find(m=>m.kind==='power'),result=apply(s,end);
  assert.equal(resourceEvent(s,legal,end,result),'armorMiss');
  const alternate=apply(s,power);
  assert.equal(hero(alternate.s,'me').armor-hero(s,'me').armor,2);
  assert.equal(resourceEvent(s,legal,power,alternate),null);
  assert.equal(resourceEvent(s,[end],end,result),null);
  assert.equal(resourceEvent(s,[power],end,result),null);
  assert.equal(resourceEvent(s,legal,end,{...result,exact:false}),null);
  for(const lower of [start(),alternate.s,opener(),{...s,mana:0}])
    assert.equal(resourceEvent(lower,moves(lower),end,apply(lower,end)),null);
});

test('preserve armor discounts and decline an ambiguous end or alternate hero power',()=>{
  const s=roundTwo(),legal=moves(s),result=apply(s,end);
  for(const change of [
    {hand:[card('TOY_907',801)]},{hand:[{...s.hand[0],temp:true}]},
    {choice:{kind:'site'}},{timers:[{effect:'loseArmor'}]},
    {power:{...s.power,bullet:1}},{power:{...s.power,selfHit:1}},
    {power:{...s.power,used:true}},{power:{...s.power,id:999}},
    {weapon:{name:'Unknown'}},{secrets:[{}]},
    {opp:[...s.opp,{type:'MINION',hp:1,text:'Inspire: Deal 2 damage.'}]},
    {me:[...s.me,{type:'MINION',hp:1,text:'At the end of your turn, draw a card.'}]},
    {them:{...s.them,timers:[{}]}},
  ])assert.equal(resourceEvent({...s,...change},legal,end,result),null,JSON.stringify(change));
});

test('coinWaste requires a certified Coin followed immediately by end',()=>{
  const s=opener(),{legal,chosen,result,proof}=playCoin(s),next=result.s;
  assert.ok(proof);
  assert.equal(resourceEvent(s,legal,chosen,result),null);
  const options=moves(next),done=apply(next,end);
  assert.equal(resourceEvent(next,options,end,done),null);
  assert.equal(resourceEvent(next,options,end,done,proof),'coinWaste');
  assert.equal(coinWitness(next,options,end,done),null);
  assert.equal(coinWitness(s,[chosen],chosen,result),null);
  assert.equal(coinWitness(s,legal,chosen,{...result,exact:false}),null);
  const hit=options.find(m=>m.kind==='power'&&m.targetId===hero(next,'opp').id);
  const afterHit=apply(next,hit);
  assert.equal(resourceEvent(next,options,hit,afterHit,proof),null);
  assert.equal(coinWitness(next,options,hit,afterHit),null);
  const later=afterHit.s;
  assert.equal(resourceEvent(later,moves(later),end,apply(later,end),proof),null);
  // A matching seed does not make the next game the same turn.
  const repeat=playCoin(opener()).result.s;
  assert.equal(resourceEvent(repeat,moves(repeat),end,apply(repeat,end),proof),null);
});

test('no Coin charge for a discard deck, Aftershocks, Spellburst, avoiding overdraw or reducing hand size',()=>{
  for(const deck of ['warlock-boar','warrior-control','warlock-discard'])
    assert.equal(playCoin(pass(start('priest-shadow',deck))).proof,null);
  const s=opener();
  const full={...s,hand:[...s.hand,...Array.from({length:4},(_,i)=>card('DS1_233',850+i))]};
  assert.equal(playCoin(full).proof,null);
  const oracle=card('GDB_310',812);
  const board={...s,me:[...s.me,{...oracle,cardId:'GDB_310',type:'MINION',side:'me'}]};
  assert.equal(playCoin(board).proof,null);
  const {legal,chosen,result}=playCoin(s);
  assert.equal(coinWitness({...s,hand:[...s.hand.slice(1),card('DEEP_010',850)]},legal,chosen,result),null);
});

test('no resource penalty for Life Tap, sacrificing a Boar or taking a discard action',()=>{
  const s=start('warlock-boar');
  s.hand=[card('SW_075',811),card('LOOT_017',812),card('CATA_490',813),card('BE_017',814)];
  s.mana=8;
  const after=apply(s,{kind:'play',id:811}).s,legal=moves(after);
  for(const move of [legal.find(m=>m.kind==='power'),legal.find(m=>m.id===812),
    legal.find(m=>m.id===813&&m.targetId===814),end]){
    assert.ok(move);
    assert.equal(resourceEvent(after,legal,move,apply(after,move)),null);
  }
});

test('hidden deck order, enemy hand and the outcome after passing are never consulted',()=>{
  const fail=()=>assert.fail('hidden state access');
  const hide=s=>{
    Object.defineProperty(s,'deck',{get:fail});
    Object.defineProperty(s.them,'deck',{get:fail});
    Object.defineProperty(s.them,'hand',{get:fail});
    return Object.freeze(s);
  };
  const s=opener(),{legal,chosen,result}=playCoin(s),next=result.s,options=moves(next);
  const armor=roundTwo(),available=moves(armor),done={exact:true,get s(){return fail()}};
  const proof=coinWitness(hide(s),legal,chosen,{...result,s:hide(next)});
  assert.equal(resourceEvent(next,options,end,done,proof),'coinWaste');
  assert.equal(resourceEvent(hide(armor),available,end,done),'armorMiss');
});

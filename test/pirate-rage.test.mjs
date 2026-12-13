import test from 'node:test';
import assert from 'node:assert/strict';
import {loadList,newGame,cardDb,rawCard} from '../src/selfplay.mjs';
import {apply,body,moves,handCard,hero,beginTurn,flip} from '../src/sim.mjs';
import {parsePower,candidates} from '../src/power.mjs';
import {plan} from '../src/execute.mjs';
import {mainDeck} from '../src/game-decks.mjs';

const deck=loadList('warrior-pirate-rage'),db=cardDb();
const raw=(card,id)=>rawCard(db[card],id);
function table(...ids){
  const s=newGame({lists:[deck,deck],seed:110});
  s.hand=ids.map((id,i)=>handCard(raw(id,100+i),true));s.mana=10;
  s.me.push(body(raw('GVG_075',200),'me'),body(raw('CFM_637',201),'me'));
  s.opp.push(body(raw('GVG_075',300),'opp'));
  return s;
}
function step(s,id,targetId,kind='play'){
  const m=moves(s).find(m=>m.kind===kind&&m.id===id&&m.targetId===targetId);
  assert.ok(m,'missing '+kind+' '+id+' -> '+targetId);
  return apply(s,m).s;
}
test('rage variant matches the 30-card user deck including both Core Sky Raiders',()=>{
  const decoded=mainDeck(deck.deckCode);
  assert.equal(decoded.size,30);
  const ids=new Map(Object.values(db).map(c=>[c.dbfId,c.id.replace(/^CORE_/,'')]));
  assert.deepEqual(Object.fromEntries(decoded.cards.map(([id,n])=>[ids.get(id),n])),deck.cards);
});
test('Jam Session buffs just one ally, kills a 1/1 and locks one crystal next turn only',()=>{
  const s=table('JAM_013');
  assert.deepEqual(moves(s).filter(m=>m.id===100).map(m=>m.targetId),[200,201]);
  const t=step(s,100,200);
  assert.equal(t.me.find(b=>b.id===200).hp,6);
  assert.equal(t.me.some(b=>b.id===201),false);
  assert.equal(t.opp.find(b=>b.id===300).hp,2);
  const opp=flip(t);beginTurn(opp);assert.equal(opp.mana,opp.crystals);
  const mine=flip(opp);beginTurn(mine);assert.equal(mine.mana,mine.crystals-1);
  beginTurn(mine);assert.equal(mine.mana,mine.crystals);
});
test('Nightmares has a sweep or damaged target, never buffs an undamaged unit',()=>{
  const s=table('EDR_570','EDR_570');
  assert.deepEqual(moves(s).filter(m=>m.id===100).map(m=>m.targetId),[undefined]);
  const t=step(s,100);
  assert.deepEqual(moves(t).filter(m=>m.id===101).map(m=>m.targetId),[undefined,200,300]);
  const u=step(t,101,200);
  assert.equal(u.me.find(b=>b.id===200).hp,4);
  assert.equal(u.opp.find(b=>b.id===300).hp,2);
});
test('Axe infuses in hand after two friendly deaths and buffs on the final swing',()=>{
  for(const extra of [false,true]){
    const s=table('REV_933','EDR_570');
    if(extra)s.me.push(body(raw('CFM_637',202),'me'));
    const t=step(s,101);
    assert.equal(t.hand[0].raw.cardId,extra?'REV_933t':'REV_933');
    assert.equal(s.hand[0].raw.cardId,'REV_933');
    const armed=step(t,100);assert.equal(armed.weapon.durability,3);
    armed.weapon.durability=1;
    const u=step(armed,hero(armed,'me').id,hero(armed,'opp').id,'attack');
    assert.equal(u.weapon,null);
    assert.equal(u.me.find(b=>b.id===200).atk,extra?4:3);
    assert.equal(u.me.find(b=>b.id===200).hp,4);
  }
});
test('Nightmares in Power options keeps targets scoped to the correct branch',()=>{
  const option=['id=9','option 1 type=POWER mainEntity=11 error=NONE',
    'subOption 0 entity=[id=30 cardId=EDR_570A] error=NONE',
    'subOption 1 entity=[id=31 cardId=EDR_570B] error=NONE',
    'target 0 entity=12 error=NONE','target 1 entity=13 error=INVALID_TARGET']
    .map(x=>'D 00:00:00 GameState.DebugPrintOptions() - '+x).join('\n');
  const state={status:'RUNNING',step:'MAIN_ACTION',me:{current:true,playerId:1,hand:[raw('EDR_570',11)],board:[raw('GVG_075',12)]},opponent:{board:[]}};
  const choices=candidates(parsePower(option),state);
  assert.deepEqual(choices.map(c=>[c.chooseSide,c.targetId]),[[0,undefined],[1,12]]);
  assert.equal(candidates(parsePower(option.replace('EDR_570B','UNKNOWN')),state).length,0);
  const box={x:0,y:0,w:1366,h:768};
  assert.deepEqual(choices.map(c=>plan(box,state,c).length),[3,4]);
});

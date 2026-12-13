import test from 'node:test';
import assert from 'node:assert/strict';
import {newGame,cardDb,loadList,rawCard} from '../src/selfplay.mjs';
import {apply,body,handCard,hero,moves} from '../src/sim.mjs';
import {deckEvent} from '../src/reward-control.mjs';
import {Arena} from '../src/selfplay-env.mjs';

const lists=['warrior-control','priest-shadow'].map(loadList);
const hand=(id,n=501)=>handCard(rawCard(cardDb()[id],n),true);
const minion=(id,atk=2,hp=2,side='opp')=>body({
  entityId:id,name:'Vanilla',CARDTYPE:'MINION',ATK:atk,HEALTH:hp,text:''
},side);
function board(id='DEEP_010'){
  const s=newGame({lists,seed:33});
  s.mana=s.crystals=10;s.hand=[hand(id)];s.cardEvents=105;
  s.opp.push(minion(803),minion(804));
  return s;
}
function transition(s,target){
  const l=moves(s),m=l.find(x=>x.kind==='play'&&x.id===501&&x.targetId===target);
  assert.ok(m,'requires a legal play');
  return [s,l,m,apply(s,m),{},'warrior-control'];
}
const event=(s,target)=>deckEvent(...transition(s,target));
function tired(fatigue=5){
  const s=board('EX1_606');s.deck=[];s.opp.length=1;s.fatigue=fatigue;
  return s;
}

test('arena dispatches by the seated deck after swapping, with v2 kept separate',()=>{
  function resolve(tactics,profiles){
    const a=new Arena({lists,n:1,tactics,profiles,swap:true,seed:1});
    const t=a.tables[0];
    assert.deepEqual(t.seats,[1,0]);
    t.s=board('DEEP_010');
    a.settle(t);
    const advance=kind=>a.step([t.legal.findIndex(m=>m.kind===kind)])[0].tactics;
    assert.equal(advance('play'),undefined);
    return advance('end')?.details?.[0];
  }
  const profiles=['priest-shadow','warrior-control'];
  assert.deepEqual(resolve('specialized',profiles),{kind:'clearGain',ago:1});
  assert.notEqual(resolve('detailed',profiles)?.kind,'clearGain');
  assert.notEqual(resolve('specialized',profiles.slice().reverse())?.kind,'clearGain');
});

test('one-sided deterministic sweeps remove multiple actual attackers and preserve the controller',()=>{
  for(const id of ['BT_117','DEEP_010','AV_108','YOG_502','YOG_502t','GDB_142']){
    const s=board(id);hero(s,'me').armor=4;
    assert.equal(event(s),'clearGain',id);
  }
  const t=board('DED_518');t.opp[2].hp=1;
  assert.equal(event(t,803),'clearGain');
  const u=board();u.opp.splice(1,2,...[21,22,23].map(i=>minion(i,1,1)));
  assert.equal(event(u),'clearGain');
});

test('no bonus for small, partial, random, symmetric or triggered clears',()=>{
  for(const change of [
    s=>s.opp.pop(),s=>s.opp[1].atk=0,s=>s.opp[1].atk=1,
    s=>s.opp[1].hp=4,s=>s.me.push(minion(807,1,1,'me')),
    s=>s.opp[1].text='Deathrattle: Summon a Demon.',
    s=>s.opp[1].reborn=true,s=>s.opp[1].dormant=true,
    s=>s.opp[1].domain=1,s=>s.opp[1].frozen=true,
    s=>s.them.secretCount=1,s=>s.hand[0].temp=true
  ]){
    const s=board();change(s);assert.equal(event(s),null,String(change));
  }
  assert.equal(event(board('EX1_407')),null);
});

test('fatigue loss is measured after Armor, and a strictly better Armor Up must actually be legal',()=>{
  assert.equal(event(tired(0)),null);
  assert.equal(event(tired(2)),null);
  // A spare two mana can still buy Armor Up after Shield Block. The
  // extra point may matter, and the actions are no longer alternatives.
  assert.equal(event(tired(3)),null);
  const t=tired(3);t.mana=2;
  assert.equal(event(t),'fatigueWaste');
  t.power.used=true;
  assert.equal(event(t),null);
  const u=tired(5);u.power.used=true;
  assert.equal(event(u),'fatigueWaste');
  const v=tired(3);v.mana=2;
  const args=transition(v);args[1]=args[1].filter(m=>m.kind!=='power');
  assert.equal(deckEvent(...args),null);
});

test('fatigue penalty excludes prevention, a real draw, active effects, a new minion, terminal damage and discounts',()=>{
  for(const change of [
    s=>s.weapon={cardId:'BT_781',atk:1,durability:2,text:''},
    s=>s.deck=[rawCard(cardDb().REV_018,701)],
    s=>s.hand.push(hand('DEEP_010',502)),
    s=>s.me.push(minion(811,3,3,'me')),
    s=>hero(s,'me').hp=1,
    s=>{s.hand=[hand('TTN_469')];s.armorChanged=true},
    s=>s.timers=[{left:1,effect:'loseArmor',n:5}]
  ]){
    const s=tired();change(s);assert.equal(event(s),null,String(change));
  }
});

test('only the selected, legal, exact, non-forced and same-seat action can earn credit',()=>{
  for(const change of [
    a=>a[1]=[a[2]],a=>a[2]={...a[2],id:999},a=>a[3].exact=false,
    a=>a[3].s.seat=1,a=>a[3].s.choice={kind:'discover'},a=>a[5]='warrior-pirate',a=>a[5]=undefined,
    a=>hero(a[3].s,'opp').hp=0
  ]){
    const args=transition(board());change(args);assert.equal(deckEvent(...args),null,String(change));
  }
});

test('the witness never reads the opponent hand, draw order or a random outcome',()=>{
  for(const [s,expected] of [[board(),'clearGain'],[tired(),'fatigueWaste']]){
    const args=transition(s),deny=()=>{throw Error('hidden input')};
    for(const state of [args[0],args[3].s]){
      for(const key of ['hand','deck'])Object.defineProperty(state.them,key,{get:deny});
      state.deck=new Proxy(state.deck,{get(a,k){if(k==='length')return a.length;deny()}});
      Object.defineProperty(state,'seed',{get:deny});
    }
    assert.equal(deckEvent(...args),expected);
  }
});

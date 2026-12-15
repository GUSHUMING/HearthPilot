import test from 'node:test';
import assert from 'node:assert/strict';
import {cardDb,rawCard,newGame,loadList} from '../src/selfplay.mjs';
import {apply,body,fromState,handCard,hero,moves} from '../src/sim.mjs';
import {constrainActions,dukeSetup} from '../src/policy.mjs';
import {guardPick} from '../src/net-guards.mjs';
import {shadowView} from '../src/selfplay-shadow.mjs';
import {lethalStrike} from '../src/lethal.mjs';

const db=cardDb(),list=loadList('warlock-discard');
const card=(key,id,over={})=>({...rawCard(db[key],id),...over});
const power=(entityId,targetId)=>({type:'POWER',entityId,targetId,id:'a'+entityId+'t'+(targetId??'')});
const end={id:'o0',type:'END_TURN'};
const face=power(5,2),pick=power(10,6);
const opponent=(entityId,ATK,HEALTH)=>({entityId,ATK,HEALTH,CARDTYPE:'MINION',name:'Opponent'});
const state=()=>({turn:17,status:'RUNNING',step:'MAIN_ACTION',
 me:{heroClass:'WARLOCK',playerId:1,current:true,mana:7,maxMana:9,deckCount:4,
   board:[card('HERO_07',1,{HEALTH:15}),card('CATA_493',5,{ATK:21,HEALTH:21,DAMAGE:8,RUSH:1})],
   hand:[card('RLK_534',6),card('CATA_490',10),card('RLK_534',7),card('SCH_147',22)]},
 opponent:{playerId:2,board:[card('HERO_07',2,{HEALTH:28}),opponent(50,2,6),opponent(76,1,3)]}});
const menu=[end,pick,power(10,7),power(10,22),power(6),power(7),face,power(5,50),power(5,76)];

test('Chronoclaws cannot hide a surviving Rush kill behind two six-health Taunts',()=>{
 const s=state();
 s.me.mana=0;
 s.me.board[0].ATK=4;
 s.me.board.push(card('END_016',14,{HEALTH:3,DAMAGE:2}));
 Object.assign(s.me.board[1],{ATK:12,HEALTH:12,DAMAGE:0});
 s.opponent.board.splice(1,2,card('CFM_790',62,{TAUNT:1}),card('RLK_532',8,{ATK:3,HEALTH:6,TAUNT:1}));
 const a=[end,power(1,8),power(1,62),power(5,8),power(5,62)];
 const out=constrainActions(s,a);
 assert.ok(!out.includes(end));
 assert.deepEqual(out.filter(x=>x.entityId===5).map(x=>x.targetId),[8,62]);
 assert.ok(!out.some(x=>x.targetId===2));
 s.opponent.board[1].DIVINE_SHIELD=1;
 s.opponent.board[2].POISONOUS=1;
 assert.ok(constrainActions(s,a).includes(end));
});

test('actual discard targets survive the body preference and the Duke waits for growth',()=>{
 const s=state(),actions=constrainActions(s,menu);
 assert.deepEqual(actions.filter(x=>x.entityId===10&&[6,7].includes(x.targetId)).map(x=>x.targetId),[6,7]);
 assert.equal(guardPick(s,actions,face)?.action,pick);
 assert.equal(guardPick(s,actions,power(5,50)),null);
 assert.equal(lethalStrike(s,actions),null);
 s.opponent.board[0].HEALTH=21;
 assert.equal(dukeSetup(s,menu),null);
 assert.equal(lethalStrike(s,menu)?.action.entityId,5);
});

test('no extra attack from a silenced Duke, a Rush-only menu, or an unaffordable second Barrage',()=>{
 const s=state();
 s.opponent.board[0].HEALTH=30;
 assert.equal(dukeSetup(s,menu)?.action,pick);
 assert.equal(dukeSetup(s,menu.filter(a=>a!==face)),null);
 s.me.mana=6;
 assert.equal(dukeSetup(s,menu),null);
 s.me.mana=7;
 s.me.board[1].SILENCED=1;
 assert.equal(dukeSetup(s,menu),null);
});

test('a ready Chamber can grow the Duke again, but no forced draw into lethal Shreds',()=>{
 const s=state(),use=power(20),a=[...menu,use];
 s.me.board.push(card('WON_103',20,{DAMAGE:1}));
 Object.assign(s.me.board[1],{ATK:19,HEALTH:19});
 s.me.drawHazards=[3,3];
 assert.equal(guardPick(s,a,pick)?.action,use);
 s.me.board[0].HEALTH=6;
 assert.equal(dukeSetup(s,a)?.action,pick);
 s.me.board[0].HEALTH=15;
 s.me.board.at(-1).LOCATION_ACTION_COOLDOWN=1;
 assert.equal(dukeSetup(s,a)?.action,pick);
});

test('Chamber copies point to distinct real hand cards even with a filtered menu',()=>{
 const s=state(),offer=[card('RLK_534',212),card('SCH_147',218),card('RLK_534',219)];
 s.choice={type:'GENERAL',source:card('WON_103',20),entities:offer};
 const a=[{id:'c219',type:'CHOICE',entityId:219},{id:'c218',type:'CHOICE',entityId:218}];
 const v=shadowView({entities:new Map()},s,a);
 assert.deepEqual(v.s.choice,{kind:'site',options:[6,22,7]});
 assert.deepEqual(v.legal.map(m=>m.id),[7,22]);
 assert.deepEqual(a.map(x=>x.entityId),[219,218]);
 assert.ok(!v.s.deck.some(c=>[212,218,219].includes(c.entityId)));
});

test('chosen discard grows the damaged Duke once and counts only unavoidable missile hits',()=>{
 const s=state(),move={kind:'play',id:10,targetId:6};
 const resolve=()=>apply(fromState(s,menu,{full:true}),move);
 const random=resolve();
 assert.equal(random.exact,false);
 assert.equal(random.s.faceDealt,0);
 const b=random.s.me.find(c=>c.id===5);
 assert.deepEqual([b.atk,b.hp,b.maxHp],[23,15,23]);
 s.opponent.board.splice(1,1);
 assert.equal(resolve().s.faceDealt,2);
 s.opponent.board[1].DIVINE_SHIELD=1;
 assert.equal(resolve().s.faceDealt,1);
 s.opponent.board.length=1;
 const first=resolve();
 assert.equal(first.exact,true);
 assert.equal(first.s.faceDealt,5);
 const second=apply(first.s,{kind:'play',id:7});
 assert.equal(second.s.faceDealt,10);
 assert.equal(second.s.me.find(c=>c.id===5).atk,23);
 assert.equal(second.s.mana,0);
});

test('same missile hits, 21 attack leaves one health and 23 kills',()=>{
 const st=state(),hit={kind:'attack',id:5,targetId:2},occ={kind:'play',id:10,targetId:6},cast={kind:'play',id:7};
 const line=seq=>{
  const g=newGame({lists:[list,list],seed:72});
  const duke={...body(st.me.board[1],'me'),canAttack:true,rushOnly:false,targets:new Set([2,50,76]),maxAttacks:1};
  let s={...g,mana:7,crystals:9,hand:st.me.hand.map(c=>handCard(c,true)),me:[...g.me,duke],
    opp:[{...g.opp[0],hp:28},...st.opponent.board.slice(1).reverse().map(c=>body(c,'opp'))]};
  for(const m of seq){
   assert.ok(moves(s).some(x=>x.kind===m.kind&&x.id===m.id&&x.targetId===m.targetId));
   s=apply(s,m).s;
  }
  return [hero(s,'opp').hp,...s.opp.slice(1).map(c=>c.hp)];
 };
 assert.deepEqual(line([hit,occ,cast]),[1,2,3]);
 assert.deepEqual(line([occ,hit,cast]),[0,2,3]); // missiles stop dealing damage to a defeated hero
 assert.deepEqual(line([occ,cast,hit]),[-1,2,3]);
});

test('last charge of Chamber discards the Egg, grows the Duke and draws two after a Shred',()=>{
 const g=newGame({lists:[list,list],seed:9});
 const duke=body(card('CATA_493',5,{ATK:19,HEALTH:19,DAMAGE:8}),'me');
 const loc=card('WON_103',20);
 let s={...g,mana:7,crystals:9,hand:[handCard(card('SCH_147',22),true),handCard(card('RLK_534',6),true)],me:[...g.me,duke],
  deck:[card('TIME_025t',201),card('SCH_147',27),card('CATA_499',28)],locations:1,
  sites:[{id:20,ready:true,durability:1,text:loc.text.replace(/\[x\]/g,'').replace(/\s+/g,' ').trim()}]};
 assert.ok(moves(s).some(m=>m.kind==='use'&&m.id===20));
 s=apply(s,{kind:'use',id:20}).s;
 assert.equal(s.locations,0);
 assert.deepEqual([...s.choice.options].sort((a,b)=>a-b),[6,22]);
 s=apply(s,{kind:'choose',id:22}).s;
 assert.deepEqual(s.hand.map(c=>c.id),[6,27,28]);
 assert.deepEqual(s.me.filter(b=>b.type==='MINION').map(b=>[b.atk,b.hp]),[[21,13],[2,1],[2,1]]);
 assert.equal(hero(s,'me').hp,27);
 assert.equal(s.discardCount,1);
});

test('direct Barrage finishes alongside a ready 23 attack Duke even above the usual burn threshold',()=>{
 const s=state();
 Object.assign(s.me.board[1],{ATK:23,HEALTH:23});
 s.opponent.board.length=1;
 s.me.hand=[s.me.hand[0]];
 s.me.mana=4;
 const cast=power(6);
 const out=constrainActions(s,[end,face,cast]);
 assert.ok(out.includes(cast));
 assert.ok(out.includes(face));
});

test('weapon ordering never hides an already lethal face attack',()=>{
 const s=state();
 s.me.board.push(card('END_016',14));
 s.me.board[0].ATK=4;
 s.me.mana=0;
 s.opponent.board[0].HEALTH=21;
 const out=constrainActions(s,[end,power(1,2),face,power(5,50)]);
 assert.equal(lethalStrike(s,out)?.action,face);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {cardDb,loadList,newGame,rawCard} from '../src/selfplay.mjs';
import {apply,body,handCard,moves,beginTurn} from '../src/sim.mjs';
import {vocabulary,encode} from '../src/selfplay-encode.mjs';
import {focusDims,focusEncode} from '../src/wild-focus-encode.mjs';
import {demonstrate} from '../train/wild-focus-teacher.mjs';

const db=cardDb(),raw=(k,i)=>rawCard(db[k],i);
const lists=['wild427-guidance','wild427-libram'].map(loadList);
const board=(hand=[],deck=[])=>{
 const s=newGame({lists,seed:228});
 return {...s,mana:10,crystals:10,hand:hand.map((k,i)=>handCard(raw(k,10+i),true)),
   deck:deck.map((k,i)=>raw(k,30+i))};
};
function step(s,m){
 const x=moves(s).find(o=>Object.keys(m).every(k=>m[k]===o[k]));
 assert.ok(x,JSON.stringify(m));return apply(s,x).s;
}

test('Barnes summons a 1/1 C’Thun with two distinct abilities now and two next turn',()=>{
 let s=step(board(['KAR_114'],['BE_013']),{kind:'play',id:10});
 const god=s.me.find(b=>b.cardId==='BE_013');
 assert.equal(god.hp,1);
 s=step(s,{kind:'use',id:god.id,targetId:'BE_013t1'});
 assert.equal(s.opp[0].hp,24);
 s=step(s,{kind:'use',id:god.id,targetId:'BE_013t4'});
 assert.equal(moves(s).filter(m=>m.id===god.id).length,0);
 s=step(step(s,{kind:'end'}),{kind:'end'});
 s.opp.push(body(raw('BT_020',71),'opp'));
 assert.deepEqual(moves(s).filter(m=>m.id===god.id).map(m=>m.targetId),['BE_013t2','BE_013t3']);
 s=step(s,{kind:'use',id:god.id,targetId:'BE_013t2'});
 s=step(s,{kind:'use',id:god.id,targetId:'BE_013t3'});
 assert.ok(!moves(s).some(m=>m.id===god.id));
 s=step(step(s,{kind:'end'}),{kind:'end'});
 assert.ok(moves(s).some(m=>m.id===god.id&&m.kind==='attack'));
});
test('the Old God multiplier is captured when summoned, per copy',()=>{
 const s=board(['BE_013']);
 s.cthunSeen=['BE_013t1','BE_013t2','BE_013t3','BE_013t4'];
 const t=step(s,{kind:'play',id:10});
 assert.equal(step(t,{kind:'use',id:10,targetId:'BE_013t1'}).opp[0].hp,6);
 assert.equal(t.opp[0].hp,30);
});
test('Sphere offers the top card before drawing and spends durability only to bottom',()=>{
 let s=step(board(['SCH_259'],['BT_020','KAR_114']),{kind:'play',id:10});
 beginTurn(s);
 assert.equal(s.choice.kind,'wildSphere');assert.equal(s.hand.length,0);
 const a=step(s,{kind:'choose',id:30}),b=step(s,{kind:'choose',id:'bottom'});
 assert.equal(a.hand[0].id,30);assert.equal(b.hand[0].id,31);
 assert.equal(a.weapon.durability,b.weapon.durability+1);
 assert.equal(b.deck.at(-1).entityId,30);
});
test('Aman’Thul lets the player select a second removal before the legendary choice',()=>{
 let s=board(['TTN_429']);
 s.opp.push(...['BT_020','KAR_711','GDB_728'].map((k,i)=>body(raw(k,40+i),'opp')));
 s=step(s,{kind:'play',id:10});
 const options=moves(s).filter(x=>x.targetId===40);
 const a=focusEncode(s,options,vocabulary(lists)).acts;
 assert.equal(options.length,2);assert.notDeepEqual(a[0],a[1]);
 s=step(s,{kind:'use',ability:2,targetId:40});
 assert.deepEqual(s.choice.options,[41,42]);
 s=step(s,{kind:'choose',id:42});
 assert.equal(s.choice.kind,'wildLegend');assert.equal(s.opp[1].id,41);
 assert.equal(s.them.grave.length,0);
});
test('Lynessa repeats a cheap Libram and Myrmidon draws once per cast',()=>{
 const s=board(['BT_025'],['BT_020','GDB_728']);
 s.me.push(body(raw('TID_098',40),'me'),body(raw('VAC_507',41),'me'));
 const t=step(s,{kind:'play',id:10,targetId:40});
 assert.equal(t.me[1].atk,s.me[1].atk+2);assert.equal(t.hand.length,2);
});
test('focus features preserve the legacy prefix, distinguish Adapt and hide deck order',()=>{
 const s=board(['BT_025'],['BT_020','KAR_114']),v=vocabulary(lists);
 s.choice={kind:'wildAdapt',options:['ds','windfury']};
 const opts=moves(s),x=focusEncode(s,opts,v),old=encode(s,opts,v);
 assert.deepEqual(focusDims(v),{obs:x.obs.length,act:x.acts[0].length});
 assert.deepEqual(x.obs.slice(0,old.obs.length),old.obs);
 assert.deepEqual(x.acts[0].slice(0,old.acts[0].length),old.acts[0]);
 assert.notDeepEqual(x.acts[0],x.acts[1]);
 assert.deepEqual(focusEncode({...s,deck:[...s.deck].reverse()},opts,v),x);
});
test('training demonstration avoids giving Wisdom to the enemy and saves an isolated Preparation',()=>{
 const s=board(['BT_025']);
 s.me.push(body(raw('BT_020',40),'me'));s.opp.push(body(raw('KAR_711',41),'opp'));
 assert.equal(demonstrate('libram',s,moves(s)).targetId,40);
 const r=board(['EX1_145']);r.mana=1;
 assert.equal(demonstrate('miracle',r,moves(r)).kind,'end');
});

test('combo demonstrations preserve an isolated Coin and use it to curve into Swindle',async()=>{
 const {refine}=await import('../train/wild-focus-combo.mjs');
 const s=board(['CFM_630']);s.mana=1;
 assert.equal(refine('miracle',s,moves(s)).kind,'end');
 s.hand.push(handCard(raw('DMF_515',11),true));
 assert.equal(refine('miracle',s,moves(s)).id,10);
});
test('Boarlock demonstrations heal with Dark Pact before Life Tap at low health',async()=>{
 const {refine}=await import('../train/wild-focus-combo.mjs');
 const s=board(['LOOT_017']);s.me[0].hp=9;
 s.me.push(body(raw('GVG_076',40),'me'));
 const m=refine('boar',s,moves(s));
 assert.equal(m.targetId,40);
 assert.equal(apply(s,m).s.me[0].hp,17);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {identify} from '../src/wild-opponent.mjs';

const variant=(id,ids,share=1)=>({id,heroClass:'WARRIOR',ids:new Set(ids),size:30,share});
const index=[variant('pirate',['a','b']),variant('control',['a','c'],10),variant('other',['d'])];
const play=(cardId,engineTurn=1)=>({cardId,engineTurn,public:true});
const game=(...publicPlays)=>({turn:3,opponent:{heroClass:'WARRIOR',publicPlays}});
test('offline identification excludes private, future, generated and duplicate evidence',()=>{
  const s=game(play('a'),play('a'),play('GAME_005'),play('b',5),{...play('b'),public:false},{...play('b'),generated:true});
  assert.equal(identify(s,index).label,'unknown');
  assert.equal(identify(s,index).observed,1);
  s.turn=5;
  assert.equal(identify(s,index).label,'pirate');
  s.opponent.initialHealth=40;
  assert.equal(identify(s,index).label,'unknown');
});
test('never combine variants or decide a tie by frequency',()=>{
  assert.equal(identify(game(play('a'),play('b')),[variant('same',['a']),variant('same',['b'])]).label,'unknown');
  assert.equal(identify(game(play('a'),play('b'),play('c')),index).label,'unknown');
  assert.equal(identify(game(play('CORE_a'),play('c')),index).label,'control');
});

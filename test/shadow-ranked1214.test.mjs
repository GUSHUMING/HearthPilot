import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {constrainActions,coinOnlyTaps} from '../src/policy.mjs';
import {prepare} from '../src/choose.mjs';
import {guardPick} from '../src/net-guards.mjs';
import {shadowBurnLethal} from '../src/shadow-turn.mjs';
import {shadowView} from '../src/selfplay-shadow.mjs';
import {encode,vocabulary} from '../src/selfplay-encode.mjs';
import {synthParsed} from '../src/regress.mjs';
import {cardDb} from '../src/selfplay.mjs';

const rows=JSON.parse(readFileSync(new URL('./fixtures/shadow-ranked1214.json',import.meta.url)));
const fixture=id=>structuredClone(rows.find(r=>r.id===id));
const hero=side=>side.board.find(c=>c.CARDTYPE==='HERO');
const spike=side=>side.board.find(c=>c.cardId==='EX1_625t');

test('G1: free trades and Life Tap coin holds leave Mind Spike and all enemy targets available',()=>{
  const {state,options}=fixture('spike');
  const hp=spike(state.me);
  const retained=constrainActions(state,options).filter(a=>a.entityId===hp.entityId);
  assert.deepEqual(retained.map(a=>a.targetId),[64,16,14,21]);
  state.me.mana=1;state.me.hand=[];
  assert.equal(coinOnlyTaps(state),false);
  hp.cardId='CS2_056';
  assert.equal(coinOnlyTaps(state),true);
});

test('empty board: no idle free or paid Mind Spike, no forced damage through secrets or unknown effects',()=>{
  const {state,options}=fixture('lethal');
  const hp=spike(state.me),foe=hero(state.opponent);
  state.me.hand=[];
  state.me.board=[hero(state.me),hp];
  const menu=options.filter(a=>a.type==='END_TURN'||a.entityId===hp.entityId&&a.targetId===foe.entityId);
  const end=()=>constrainActions(state,menu).some(a=>a.type==='END_TURN');
  assert.equal(end(),false);
  hp.COST=0;state.me.mana=0;
  assert.equal(end(),false);
  state.opponent.secretCount=1;
  assert.equal(end(),true);
  state.opponent.secretCount=0;foe.IMMUNE=1;
  assert.equal(end(),true);
  foe.IMMUNE=0;delete state.opponent.shadowEffectsKnown;
  assert.equal(end(),true);
});

test('a free Spike is not redirected into our Salesman when end turn is removed',()=>{
  const {state}=fixture('lethal');
  const hp=spike(state.me),foe=hero(state.opponent);
  hp.COST=0;
  state.me.mana=0;state.me.hand=[];
  state.me.board=[hero(state.me),hp,{entityId:45,cardId:'WW_331',CARDTYPE:'MINION',ATK:2,HEALTH:2,DEATHRATTLE:1}];
  const options=[{id:'end',type:'END_TURN'},{id:'face',type:'POWER',entityId:hp.entityId,targetId:foe.entityId},
    {id:'friendly',type:'POWER',entityId:hp.entityId,targetId:45}];
  assert.deepEqual(constrainActions(state,options).map(a=>a.id),['face']);
});

test('G1: prefer offered Glare to random Wrath under lethal pressure only',()=>{
  const {state,options}=fixture('glare');
  const guard=()=>guardPick(state,options,options[0]);
  assert.equal(guard().action.id,'c3e98');
  assert.equal(guardPick(state,options,options[2]),null);
  hero(state.me).DAMAGE=8;
  assert.equal(guard(),null);
  hero(state.me).DAMAGE=20;hero(state.opponent).DAMAGE=28;
  assert.equal(guard(),null);
  hero(state.opponent).DAMAGE=16;
  options.splice(2,1);
  assert.equal(guard(),null);
});

test('G2: activate a held Deacon first only when safe, affordable, and unpowered',()=>{
  const {state,options}=fixture('deacon');
  const guard=()=>guardPick(state,options,options.find(a=>a.id==='o1'));
  assert.equal(guard().action.id,'o4');
  state.me.mana=3;
  assert.equal(guard(),null);
  state.me.mana=4;hero(state.me).DAMAGE=23;
  assert.equal(guard(),null);
  hero(state.me).DAMAGE=0;
  const card=state.me.hand.find(c=>c.cardId==='BE_012');
  card.POWERED_UP=1;
  assert.equal(guard(),null);
  delete card.POWERED_UP;
  assert.equal(guard(),null);
});

test('Deacon abilities have distinct action vectors for new vocabularies, frozen vocabulary remains fixed',()=>{
  const {state,options}=fixture('glare');
  const {s,legal}=shadowView(synthParsed(state),state,options);
  const list=[{cards:{BE_012:2}}],db=cardDb();
  const fresh=vocabulary(list,db);
  const before=vocabulary(list,db,{names:['Dark Deacon']});
  assert.deepEqual(before.names,['Dark Deacon']);
  const old=encode(s,legal,before).acts;
  assert.deepEqual(old[0],old[2]);
  assert.equal(new Set(encode(s,legal,fresh).acts.map(a=>JSON.stringify(a))).size,4);
  const targets=state.opponent.board.filter(c=>c.CARDTYPE==='MINION');
  state.choice.type='TARGET';state.choice.entities=targets;
  const view=shadowView(synthParsed(state),state,targets.map(c=>({type:'CHOICE',entityId:c.entityId})));
  assert.equal(view.s.choice.kind,'glare');
  assert.deepEqual(view.s.choice.options,targets.map(c=>c.entityId));
});

test('G2: three swings, two Flays, Needle twice, Acupuncture and Spike deal exactly 28',()=>{
  const {state,options}=fixture('lethal');
  const full=constrainActions(state,options),foe=hero(state.opponent);
  const proof=()=>shadowBurnLethal(state,full);
  const p=prepare(state,full);
  assert.equal(p.lethal.source,'shadow_burn_lethal');
  assert.equal(p.lethal.proof.actions.length,7);
  assert.equal(p.lethal.proof.manaLeft,1);
  assert.deepEqual(p.rest,[]);
  foe.ARMOR=6;
  assert.ok(proof());
  foe.ARMOR=7;
  assert.equal(proof(),null);
  foe.ARMOR=6;
  state.me.board.find(c=>c.cardId==='SW_012').DAMAGE=2;
  assert.equal(proof(),null);
});

test('a plain Wicked Knife does not block lethal, unidentified weapons remain uncertain',()=>{
  const {state,options}=fixture('lethal');
  const weapon={CARDTYPE:'WEAPON',cardId:'CS2_082',entityId:123,HEALTH:2,ATK:1};
  state.opponent.board.push(weapon);
  assert.ok(shadowBurnLethal(state,options));
  delete weapon.cardId;
  assert.equal(shadowBurnLethal(state,options),null);
});

test('G2: avoid lethal claims with unsafe self-damage, enemy bodies, secrets or unknown triggers',()=>{
  const {state,options}=fixture('lethal');
  const proof=()=>shadowBurnLethal(state,options);
  hero(state.me).DAMAGE=26;
  assert.equal(proof(),null);
  hero(state.me).DAMAGE=1;
  state.opponent.board.push({entityId:800,CARDTYPE:'MINION',ATK:2,HEALTH:2});
  assert.equal(proof(),null);
  state.opponent.board.pop();state.opponent.secretCount=1;
  assert.equal(proof(),null);
  state.opponent.secretCount=0;state.me.pendingShadowEchoes=['foresight'];
  assert.equal(proof(),null);
  delete state.me.pendingShadowEchoes;delete state.opponent.shadowEffectsKnown;
  assert.equal(proof(),null);
});

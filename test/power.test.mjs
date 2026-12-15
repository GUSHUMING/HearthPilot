import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePower,createParser,publicState,candidates} from '../src/power.mjs';
const power=s=>s.split('\n').map(x=>`D 00:00:00 GameState.DebugPrintPower() - ${x}`).join('\n');
const fixture=power(`CREATE_GAME
GameEntity EntityID=1
tag=STATE value=RUNNING
tag=STEP value=MAIN_ACTION
Player EntityID=2 PlayerID=1
tag=CONTROLLER value=1
tag=CURRENT_PLAYER value=1
tag=RESOURCES value=3
tag=RESOURCES_USED value=1
Player EntityID=3 PlayerID=2
tag=CONTROLLER value=2
FULL_ENTITY - Creating ID=4 CardID=MY_CARD
tag=CONTROLLER value=1
tag=ZONE value=HAND
tag=CARDTYPE value=MINION
FULL_ENTITY - Creating ID=5 CardID=OP_SECRET
tag=CONTROLLER value=2
tag=ZONE value=HAND
FULL_ENTITY - Creating ID=6 CardID=DECK_SECRET
tag=CONTROLLER value=1
tag=ZONE value=DECK
FULL_ENTITY - Creating ID=7 CardID=OP_HERO
tag=CONTROLLER value=2
tag=ZONE value=PLAY
tag=CARDTYPE value=HERO`);
test('no opponent hand identity or deck order is exported',()=>{
 const s=publicState(parsePower(fixture),1);assert.equal(s.me.mana,2);assert.equal(s.opponent.handCount,1);assert.equal(s.me.deckCount,1);assert.doesNotMatch(JSON.stringify(s),/OP_SECRET|DECK_SECRET/);
});

test('public secret count blocks optimistic setup without leaking identity and changes the decision fingerprint',()=>{
 const plain=publicState(parsePower(fixture),1);
 const text=fixture+'\n'+power('FULL_ENTITY - Creating ID=8 CardID=HIDDEN_SECRET\ntag=CONTROLLER value=2\ntag=ZONE value=SECRET\ntag=CARDTYPE value=SPELL');
 const secret=publicState(parsePower(text),1,{HIDDEN_SECRET:{name:'Private secret identity'}});
 assert.equal(secret.opponent.secretCount,1);assert.equal(plain.opponent.secretCount,0);
 assert.doesNotMatch(JSON.stringify(secret),/HIDDEN_SECRET|Private secret identity/);
 assert.notEqual(secret.decisionFingerprint,plain.decisionFingerprint);
});
test('only supported valid options and targets survive',()=>{
 const options=['id=4','option 0 type=END_TURN mainEntity= error=INVALID','option 1 type=POWER mainEntity=4 error=NONE','target 0 entity=7 error=NONE','target 1 entity=5 error=REQ_ENEMY_TARGET','option 2 type=POWER mainEntity=4 error=REQ_ENOUGH_MANA','option 3 type=POWER mainEntity=6 error=NONE'].map(s=>`GameState.DebugPrintOptions() - ${s}`).join('\n');
 const p=parsePower(fixture+'\n'+options),s=publicState(p,1);assert.deepEqual(candidates(p,s).map(a=>a.id),['o0','o1t0']);
 p.game.tags.STATE='COMPLETE';assert.deepEqual(candidates(p,publicState(p,1)),[]);
});
test('a Forge-only POWER offer is never turned into an unaffordable cast',()=>{
 const cards={MY_CARD:{cost:4,text:'<b>Forge:</b> Gain 3 Armor first.'}};
 const menu=(...opts)=>['id=8','option 0 type=END_TURN mainEntity= error=NONE',...opts]
  .map(s=>'GameState.DebugPrintOptions() - '+s).join('\n');
 const choice=(available,liveCost)=>{
  const opts=menu('option 1 type=POWER mainEntity=4 error=NONE',
    'option 2 type=POWER mainEntity=4 error='+(available?'NONE':'REQ_ENOUGH_MANA'));
  const costTag=liveCost==null?'':'\n'+power('TAG_CHANGE Entity=4 tag=COST value='+liveCost);
  const parsed=parsePower(fixture+costTag+'\n'+opts);
  return candidates(parsed,publicState(parsed,1,cards)).map(a=>a.id);
 };
 assert.deepEqual(choice(false),['o0']);
 assert.deepEqual(choice(true,2),['o0','o1']);
});

test('only active and locally controlled Shadow echoes are exposed',()=>{
 const effects=power(`FULL_ENTITY - Creating ID=20 CardID=BE_223e
tag=CONTROLLER value=1
tag=ZONE value=PLAY
tag=CARDTYPE value=ENCHANTMENT
FULL_ENTITY - Creating ID=21 CardID=BE_221e1
tag=CONTROLLER value=2
tag=ZONE value=PLAY
tag=CARDTYPE value=ENCHANTMENT`);
 const parser=createParser().feed(fixture+'\n'+effects+'\n');
 const first=publicState(parser.result(),1);
 assert.deepEqual(first.me.pendingShadowEchoes,['flay']);
 assert.equal(first.opponent.pendingShadowEchoes,undefined);
 parser.feed(power('TAG_CHANGE Entity=20 tag=ZONE value=REMOVEDFROMGAME')+'\n');
 const second=publicState(parser.result(),1);
 assert.equal(second.me.pendingShadowEchoes,undefined);
 assert.notEqual(second.decisionFingerprint,first.decisionFingerprint);
});

test('a new turn voids the last menu until its own options are printed',()=>{
 // 2026-09-25: read ~120ms after TURN changed, the leftover END-only menu ended our turn.
 const opts=(id,...items)=>[`id=${id}`,...items].map(s=>`D 00:00:00 GameState.DebugPrintOptions() - ${s}`).join('\n');
 const p=createParser().feed(fixture+'\n'+opts(4,'option 0 type=END_TURN mainEntity= error=NONE'));
 p.feed(power('TAG_CHANGE Entity=GameEntity tag=TURN value=3'));
 const r=p.result();assert.deepEqual(candidates(r,publicState(r,1)),[]);
 p.feed(opts(5,'option 0 type=END_TURN mainEntity= error=NONE','option 1 type=POWER mainEntity=4 error=NONE'));
 const q=p.result();assert.deepEqual(candidates(q,publicState(q,1)).map(a=>a.id),['o0','o1']);
});
test('new game resets entities and delayed duplicate stream is ignored',()=>{
 const p=parsePower(fixture+'\nPowerTaskList.DebugPrintPower() - CREATE_GAME\n'+power('CREATE_GAME\nGameEntity EntityID=1'));
 assert.equal(p.gameNumber,2);assert.equal(p.entities.size,1);
});
test('local player inference ignores unknown opponent name and choice',()=>{
 const p=parsePower(fixture+'\nGameState.DebugPrintGame() - PlayerID=1, PlayerName=ExamplePlayer1#0001\nGameState.DebugPrintGame() - PlayerID=2, PlayerName=UNKNOWN HUMAN PLAYER\n'+power('TAG_CHANGE Entity=ExamplePlayer2#0001 tag=RESOURCES value=6')+'\nGameState.DebugPrintEntityChoices() - id=2 Player=ExamplePlayer2#0001 TaskList= ChoiceType=MULLIGAN CountMin=0 CountMax=3');
 assert.equal(p.localPlayer,1);assert.equal(publicState(p,1).opponent.maxMana,6);
});
test('own choices survive opponent choice packets, then clear on submission',()=>{
 const lines='\nGameState.DebugPrintGame() - PlayerID=1, PlayerName=ExamplePlayer1#0001\nGameState.DebugPrintGame() - PlayerID=2, PlayerName=UNKNOWN HUMAN PLAYER\nGameState.DebugPrintEntityChoices() - id=1 Player=ExamplePlayer1#0001 TaskList= ChoiceType=GENERAL CountMin=1 CountMax=1\nGameState.DebugPrintEntityChoices() - Entities[0]=4\nGameState.DebugPrintEntityChoices() - id=2 Player=UNKNOWN HUMAN PLAYER TaskList= ChoiceType=GENERAL CountMin=1 CountMax=1\nGameState.DebugPrintEntityChoices() - Entities[0]=5';
 let p=parsePower(fixture+lines),s=publicState(p,1);assert.equal(s.choice.id,1);assert.equal(candidates(p,s)[0].entityId,4);assert.doesNotMatch(JSON.stringify(s),/OP_SECRET/);
 p=parsePower(fixture+lines+'\nGameState.SendChoices() - id=1 ChoiceType=GENERAL');assert.equal(publicState(p,1).choice,undefined);
});
// snapshot() now parses only the bytes appended since the last read. Feeding the same log in
// pieces must land on exactly the same state, revision counter included.
test('feeding the log line by line equals parsing it whole',()=>{
 const text=fixture+'\nGameState.DebugPrintOptions() - id=4\nGameState.DebugPrintOptions() - option 0 type=END_TURN mainEntity= error=NONE\n';
 const whole=parsePower(text),p=createParser();
 for(const line of text.split('\n').slice(0,-1))p.feed(line+'\n');
 const inc=p.result();
 assert.equal(inc.revision,whole.revision);
 assert.deepEqual(publicState(inc,1),publicState(whole,1));
 assert.deepEqual(candidates(inc,publicState(inc,1)),candidates(whole,publicState(whole,1)));
});
test('a choice carries the card that opened it; GameEntity is not a source',()=>{
 const lines='\nGameState.DebugPrintGame() - PlayerID=1, PlayerName=ExamplePlayer1#0001\nGameState.DebugPrintEntityChoices() - id=3 Player=ExamplePlayer1#0001 TaskList=118 ChoiceType=GENERAL CountMin=1 CountMax=1\nGameState.DebugPrintEntityChoices() -   Source=[entityName=詛咒的墓穴 id=6 zone=PLAY zonePos=0 cardId=DECK_SECRET player=1]\nGameState.DebugPrintEntityChoices() -   Entities[0]=4';
 const s=publicState(parsePower(fixture+lines),1,{DECK_SECRET:{name:'Cursed Catacombs',text:'Make it Temporary.'}});
 assert.equal(s.choice.source.name,'Cursed Catacombs');assert.equal(s.choice.entities[0].entityId,4);
 const m=publicState(parsePower(fixture+lines.replace(/Source=\[.*?\]/,'Source=GameEntity')),1);
 assert.equal(m.choice.source,undefined);
});

test('shownTurn follows the playback copy of the log, not the server',()=>{
  const p=createParser();
  p.feed(['D 15:10:12.86 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=3 ',
          'D 15:10:12.86 PowerTaskList.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=2 '].join('\n'));
  assert.equal(p.result().shownTurn,2);
  p.feed('D 15:10:16.30 PowerTaskList.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=3 ');
  assert.equal(p.result().shownTurn,3);
});

test('a Shred of Time in our deck is carried as its damage only',async()=>{
 const {drawnSelfDamage}=await import('../src/power.mjs');
 assert.equal(drawnSelfDamage({text:'<b>Casts When Drawn</b>\nDeal $3 damage to your hero.'}),3);
 assert.equal(drawnSelfDamage({text:'Draw a card.'}),0);
});

// Game 13, turn 4: Platysaur drew Walking Dead; the enchantment on Platysaur names it.
test('the card a friendly deathrattle will discard is marked doomed',()=>{
 const cards={PLATY:{text:'<b>Battlecry:</b> Draw a card.\n<b>Deathrattle:</b> Discard it.'},OTHER:{text:''}};
 const log=fixture+'\n'+power(`FULL_ENTITY - Creating ID=20 CardID=PLATY
tag=CONTROLLER value=1
tag=ZONE value=PLAY
tag=CARDTYPE value=MINION
FULL_ENTITY - Creating ID=21 CardID=OTHER
tag=CONTROLLER value=1
tag=ZONE value=HAND
tag=CARDTYPE value=MINION
FULL_ENTITY - Creating ID=22 CardID=PLATYe
tag=CONTROLLER value=1
tag=CARDTYPE value=ENCHANTMENT
tag=ATTACHED value=20
tag=ZONE value=PLAY
TAG_CHANGE Entity=22 tag=TAG_SCRIPT_DATA_NUM_1 value=21`);
 const hand=s=>s.me.hand.map(c=>[c.entityId,!!c.doomed]);
 assert.deepEqual(hand(publicState(parsePower(log),1,cards)),[[4,false],[21,true]]);
 assert.deepEqual(publicState(parsePower(log),1,cards).me.hand.find(c=>c.entityId===21).discardLink,
  {sourceEntityId:20,enchantmentId:22,condition:'source_minion_death',confidence:1});
 assert.deepEqual(hand(publicState(parsePower(log+'\n'+power('TAG_CHANGE Entity=20 tag=SILENCED value=1')),1,cards)),[[4,false],[21,false]]);
 // Once Platysaur has died, the discard has happened (or can no longer happen).
 assert.deepEqual(hand(publicState(parsePower(log+'\n'+power('TAG_CHANGE Entity=20 tag=ZONE value=GRAVEYARD')),1,cards)),[[4,false],[21,false]]);
});
test('an emptied hand keeps the side the last hand named, even as the second listed player',()=>{
  const names=['D 00:00:00 GameState.DebugPrintGame() - PlayerID=1, PlayerName=A#1','D 00:00:00 GameState.DebugPrintGame() - PlayerID=2, PlayerName=B#2'].join('\n');
  const log=power(`CREATE_GAME
GameEntity EntityID=1
tag=STEP value=BEGIN_MULLIGAN
Player EntityID=2 PlayerID=1
tag=CONTROLLER value=1
Player EntityID=3 PlayerID=2
tag=CONTROLLER value=2
FULL_ENTITY - Creating ID=4 CardID=MY_CARD
tag=CONTROLLER value=2
tag=ZONE value=HAND
FULL_ENTITY - Creating ID=5 CardID=
tag=CONTROLLER value=1
tag=ZONE value=HAND`)+'\n'+names+'\n'+power(`TAG_CHANGE Entity=1 tag=STEP value=MAIN_ACTION
TAG_CHANGE Entity=4 tag=ZONE value=PLAY`);
  assert.equal(parsePower(log).localPlayer,2);
});

test('a rejoined game takes the shown turn from the CREATE_GAME snapshot',()=>{
  // 2026-10-30 drill: the snapshot has no TAG_CHANGE for TURN, so shownTurn stayed 0 and the loop waited 20 s.
  const p=createParser();
  p.feed([
    'D 02:52:13.1709202 GameState.DebugPrintPower() - CREATE_GAME',
    'D 02:52:13.1709202 PowerTaskList.DebugPrintPower() -     CREATE_GAME',
    'D 02:52:13.1709202 PowerTaskList.DebugPrintPower() -         GameEntity EntityID=1',
    'D 02:52:13.1709202 PowerTaskList.DebugPrintPower() -             tag=STEP value=MAIN_ACTION',
    'D 02:52:13.1709202 PowerTaskList.DebugPrintPower() -             tag=TURN value=6',
    'D 02:52:13.1709202 PowerTaskList.DebugPrintPower() -         Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=2]',
    'D 02:52:13.1709202 PowerTaskList.DebugPrintPower() -             tag=TURN value=3',
  ].join('\n')+'\n');
  assert.equal(p.result().shownTurn,6);
});

test('Flay markers in hand are not player echoes, Deacon tracks activation, damage caps stay uncertain',()=>{
 const entities=new Map([[1,{id:1,playerId:1,tags:{CONTROLLER:'1'}}],
  [2,{id:2,playerId:2,tags:{CONTROLLER:'2'}}]]);
 const add=(id,cardId,tags)=>entities.set(id,{id,cardId,tags:{ZONE:'PLAY',CONTROLLER:'1',CARDTYPE:'ENCHANTMENT',...tags}});
 add(3,'priest',{CARDTYPE:'HERO',HEALTH:'30'});
 add(4,'foe',{CARDTYPE:'HERO',HEALTH:'40',CONTROLLER:'2'});
 add(5,'BE_012',{CARDTYPE:'MINION',ZONE:'HAND'});
 add(6,'BE_221e1',{ATTACHED:'5'});
 add(7,'REV_018e',{ATTACHED:'4',CONTROLLER:'2'});
 const parsed={entities,choices:new Map(),game:{tags:{TURN:'7'}}};
 const state=()=>publicState(parsed,1,{priest:{cardClass:'PRIEST'}});
 const before=state();
 assert.equal(before.me.hand[0].POWERED_UP,0);
 assert.equal(before.me.pendingShadowEchoes,undefined);
 assert.equal(before.opponent.shadowEffectsKnown,true);
 entities.get(5).tags.POWERED_UP='1';
 assert.equal(state().me.hand[0].POWERED_UP,1);
 assert.notEqual(state().decisionFingerprint,before.decisionFingerprint);
 add(8,'BE_223e',{ATTACHED:'1'});
 assert.deepEqual(state().me.pendingShadowEchoes,['flay']);
 assert.equal(state().opponent.shadowEffectsKnown,true);
 entities.get(4).tags.DAMAGE_CAP='1';
 assert.equal(state().opponent.shadowEffectsKnown,undefined);
 delete entities.get(4).tags.DAMAGE_CAP;
 add(9,'BE_221e',{ATTACHED:'1'});
 assert.deepEqual(state().me.pendingShadowEchoes,['flay','foresight']);
 assert.equal(state().opponent.shadowEffectsKnown,undefined);
});

test('the held Stoneskin Armorer changes decision state when its Battlecry activates',()=>{
 const parser=createParser().feed(fixture+'\n'+power('FULL_ENTITY - Creating ID=24 CardID=TTN_469\ntag=ZONE value=HAND\ntag=CONTROLLER value=1\ntag=CARDTYPE value=MINION')+'\n');
 const state=()=>publicState(parser.result(),1);
 const held=s=>s.me.hand.find(c=>c.cardId==='TTN_469');
 const before=state();
 assert.equal(held(before).POWERED_UP,0);
 parser.feed(power('TAG_CHANGE Entity=24 tag=POWERED_UP value=1')+'\n');
 const after=state();
 assert.equal(held(after).POWERED_UP,1);
 assert.notEqual(before.decisionFingerprint,after.decisionFingerprint);
});

test('Crowley with an opposing Shattershambler still has known Pirate damage, unknown effects invalidate it',()=>{
 const entities=new Map([[1,{id:1,playerId:1,tags:{CONTROLLER:'1'}}],[2,{id:2,playerId:2,tags:{CONTROLLER:'2'}}]]);
 const add=(id,cardId,tags)=>entities.set(id,{id,cardId,tags:{ZONE:'PLAY',CONTROLLER:'1',CARDTYPE:'ENCHANTMENT',...tags}});
 add(3,'warrior',{CARDTYPE:'HERO',HEALTH:'30'});
 add(4,'foe',{CARDTYPE:'HERO',HEALTH:'40',CONTROLLER:'2'});
 add(5,'REV_018e',{ATTACHED:'4',CONTROLLER:'2'});
 add(6,'CAP_106',{CARDTYPE:'MINION'});
 add(7,'CAP_106e',{ATTACHED:'1'});
 add(8,'TID_078e',{ATTACHED:'2',CONTROLLER:'2'});
 const state=()=>publicState({entities,choices:new Map(),game:{tags:{TURN:'11'}}},1,{warrior:{cardClass:'WARRIOR'}});
 const before=state();
 assert.equal(before.opponent.pirateEffectsKnown,true);
 assert.equal(before.opponent.uncertainDamageEffects,true);
 entities.get(6).tags.SILENCED='1';
 assert.ok(!state().opponent.pirateEffectsKnown);
 delete entities.get(6).tags.SILENCED;
 entities.get(4).tags.DAMAGE_CAP='1';
 assert.ok(!state().opponent.pirateEffectsKnown);
 delete entities.get(4).tags.DAMAGE_CAP;
 add(9,'unknown',{ATTACHED:'1'});
 assert.ok(!state().opponent.pirateEffectsKnown);
 assert.notEqual(before.decisionFingerprint,state().decisionFingerprint);
});

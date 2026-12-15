import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {cardDb,loadList,rawCard} from '../src/selfplay.mjs';
import {loadNet} from '../src/selfplay-net.mjs';
import {parsePower} from '../src/power.mjs';
import {assertEncoded,netPick,recordShadowDecision,shadowRow,shadowView} from '../src/selfplay-shadow.mjs';
import {createHash} from 'node:crypto';
import {candidateModels,candidateProbe,networkModels,networkPath,verifyNetwork} from '../vm/batch-driver.mjs';

const cards=cardDb(),list=loadList('warlock-discard'),net=loadNet();
const C=(id,entityId,extra={})=>({...rawCard(cards[id],entityId),...extra});
const player=(id,first=false)=>({id:100+id,playerId:id,tags:{CONTROLLER:String(id),RESOURCES:'3',FATIGUE:'0',...(first?{FIRST_PLAYER:'1'}:{})}});
const parsed=entities=>({entities:new Map(entities.map(e=>[e.id,e])),gameNumber:12});
const ent=(c,playerId,zone)=>({id:c.entityId,cardId:c.cardId,playerId:undefined,tags:{CONTROLLER:String(playerId),ZONE:zone,CARDTYPE:c.CARDTYPE}});

function fixture(){
  const hero=C('HERO_07',1,{HEALTH:30}),oppHero=C('HERO_07',2,{HEALTH:30});
  const power=C('HERO_07bp',3,{CARDTYPE:'HERO_POWER',EXHAUSTED:0});
  const site=C('WON_103',4,{CARDTYPE:'LOCATION',HEALTH:2,DAMAGE:0});
  const hand=[C('KAR_205',41),C('EX1_308',42),C('WON_103',43)];
  const board=[hero,power,site,C('SCH_147',44,{EXHAUSTED:0})];
  const oppBoard=[oppHero,C('TLC_603',51,{EXHAUSTED:1})];
  const state={gameNumber:12,status:'RUNNING',step:'MAIN_ACTION',turn:7,me:{playerId:1,current:true,mana:3,maxMana:3,fatigue:1,handCount:3,deckCount:24,hand,board,heroClass:'WARLOCK'},opponent:{playerId:2,mana:3,maxMana:3,handCount:5,deckCount:22,board:oppBoard,heroClass:'WARLOCK'}};
  const actions=[
    {id:'end',type:'END_TURN',option:0},
    {id:'play',type:'PLAY',option:1,entityId:41},
    {id:'spell',type:'PLAY',option:2,entityId:42,targetId:2},
    {id:'power',type:'POWER',option:3,entityId:3},
    {id:'use',type:'POWER',option:4,entityId:4},
    {id:'attack',type:'ATTACK',option:5,entityId:44,targetId:51}
  ];
  const p=parsed([player(1,true),player(2),...board.map(c=>ent(c,1,'PLAY')),...hand.map(c=>ent(c,1,'HAND')),...oppBoard.map(c=>ent(c,2,'PLAY'))]);
  return {parsed:p,state,actions};
}

test('pinned candidates pass digest validation and live legal menus, including pirate Discover',async t=>{
  for(const key of ['JEV_NET_MODEL','JEV_DECK']){
    const previous=process.env[key];
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous});
  }
  for(const [profile,model] of Object.entries(candidateModels)){
    const file=networkPath(model),weights=loadNet(file),deck=loadList(profile);
    const digest=createHash('sha256').update(await readFile(file)).digest('hex');
    verifyNetwork(profile,model,weights,digest,deck);
    assert.equal(await candidateProbe()(profile),true);
    assert.throws(()=>verifyNetwork(profile,model,weights,digest,{cards:{...deck.cards,INVALID:1}}),/牌表/);
    assert.throws(()=>verifyNetwork(profile,model,weights,'bad',deck),/权重/);
    assert.throws(()=>verifyNetwork(profile,model,{decks:['wrong']},digest,deck),/权重/);
    assert.throws(()=>verifyNetwork(profile,networkModels[profile],weights,digest));
    process.env.JEV_DECK=profile;
    process.env.JEV_NET_MODEL=file;
    const {state}=fixture(),pirate=profile.startsWith('warrior-pirate');
    const id=pirate?'CFM_637':Object.keys(deck.cards).find(k=>cards[k].type==='MINION');
    const hand=[C(id,41)],board=[C(deck.hero,1,{HEALTH:30}),C(deck.power,3,{CARDTYPE:'HERO_POWER'})];
    Object.assign(state.me,{hand,board,handCount:1,heroClass:cards[deck.hero].cardClass,
      deckCount:(pirate?33:Object.values(deck.cards).reduce((a,b)=>a+b))-1});
    const drawn=ent(hand[0],1,'HAND');
    if(pirate)Object.assign(drawn,{created:true,hoggerCopy:true});
    const p=parsed([player(1,true),player(2),drawn,...board.map(c=>ent(c,1,'PLAY'))]);
    const actions=[{type:'END_TURN'},{type:'PLAY',entityId:41}];
    const view=shadowView(p,state,actions);
    assertEncoded(view,weights);
    assert.ok(!view.notes.some(n=>/^deck (padded|trimmed)/.test(n)));
    const pick=await netPick({parsed:p,state,actions});
    assert.equal(pick.model,model);
    assert.ok(actions.includes(pick.action)&&Number.isFinite(pick.value));
    if(!pirate)continue;
    assert.equal(view.s.deck.filter(c=>c.cardId===id).length,1);
    const options=['CFM_637','DRG_056','OG_312'];
    state.choice={type:'GENERAL',source:{cardId:'CAP_105'},entities:options.map((k,i)=>C(k,70+i))};
    const choices=state.choice.entities.map(c=>({type:'CHOICE',entityId:c.entityId}));
    const discover=shadowView(p,state,choices);
    assert.deepEqual(discover.s.choice,{kind:'hookPirate',options});
    assert.deepEqual(discover.legal.map(m=>m.id),options);
    assertEncoded(discover,weights);
    assert.ok(choices.includes((await netPick({parsed:p,state,actions:choices})).action));
    state.choice.source.cardId='VAC_430';
    const recruit=shadowView(p,state,choices);
    assert.deepEqual(recruit.s.choice,{kind:'recruitPirate',options});
    assert.deepEqual(recruit.legal.map(m=>m.id),options);
    assertEncoded(recruit,weights);
  }
});

test('a temporary card in the live hand reaches the network as a temporary card',()=>{
  const f=fixture();
  assert.equal(assertEncoded(shadowView(f.parsed,f.state,f.actions,{cards,list}),net).obs[28],0);
  f.state.me.hand[0].temporary={expires:'end_of_own_turn'};
  assert.equal(assertEncoded(shadowView(f.parsed,f.state,f.actions,{cards,list}),net).obs[28],.1);
});

test('shadow view encodes to the network sizes with finite numbers',()=>{
  const f=fixture(),view=shadowView(f.parsed,f.state,f.actions,{cards,list});
  const e=assertEncoded(view,net);
  assert.equal(e.obs.length,208);
  assert.ok(e.acts.every(a=>a.length===56));
});

test('legal moves mirror the action list and classify kinds',()=>{
  const f=fixture(),view=shadowView(f.parsed,f.state,f.actions,{cards,list});
  assert.deepEqual(view.legal.map(m=>m.kind),['end','play','play','power','use','attack']);
  assert.deepEqual([...view.byAction.entries()].map(([id,i])=>[id,i]),f.actions.map((a,i)=>[a.id,i]));
});

test('live Mind Spike reaches the network even when it uses a target',()=>{
  const f=fixture();
  f.state.me.heroClass='PRIEST';
  const power=C('EX1_625t',3,{CARDTYPE:'HERO_POWER',COST:0,EXHAUSTED:0});
  f.state.me.board[1]=power;
  f.actions[3]={...f.actions[3],targetId:2};
  const asView=()=>shadowView(f.parsed,f.state,f.actions,{cards,list:loadList('priest-shadow')});
  const view=asView();
  assert.deepEqual(view.s.power,{id:3,name:'Mind Spike',cost:2,damage:2,target:'any',used:false});
  assert.equal(view.legal[3].kind,'power');
  assert.equal(view.legal[3].targetId,2);
  power.EXHAUSTED=1;
  f.actions.splice(3,1);
  assert.equal(asView().s.power.used,true);
});

test('live Warrior network sees eligible Armor Up, forged Sanitize and a Dredge choice',()=>{
  const f=fixture(),p=C('HERO_01bp',3,{CARDTYPE:'HERO_POWER',COST:2,EXHAUSTED:0});
  f.state.me.board[0]=C('HERO_01',1,{ARMOR:10});
  f.state.me.board[1]=p;
  f.state.me.heroClass='WARRIOR';
  f.state.me.hand=[C('YOG_502t',41)];
  f.parsed.entities.get(1).armorChangedTurn=f.state.turn;
  const net=loadNet('models/selfplay/warrior-pirate-0.1.0+E435.json');
  const view=()=>shadowView(f.parsed,f.state,f.actions,{cards,list:loadList('warrior-control')});
  const playing=view();
  assert.equal(playing.s.armorChanged,true);
  assert.equal(playing.s.power.armor,2);
  assert.equal(playing.s.hand[0].forged,true);
  assert.equal(assertEncoded(playing,net).obs[19],1);
  assert.equal(assertEncoded(playing,net).obs.at(-1),1);
  f.state.choice={type:'GENERAL',source:C('TID_714',110),entities:[C('AV_109',111),C('AT_064',112)]};
  f.actions=f.state.choice.entities.map(c=>({id:'pick-'+c.entityId,type:'CHOICE',entityId:c.entityId}));
  const picking=view(), {obs}=assertEncoded(picking,net);
  assert.equal(picking.s.choice.kind,'dredge');
  assert.equal(obs.at(-2),1);
});

test('deck is reduced by seen own cards and padded or trimmed to deckCount',()=>{
  const f=fixture(),view=shadowView(f.parsed,f.state,f.actions,{cards,list});
  assert.equal(view.s.deck.length,24);
  assert.equal(view.s.deck.filter(c=>c.cardId==='KAR_205').length,0);
  assert.ok(view.notes.some(n=>n.includes('deck')));
});

test('seat and opponent hidden counts enter the state',()=>{
  const f=fixture(),view=shadowView(f.parsed,f.state,f.actions,{cards,list});
  assert.equal(view.s.seat,0);
  assert.equal(view.s.them.hand.length,5);
  assert.equal(view.s.them.deck.length,22);
  assert.equal(view.s.them.fatigue,0);
});

test('mulligan and empty action menus do not shadow',()=>{
  const f=fixture();
  assert.equal(shadowView(f.parsed,f.state,[{id:'m0',type:'MULLIGAN'}],{cards,list}),null);
  assert.equal(shadowView(f.parsed,f.state,[],{cards,list}),null);
});

test('row records top, jev rank and agreement without throwing',()=>{
  const f=fixture(),view=shadowView(f.parsed,f.state,f.actions,{cards,list});
  const row=shadowRow(net,view,{action:f.actions[1],source:'test',state:f.state});
  assert.equal(row.model,'warlock-discard-v5');
  assert.ok(row.top.length>0&&row.top.length<=3);
  assert.equal(row.jev.source,'test');
  assert.equal(typeof row.agree,'boolean');
});

test('safe recorder swallows network errors',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'shadow-'));
  const out=new URL(`file:///${join(dir,'shadow.jsonl').replace(/\\/g,'/')}`);
  const f=fixture();
  const old=process.env.JEV_SHADOW;
  process.env.JEV_SHADOW='1';
  const row=await recordShadowDecision({...f,action:f.actions[1],source:'test',out});
  if(old==null)delete process.env.JEV_SHADOW;
  else process.env.JEV_SHADOW=old;
  assert.ok(row);
  const text=await readFile(out,'utf8');
  assert.equal(text.trim().split('\n').length,1);
  await rm(dir,{recursive:true,force:true});
});

test('the parser counts cards discarded from hand, not cards played',()=>{
  const L=s=>'D 00:00:00.0000000 GameState.DebugPrintPower() - '+s;
  const E=id=>`[entityName=x id=${id} zone=HAND zonePos=1 cardId=X player=1]`;
  const card=(id,controller)=>[L(`FULL_ENTITY - Creating ID=${id} CardID=X`),L(`    tag=CONTROLLER value=${controller}`),L('    tag=ZONE value=HAND')];
  const p=parsePower([L('CREATE_GAME'),...card(5,1),...card(6,1),...card(7,2),
    L(`BLOCK_START BlockType=PLAY Entity=${E(6)} EffectCardId=x EffectIndex=0 Target=0 SubOption=-1`),
    L(`TAG_CHANGE Entity=${E(6)} tag=ZONE value=GRAVEYARD`),          // the spell itself: played
    L(`TAG_CHANGE Entity=${E(5)} tag=ZONE value=GRAVEYARD`),          // thrown away by it
    L(`SHOW_ENTITY - Updating Entity=${E(7)} CardID=Y`),L('    tag=ZONE value=GRAVEYARD'),   // a hidden card shown as it goes
    L('BLOCK_END')].join('\n'));
  assert.equal(p.discards.get(1),1);
  assert.equal(p.discards.get(2),1);
});

test('counted discards reach the network state; a parse without them is noted',()=>{
  const f=fixture(),with_=shadowView({...f.parsed,discards:new Map([[1,3],[2,2]])},f.state,f.actions,{cards,list});
  assert.equal(with_.s.discardCount,3);assert.equal(with_.s.them.discardCount,2);
  assert.ok(!with_.notes.includes('discardCount unknown'));
  assert.ok(shadowView(f.parsed,f.state,f.actions,{cards,list}).notes.includes('discardCount unknown'));
});

test('Core Raider and Infused Axe remove their original copies from the rage list',()=>{
  const f=fixture(),rage=loadList('warrior-pirate-rage');
  f.parsed.entities=new Map(['CORE_DRG_024','REV_933t'].map((cardId,i)=>
    [100+i,{id:100+i,cardId,tags:{CONTROLLER:'1',ZONE:'HAND'}}]));
  f.state.me.deckCount=31;
  const {s,notes}=shadowView(f.parsed,f.state,f.actions,{cards,list:rage});
  assert.equal(s.deck.filter(c=>c.cardId==='DRG_024').length,1);
  assert.equal(s.deck.filter(c=>c.cardId==='REV_933').length,1);
  assert.ok(!notes.some(n=>n.startsWith('deck ')));
});

test('copies made by an effect do not come off the deck; Shreds shuffled in are in it',()=>{
  const f=fixture(),e=f.parsed.entities;
  f.state.me.deckCount=28;   // the 26 the list still holds and the two Shreds
  const before=shadowView(f.parsed,f.state,f.actions,{cards,list}).s.deck;
  // Cursed Catacombs' discover: a copy of a deck card set aside, the deck itself untouched.
  e.set(96,{id:96,cardId:'VAC_940',created:true,tags:{CONTROLLER:'1',ZONE:'SETASIDE'}});
  e.set(97,{id:97,cardId:'',generatedByContinuity:true,created:true,tags:{CONTROLLER:'1',ZONE:'DECK'}});
  e.set(98,{id:98,cardId:'',generatedByContinuity:true,created:true,tags:{CONTROLLER:'1',ZONE:'DECK'}});
  const deck=shadowView(f.parsed,f.state,f.actions,{cards,list}).s.deck;
  const count=(d,id)=>d.filter(c=>c.cardId===id).length;
  assert.equal(count(deck,'VAC_940'),count(before,'VAC_940'));
  assert.equal(count(deck,'TIME_025t'),2);
  assert.equal(count(deck,'UNKNOWN_SHADOW'),0);
});

test('the parser marks entities created inside an effect, not the starting cards',()=>{
  const L=s=>'D 00:00:00.0000000 GameState.DebugPrintPower() - '+s;
  const p=parsePower([L('CREATE_GAME'),L('FULL_ENTITY - Creating ID=5 CardID=X'),L('    tag=ZONE value=DECK'),
    L('BLOCK_START BlockType=POWER Entity=[entityName=x id=5 zone=PLAY zonePos=1 cardId=X player=1] EffectCardId=x EffectIndex=0 Target=0 SubOption=-1'),
    L('FULL_ENTITY - Creating ID=6 CardID=X'),L('    tag=ZONE value=SETASIDE'),L('BLOCK_END')].join('\n'));
  assert.ok(!p.entities.get(5).created);
  assert.equal(p.entities.get(6).created,true);
});

test('the live summary leaves single-option steps out of the agreement rates',async()=>{
  const {add,emptyStats}=await import('../src/eval-shadow.mjs');
  const stats=emptyStats(),row=(legal,agree,rank)=>({mirror:true,legal,agree,jev:{rank},unknown:[]});
  add(stats,row(1,true,0));add(stats,row(4,true,0));add(stats,row(5,false,2));add(stats,row(6,false,4));
  assert.deepEqual(stats.mirror,{positions:3,forced:1,matched:3,top1:1,top3:2});
});

test('Warrior portrait variants project the available armor power into the live observation',()=>{
  const f=fixture(),list=loadList('warrior-control');
  f.state.me.heroClass='WARRIOR';
  f.state.me.board=[C('HERO_01c',1,{HEALTH:40})];
  f.state.me.hand=[];
  f.actions=f.actions.filter(a=>a.entityId===3||a.type==='END_TURN');
  const net=loadNet('models/selfplay/warrior-pirate-0.1.0+E435.json');
  const view=()=>shadowView(f.parsed,f.state,f.actions,{cards,list});
  const variants=Object.values(cards).filter(c=>c.type==='HERO_POWER'&&['Armor Up!','Tank Up!'].includes(c.name));
  assert.ok(variants.some(c=>c.id==='CS2_102_H3'));
  for(const c of variants){
    f.state.me.board[1]=C(c.id,3,{CARDTYPE:'HERO_POWER',COST:2});
    const v=view();
    assert.equal(v.s.power.armor,c.name==='Armor Up!'?2:4,c.id);
    assert.equal(assertEncoded(v,net).obs[19],1,c.id);
    f.state.me.board[1].EXHAUSTED=1;
    assert.equal(assertEncoded(view(),net).obs[19],0,c.id);
  }
  f.state.me.board[1]=C('HERO_09bp',3,{CARDTYPE:'HERO_POWER'});
  assert.equal(view().s.power?.armor,undefined);
});

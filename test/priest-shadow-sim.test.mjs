import test from 'node:test';
import assert from 'node:assert/strict';
import {moves,apply,hero,handCard,costOf,beginTurn,fromState} from '../src/sim.mjs';
import {newGame,loadList,cardDb,rawCard} from '../src/selfplay.mjs';

// decks/priest-shadow (2026-12-11): Benedictus's Shadowform, Mind Spike and the sixteen cards the
// self-play simulator has to play through. The spec is runtime/priest-shadow-spec.md; the assertions
// here are read from the cards, not from whatever the simulator happens to do.
const DB=cardDb(),LIST=loadList('priest-shadow');
const C=(id,entityId)=>rawCard(DB[id],entityId);
const H=(id,entityId)=>handCard(C(id,entityId),true);
const table=({hand=[],deck=[],mana=10,seed=7}={})=>{
  const s=newGame({lists:[LIST,LIST],seed});
  return {...s,mana,crystals:mana,hand,deck,them:{...s.them,hand:[],deck:[]}};
};
const step=(s,m)=>apply(s,m).s;
const play=(s,id,targetId)=>step(s,{kind:'play',id,...(targetId!=null?{targetId}:{})});
const filler=(n,at=80)=>Array.from({length:n},(_,i)=>C('RLK_532',at+i));

test('public replay includes an opposing Attendant until it is killed, without adding to printed attack',()=>{
  const h=id=>({entityId:id,CARDTYPE:'HERO',HEALTH:30,ATK:0});
  const attacker=id=>({entityId:id,CARDTYPE:'MINION',HEALTH:3,ATK:3,text:''});
  const state={me:{board:[h(1),attacker(3),attacker(4)]},opponent:{board:[h(2),C('SW_446',5)]}};
  const s=fromState(state,[{entityId:3,targetId:5},{entityId:4,targetId:2}]);
  const hit={kind:'attack',id:4,targetId:2};
  assert.equal(hero(step(s,hit),'opp').hp,26);
  const cleared=step(s,{kind:'attack',id:3,targetId:5});
  assert.equal(hero(step(cleared,hit),'opp').hp,27);
  assert.equal(hero(s,'opp').hp,30);
});
const minions=bs=>bs.filter(b=>b.type==='MINION');
const body=(s,side,over={})=>({...hero(s,side),id:-9,type:'MINION',name:'Boar',text:'',raw:{CARDTYPE:'MINION',name:'Boar'},
  atk:1,hp:5,maxHp:5,armor:0,
  taunt:false,ds:false,stealth:false,poison:false,lifesteal:false,windfury:false,rush:false,ignoreTaunt:false,
  dormant:false,immune:false,frozen:false,elusive:false,reborn:false,legendary:false,canAttack:false,attacks:0,
  maxAttacks:1,side,...over});

test('the list is thirty cards in sixteen kinds: HERO_09 with Lesser Heal, six Shadow spells', ()=>{
  assert.equal(Object.values(LIST.cards).reduce((a,b)=>a+b,0),30);
  assert.equal(Object.keys(LIST.cards).length,16);
  assert.equal(LIST.hero,'HERO_09');
  assert.equal(LIST.power,'HERO_09bp');
  assert.deepEqual(LIST.cards,{SCH_514:1,SW_448:1,DS1_233:2,GVG_009:2,YOD_032:2,SW_012:2,SW_444:2,SW_446:2,
    NX2_019:2,WW_331:2,TOY_381:2,VAC_419:2,GDB_310:2,BE_221:2,BE_223:2,BE_012:2});
  // Benedictus's Start of Game needs every spell in the deck to be Shadow.
  for(const id of ['SCH_514','DS1_233','NX2_019','VAC_419','BE_221','BE_223'])assert.equal(C(id,1).school,'SHADOW',id);
});

test('every card in the list is a legal play at twenty mana', ()=>{
  for(const id of Object.keys(LIST.cards)){
    let s=table({hand:[H(id,50)],deck:filler(5),mana:20});
    s={...s,opp:[...s.opp,body(s,'opp',{id:-9,atk:1,hp:3,maxHp:3})]};
    assert.ok(moves(s).some(m=>m.kind==='play'&&m.id===50),DB[id].name);
  }
});

test('Benedictus enters Shadowform: the power is a 2-damage Mind Spike that can aim at a hero', ()=>{
  const fresh=newGame({lists:[LIST,LIST],seed:7});
  assert.equal(fresh.power.name,'Mind Spike');
  assert.deepEqual([fresh.power.cost,fresh.power.damage,fresh.power.target],[2,2,'any']);
  const s=table({deck:filler(5)});
  const foe=hero(s,'opp'),acts=moves(s).filter(m=>m.kind==='power');
  assert.ok(acts.some(m=>m.targetId===foe.id),'the enemy hero is a legal Mind Spike target');
  assert.ok(acts.every(m=>m.targetId!=null),'Mind Spike is a targeted power: no bare step');
  const r=apply(s,{kind:'power',id:s.power.id,targetId:foe.id});
  assert.equal(hero(r.s,'opp').hp,foe.hp-2);
  assert.equal(r.s.mana,s.mana-2,'two mana');
});

test('Mind Blast deals 5 to the enemy hero and nothing to ours', ()=>{
  let s=table({hand:[H('DS1_233',50)],deck:filler(5)});
  const mine=hero(s,'me').hp,theirs=hero(s,'opp').hp;
  s=play(s,50);
  assert.equal(hero(s,'opp').hp,theirs-5);
  assert.equal(hero(s,'me').hp,mine);
});

test('Shadowbomber deals 3 to both heroes, one more each under Voidtouched Attendant', ()=>{
  let s=table({hand:[H('GVG_009',50)],deck:filler(5)});
  const mine=hero(s,'me').hp,theirs=hero(s,'opp').hp;
  s=play(s,50);
  assert.equal(hero(s,'me').hp,mine-3);
  assert.equal(hero(s,'opp').hp,theirs-3);
  const b=minions(s.me)[0];
  assert.deepEqual([b.atk,b.hp],[3,1],'a 1-Cost 3/1');

  let t=table({hand:[H('SW_446',51),H('GVG_009',50)],deck:filler(5)});
  t=play(t,51);
  const m0=hero(t,'me').hp,o0=hero(t,'opp').hp;
  t=play(t,50);
  assert.deepEqual([hero(t,'me').hp,hero(t,'opp').hp],[m0-4,o0-4]);
});

test('Frenzied Felwing costs (1) less for each damage to the enemy hero this turn, floored at 0', ()=>{
  let s=table({hand:[H('YOD_032',50),H('DS1_233',51)],deck:filler(5)});
  const fel=()=>costOf(s,s.hand.find(c=>c.id===50));
  assert.equal(fel(),4,'the printed cost');
  s={...s,me:[...s.me,body(s,'me',{id:-8,atk:2,hp:5,maxHp:5,canAttack:true,targets:new Set()})]};
  s=step(s,{kind:'attack',id:-8,targetId:hero(s,'opp').id});
  assert.equal(fel(),2,'two damage to the enemy hero');
  s=play(s,51);
  assert.equal(fel(),0,'seven damage this turn; the cost cannot go below zero');
});

test('Shadowcloth Needle: after a Shadow spell, 1 to every enemy and one Durability spent', ()=>{
  let s=table({hand:[H('SW_012',50),H('DS1_233',51)],deck:filler(5)});
  s={...s,opp:[...s.opp,body(s,'opp',{id:-9,atk:1,hp:5,maxHp:5})]};
  s=play(s,50);
  assert.equal(s.weapon.name,'Shadowcloth Needle');
  assert.deepEqual([s.weapon.atk,s.weapon.durability],[0,3]);
  const foe=hero(s,'opp').hp;
  s=play(s,51);
  assert.equal(s.opp.find(b=>b.id===-9).hp,4,'the enemy minion took the needle');
  assert.equal(s.weapon.durability,2,'one Durability spent');
  assert.equal(hero(s,'opp').hp,foe-6,'Mind Blast 5 plus the needle 1');
});

test('Twilight Deceptor draws a Shadow spell only if a hero was hurt this turn', ()=>{
  let s=table({hand:[H('SW_444',50)],deck:[C('DS1_233',60),C('VAC_419',61)]});
  s={...s,opp:[...s.opp,body(s,'opp',{id:-9,atk:2,hp:8,maxHp:8})],
    me:s.me.map(b=>b.type==='HERO'?{...b,canAttack:true,targets:new Set([-9])}:b)};
  const hp0=hero(s,'me').hp;
  s=step(s,{kind:'attack',id:hero(s,'me').id,targetId:-9});
  assert.equal(hero(s,'me').hp,hp0-2,'a hero was hurt this turn');
  s=play(s,50);
  assert.equal(s.hand.length,1,'the Deceptor leaves and one card is drawn');
  assert.equal(s.hand[0].name,'Mind Blast');
  assert.equal(s.hand[0].raw.school,'SHADOW');

  let t=table({hand:[H('SW_444',50)],deck:[C('DS1_233',60)]});
  t=play(t,50);
  assert.equal(t.hand.length,0,'no hero hurt: nothing drawn');
  assert.equal(t.deck.length,1,'and the deck is untouched');
});

test('Voidtouched Attendant adds 1 to damage on heroes, not on minions', ()=>{
  let s=table({hand:[H('SW_446',51),H('DS1_233',50)],deck:filler(5)});
  s=play(s,51);
  const o0=hero(s,'opp').hp;
  s=play(s,50);
  assert.equal(hero(s,'opp').hp,o0-6,'Mind Blast 5 plus 1');

  let t=table({hand:[H('SW_446',51),H('VAC_419',50)],deck:filler(5)});
  t=play(t,51);
  const m0=hero(t,'me').hp,oo0=hero(t,'opp').hp;
  t=play(t,50);
  assert.deepEqual([hero(t,'me').hp,hero(t,'opp').hp],[m0-5,oo0-5],'Acupuncture 4 plus 1 to each hero');

  let u=table({hand:[H('SW_446',51),H('NX2_019',50)],deck:filler(5)});
  u={...u,opp:[...u.opp,body(u,'opp',{id:-9,atk:1,hp:3,maxHp:3})]};
  u=play(u,51);
  u=play(u,50,-9);
  assert.equal(u.opp.find(b=>b.id===-9).hp,1,'Mind Sear stays 2 on a minion');
});

test('Mind Sear: 2 to a minion, then 3 to the enemy hero if it dies', ()=>{
  let s=table({hand:[H('NX2_019',50)],deck:filler(5)});
  s={...s,opp:[...s.opp,body(s,'opp',{id:-9,atk:1,hp:2,maxHp:2})]};
  const o0=hero(s,'opp').hp;
  s=play(s,50,-9);
  assert.ok(!s.opp.some(b=>b.id===-9));
  assert.equal(hero(s,'opp').hp,o0-3);

  let t=table({hand:[H('NX2_019',50)],deck:filler(5)});
  t={...t,opp:[...t.opp,body(t,'opp',{id:-9,atk:1,hp:5,maxHp:5})]};
  const t0=hero(t,'opp').hp;
  t=play(t,50,-9);
  assert.equal(t.opp.find(b=>b.id===-9).hp,3);
  assert.equal(hero(t,'opp').hp,t0,'no death, no 3 damage');
});

test('Papercraft Angel makes the Hero Power free, so it is still offered at zero mana', ()=>{
  let s=table({hand:[H('TOY_381',50)],deck:filler(5),mana:2});
  s=play(s,50);
  assert.equal(s.mana,0);
  assert.ok(s.me.some(b=>b.name==='Papercraft Angel'));
  const foe=hero(s,'opp');
  assert.ok(moves(s).some(m=>m.kind==='power'&&m.targetId===foe.id),'Mind Spike is still a move');
  const r=apply(s,{kind:'power',id:s.power.id,targetId:foe.id});
  assert.equal(r.s.mana,0,'the power costs nothing');
  assert.equal(hero(r.s,'opp').hp,foe.hp-2,'and still deals 2');
});

test('Acupuncture deals 4 to both heroes', ()=>{
  let s=table({hand:[H('VAC_419',50)],deck:filler(5)});
  const m0=hero(s,'me').hp,o0=hero(s,'opp').hp;
  s=play(s,50);
  assert.deepEqual([hero(s,'me').hp,hero(s,'opp').hp],[m0-4,o0-4]);
});

test('Ethereal Oracle: Spell Damage +1, and the first spell after it draws 2 spells once', ()=>{
  let s=table({hand:[H('GDB_310',50),H('DS1_233',51)],deck:[C('DS1_233',60),C('VAC_419',61),...filler(3)]});
  s=play(s,50);
  const o0=hero(s,'opp').hp;
  s=play(s,51);
  assert.equal(hero(s,'opp').hp,o0-6,'Spell Damage +1 takes Mind Blast to 6');
  assert.deepEqual(s.hand.map(c=>c.type),['SPELL','SPELL'],'the first spell after the Oracle drew two spells');
  const n=s.hand.length;
  s=play(s,s.hand[0].id);
  assert.equal(s.hand.length,n-1,'the Spellburst is spent: the second spell draws nothing');
});

test('Elder Word: Foresight draws two cheaper and the next Shadow spell repeats it', ()=>{
  let s=table({hand:[H('BE_221',50),H('DS1_233',51)],deck:filler(8)});
  const base=DB.RLK_532.cost;
  s=play(s,50);
  assert.equal(s.hand.length,2,'Mind Blast and the drawn card');
  assert.equal(s.hand.find(c=>c.id===80).cost,base-2,'two cheaper');
  assert.equal(s.elderWord?.kind,'drawReduce');
  s=play(s,51);
  assert.equal(s.hand.length,2,'Mind Blast leaves, the repeat draws one');
  assert.equal(s.hand.find(c=>c.id===81).cost,base-2,'the repeated Foresight draws two cheaper too');
  assert.equal(s.elderWord,null,'the repeat is spent');
});

test('Elder Word: Flay deals 3 at random and the next Shadow spell repeats it once', ()=>{
  let s=table({hand:[H('BE_223',50),H('DS1_233',51)],deck:filler(8)});
  const o0=hero(s,'opp').hp;                       // the only enemy is the hero
  s=play(s,50);
  assert.equal(hero(s,'opp').hp,o0-3);
  assert.equal(s.elderWord?.kind,'flay');
  s=play(s,51);
  assert.equal(hero(s,'opp').hp,o0-11,'Mind Blast 5 and the repeated Flay 3');
  assert.equal(s.elderWord,null);
});

test("Dark Deacon's battlecry fires after one Shadow spell is cast while holding it", ()=>{
  let s=table({hand:[H('BE_012',50),H('DS1_233',51),H('VAC_419',52)],deck:filler(5)});
  s=play(s,51);
  assert.equal(s.hand.find(c=>c.id===50)?.shadows,1,'one Shadow spell seen from the hand');
  s=play(s,50);
  const deacon=s.me.find(b=>b.name==='Dark Deacon');
  assert.deepEqual([deacon.atk,deacon.hp],[3,2]);
  assert.equal(s.choice?.kind,'cthun',"a C'Thun ability is offered");
  assert.ok(s.choice.options.length>1);

  let t=table({hand:[H('BE_012',50),H('DS1_233',51)],deck:filler(5)});
  t=play(t,50);
  assert.equal(t.choice,null,'no Shadow spell cast while held');
});

test('Raise Dead deals 3 to our hero and returns a friendly minion that died this game', ()=>{
  let s=table({hand:[H('SCH_514',50)],deck:filler(5)});
  const mine=body(s,'me',{id:-8,atk:1,hp:1,maxHp:1,canAttack:true,targets:new Set()});
  const foe=body(s,'opp',{id:-9,atk:5,hp:5,maxHp:5});
  s={...s,me:[...s.me,mine],opp:[...s.opp,foe]};
  const hp0=hero(s,'me').hp;
  s=step(s,{kind:'attack',id:-8,targetId:-9});
  assert.ok(!s.me.some(b=>b.id===-8),'the Boar died');
  s=play(s,50);
  assert.equal(hero(s,'me').hp,hp0-3,'3 damage to our hero');
  assert.ok(s.hand.some(c=>c.name==='Boar'),'the dead minion came back to the hand');
});

test('beginTurn restores Shadowform for a state built without the start-of-game hook', ()=>{
  // The 2026-12-11 warrior training crashed its final evaluation on a legacy beginTurn block that
  // called a never-defined shadowReady(); the fix routes it through startShadowform.
  let s=newGame({lists:[LIST,LIST],seed:7});
  s={...s,shadowDone:false,power:{id:'HERO_09bp',name:'Lesser Heal',cost:2,heal:2,target:'any',used:false}};
  beginTurn(s);
  assert.equal(s.shadowDone,true);
  assert.equal(s.power.name,'Mind Spike');

  let w=newGame({lists:[loadList('warrior-control'),loadList('warrior-control')],seed:7});
  w={...w,shadowDone:false,power:{id:'HERO_01bp',name:'Armor Up',cost:2,gain:2,target:'none',used:false}};
  beginTurn(w);
  assert.equal(w.power.name,'Armor Up','a non-Shadow deck keeps its hero power');
});

test('Foresight only activates the Deacon held before the cast, not the one drawn',()=>{
  let s=table({hand:[H('BE_221',50),H('BE_012',51)],deck:[C('BE_012',80)]});
  s=play(s,50);
  assert.equal(s.hand.find(c=>c.id===51).shadows,1);
  assert.equal(s.hand.find(c=>c.id===80).shadows??0,0);
  assert.equal(s.hand.find(c=>c.id===80).cost,1);
  assert.ok(!play(s,80).choice);
  assert.equal(play(s,51).choice.kind,'cthun');
});

test('Deacon buffs two OTHER allies, ignores dormant bodies and cannot Glare at immune minions',()=>{
  let s=table({hand:[H('BE_012',50),H('DS1_233',51)]});
  s.me.push(body(s,'me',{id:90}),body(s,'me',{id:91}),body(s,'me',{id:92,dormant:true}));
  s.opp.push(body(s,'opp',{immune:true}));
  s=play(play(s,51),50);
  assert.ok(!s.choice.options.includes('BE_013t3'));
  const buff=step(s,{kind:'choose',id:'BE_013t2'});
  for(const id of [90,91])assert.equal(buff.me.find(c=>c.id===id).hp,7);
  assert.equal(buff.me.find(c=>c.id===92).hp,5);
  assert.equal(buff.me.find(c=>c.name==='Dark Deacon').hp,2);
  const tokens=step(s,{kind:'choose',id:'BE_013t4'});
  assert.equal(tokens.me.filter(c=>c.taunt&&c.hp===2&&c.atk===2).length,2);
});

test('Oracle loses both spell damage and Spellburst while silenced or dormant',()=>{
  for(const flag of ['silenced','dormant']){
    const s=play(table({hand:[H('GDB_310',50),H('DS1_233',51)],deck:[C('BE_223',80)]}),50);
    s.me.at(-1)[flag]=true;
    const t=play(s,51);
    assert.equal(hero(t,'opp').hp,25);
    assert.equal(t.deck.length,1);
  }
});

test('Flay echo and Needle tax each hit separately, never double-trigger Deacon or durability',()=>{
  let s=table({hand:['SW_446','SW_012','BE_223','DS1_233','BE_012','YOD_032'].map((c,i)=>H(c,50+i))});
  for(const id of [50,51,52,53])s=play(s,id);
  assert.equal(hero(s,'opp').hp,30-4-2-6-4-2);
  assert.equal(s.weapon.durability,1);
  assert.equal(s.hand.find(c=>c.id===54).shadows,2);
  assert.equal(costOf(s,s.hand.find(c=>c.id===55)),0);
});

test('Snake Oil cannot trigger Needle, spend Flay or enable Deacon, even with spell damage',()=>{
  let s=table({hand:['SW_012','BE_223','GDB_310','WW_331t'].map((c,i)=>H(c,50+i)),deck:[C('DS1_233',80)]});
  for(const id of [50,51,52])s=play(s,id);
  s.hand.push(H('BE_012',54));
  const t=play(s,53,hero(s,'opp').id);
  assert.equal(hero(t,'opp').hp,hero(s,'opp').hp-1);
  assert.equal(t.elderWord.kind,'flay');
  assert.equal(t.weapon.durability,2);
  assert.equal(t.hand.find(c=>c.id===54).shadows??0,0);
  assert.ok(t.hand.some(c=>c.id===80));
});

test('Mind Sear checks the kill before Needle pings, including Spell Damage and Divine Shield',()=>{
  for(const [health,shield,damage] of [[3,false,5],[4,false,1],[3,true,1]]){
    let s=table({hand:[H('GDB_310',50),H('SW_012',51),H('NX2_019',52)]});
    s.opp.push(body(s,'opp',{hp:health,maxHp:health,ds:shield}));
    s=play(play(play(s,50),51),52,-9);
    assert.equal(hero(s,'opp').hp,30-damage);
    assert.equal(s.weapon.durability,2);
    assert.equal(s.opp.find(c=>c.id===-9)?.hp,shield?2:undefined);
  }
});

test('Salesman death gives one Oil, Raise Dead returns the printed minion, not its Oil',()=>{
  let s=table({hand:[H('WW_331',50),H('NX2_019',51),H('SCH_514',52)]});
  s=play(s,50);
  const seller=s.me.find(c=>c.name==='Miracle Salesman');
  assert.ok(moves(s).some(m=>m.id===51&&m.targetId===seller.id));
  s=play(s,51,seller.id);
  assert.equal(hero(s,'opp').hp,27);
  s=play(s,52);
  assert.equal(hero(s,'me').hp,27);
  assert.deepEqual(s.hand.map(c=>c.name).sort(),['Miracle Salesman','Snake Oil']);
});

test('Deacon Fury counts six separate hits and Glare heals only on unblocked damage',()=>{
  const fresh=()=>table({hand:[H('SW_446',50),H('BE_012',51),H('DS1_233',52)]});
  let s=play(play(play(fresh(),50),52),51);
  s=step(s,{kind:'choose',id:'BE_013t1'});
  assert.equal(hero(s,'opp').hp,12);
  for(const ds of [true,false]){
    let t=fresh();
    hero(t,'me').hp=21;
    t.opp.push(body(t,'opp',{ds}));
    t=step(play(play(t,52),51),{kind:'choose',id:'BE_013t3'});
    assert.equal(hero(t,'me').hp,ds?21:26);
  }
});

test('Angel does not refresh a used power, and spell damage never boosts Mind Spike',()=>{
  let s=table({hand:[H('GDB_310',50),H('TOY_381',51)]});
  s=play(s,50);
  s=step(s,{kind:'power',id:s.power.id,targetId:hero(s,'opp').id});
  assert.equal(hero(s,'opp').hp,28);
  s=play(s,51);
  assert.ok(!moves(s).some(m=>m.kind==='power'));
});

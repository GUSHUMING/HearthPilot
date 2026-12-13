import test from 'node:test';
import assert from 'node:assert/strict';
import {cardDb,loadList,newGame,rawCard,playout,randomPolicy} from '../src/selfplay.mjs';
import {apply,moves,handCard,flip} from '../src/sim.mjs';
import {boarDeaths} from '../src/boarlock.mjs';
import {probeGames} from '../src/boarlock-probe.mjs';
import {vocabulary,encode,obsSize,actSize} from '../src/selfplay-encode.mjs';

const cards=cardDb(),list=loadList('warlock-boar'),lists=[list,loadList('priest-shadow')];
const table=(...ids)=>{
  const s=newGame({lists,seed:13});
  s.mana=30;
  s.hand=ids.map((id,i)=>handCard(rawCard(cards[id],i+50),true));
  s.deck=Array.from({length:10},(_,i)=>rawCard(cards.BT_300,i+500));
  return s;
};
const step=(s,kind,id,targetId)=>{
  const m=moves(s).find(m=>m.kind===kind&&m.id===id&&m.targetId===targetId);
  assert.ok(m,JSON.stringify({kind,id,targetId,legal:moves(s)}));
  return apply(s,m).s;
};
const play=(s,id,targetId)=>step(s,'play',id,targetId);
const nz='BE_017',boar='SW_075',sheep='GVG_076',dino='UNG_830';
const pact='LOOT_017',doom='Story_09_RitualofDoom',occ='CATA_490';

test('Boarlock all 17 card identities are playable in an eligible state',()=>{
  assert.equal(Object.keys(list.cards).length,17);
  for(const id of Object.keys(list.cards)){
    const s=play(table(boar,id),50);
    assert.ok(moves(s).some(m=>m.kind==='play'&&m.id===51),cards[id].name);
  }
});

test('Boarlock exact deck and encoder, fully simulated 10-Boar combo from legal actions',()=>{
  assert.equal(Object.values(list.cards).reduce((x,y)=>x+y),30);
  const v=vocabulary(lists);
  let s=table(boar,sheep,'ICC_041',occ,nz,dino,doom);
  s.mana=s.crystals=8;
  s.them.crystals=8;
  s=play(play(play(s,50),51),52);
  assert.equal(boarDeaths(s),1);
  assert.equal(s.me.length,1);
  s=play(s,53,54);
  assert.equal(s.lostMinions[0].cardId,nz);
  assert.equal(flip(s).lostMinions,undefined);
  s=apply(apply(s,{kind:'end'}).s,{kind:'end'}).s;
  s=play(play(s,55),56,55);
  assert.deepEqual(encode(s,moves(s),v).obs.slice(-6),[0.1,0,1,1,1,3/15]);
  for(let i=1;i<10;i++){
    assert.equal(s.weapon,null);
    const b=s.me.find(b=>b.cardId===nz&&!b.nzothUsed);
    assert.ok(b,'fresh N’Zoth on loop '+i);
    const legal=moves(s).filter(m=>m.id===b.id);
    const acts=encode(s,legal,v).acts;
    assert.equal(new Set(acts.map(a=>a.join(','))).size,acts.length);
    s=step(s,'use',b.id,'BE_017t5');
    assert.equal(s.me.filter(x=>x.cardId===boar).length,1);
    s=step(s,'use',b.id,'BE_017t4');
    s=step(s,'choose',s.me.find(b=>b.cardId===sheep).id);
    assert.equal(boarDeaths(s),i+1);
    assert.equal(moves(s).some(m=>m.id===b.id),false);
  }
  assert.equal(s.weapon.cardId,'SW_075t');
  assert.equal(s.weapon.durability,3);
  const before=s;
  s=step(s,'attack',s.me[0].id,s.opp[0].id);
  assert.equal(s.opp[0].hp,15);
  assert.equal(s.them.crystals,0);
  assert.equal(before.them.crystals,9);
  assert.equal(s.weapon.durability,2);
  assert.equal(apply(s,{kind:'end'}).s.crystals,1);
});

test('Fracking chooses from the bottom three and destroyed Furnace Fuel draws two',()=>{
  let s=table('WW_092');
  s.deck[9]=rawCard(cards.WW_441,509);
  s=play(s,50);
  assert.deepEqual(s.choice.options,[507,508,509]);
  const drawn=step(s,'choose',507);
  assert.deepEqual(drawn.hand.map(c=>c.id),[507,500,501]);
  assert.equal(drawn.deck.length,5);
  assert.equal(step(s,'choose',509).hand.length,1);
  const empty=table('WW_092');empty.deck=[];
  assert.equal(play(empty,50).choice,null);
});

test('N’Zoth keeps used powers across turns, exhausts after two and can eventually attack',()=>{
  let s=play(play(table(boar,nz),50),51);
  const use=id=>{s=step(s,'use',51,id)};
  use('BE_017t6');
  assert.equal(s.me[1].domain,1);
  use('BE_017t4');
  assert.ok(!moves(s).some(m=>m.id===51));
  const round=()=>{s=apply(apply(s,{kind:'end'}).s,{kind:'end'}).s};
  round();
  assert.deepEqual(moves(s).filter(m=>m.id===51).map(m=>m.targetId),['BE_017t3','BE_017t5']);
  use('BE_017t5');use('BE_017t3');
  assert.equal(s.choice.kind,'nzothCall');
  const [id]=s.choice.options;
  assert.ok(cards[id].cost>=5);
  s=step(s,'choose',id);
  assert.equal(s.me.at(-1).cardId,id);
  round();
  assert.ok(moves(s).some(m=>m.id===51&&m.kind==='attack'));
});

test('Dryad tutors N’Zoth, Dark Pact heals, Welding uses the reduced current discard cost',()=>{
  let s=table('EDR_485',pact,'TTN_463',dino);
  s.me[0].hp=10;
  s.deck.push(rawCard(cards.BE_017,700));
  assert.ok(!moves(s).some(m=>m.id===51));
  s=play(play(s,50),51,50);
  assert.equal(s.me[0].hp,18);
  assert.equal(s.hand.at(-1).id,700);
  s.rattles=12;
  s=play(s,52);
  assert.equal(s.lostMinions.at(-1).cardId,dino);
  assert.equal(s.hand[0].id,700);
});

test('Furnace Fuel fires when cast or discarded, Grimoire damages only enemies',()=>{
  assert.equal(play(table('WW_441'),50).hand.length,2);
  let s=play(table(occ,'WW_441','BAR_910'),50,51);
  assert.equal(s.hand.length,3);
  s=flip(s);s.hand=[handCard(rawCard(cards.UNG_830,950),true)];s.mana=10;
  s=flip(play(s,950));
  s=play(s,52,50);
  assert.equal(s.opp.at(-1).hp,3);
  assert.equal(s.me.length,1);
});

test('Ritual counts the sacrifice before killing it and the opposite chair receives Boar progress',()=>{
  let s=table(boar,boar,dino,dino,occ,doom);
  for(const id of [50,51,52,53])s=play(s,id);
  // Occultist must discard a card, so use a plain fifth body here.
  s.hand[0]=handCard(rawCard(cards.EDR_485,54),true);
  s=play(play(s,54),55,50);
  assert.equal(s.me.at(-1).race,'DEMON');
  assert.equal(s.me.at(-1).hp,5);
  s=flip(s);s.hand=[handCard(rawCard(cards.ICC_041,900),true)];s.mana=2;
  s=play(s,900);
  assert.equal(boarDeaths(s),0);
  assert.equal(boarDeaths(s.them),2);
  assert.equal(s.opp.at(-1).hp,3);
});

test('Boarlock random games finish with finite observations, legal actions and no hidden deck order',()=>{
  const v=vocabulary(lists);
  for(let seed=1;seed<=8;seed++){
    const s=newGame({lists,seed}),pick=randomPolicy(seed);
    assert.deepEqual(encode(s,[],v),encode({...s,deck:s.deck.slice().reverse()},[],v));
    const end=playout(s,(p,legal)=>{
      const {obs,acts}=encode(p,legal,v);
      assert.ok(obs.length===obsSize(v)&&obs.every(Number.isFinite));
      assert.ok(acts.every(a=>a.length===actSize(v)&&a.every(Number.isFinite)));
      return pick(p,legal);
    });
    assert.ok(end.steps<1500);
  }
});

test('Boarlock legal-move probe reaches a Sword swing from unmodified regular games',()=>{
  const r=probeGames(10,3300001,'warrior-control');
  assert.equal(r.unfinished,0);
  assert.ok(r.connected>0);
});

test('The tenth death on the other turn equips the Boar owner and refreshes on that side',()=>{
  let s=play(table(boar),50);
  s.grave=Array.from({length:9},()=>({cardId:boar}));
  s=flip(s);
  s.hand=[handCard(rawCard(cards.ICC_041,901),true)];s.mana=2;
  s=play(s,901);
  assert.equal(s.weapon,null);
  assert.equal(s.them.weapon.cardId,'SW_075t');
  assert.equal(s.opp[0].atk,0);
  s=apply(s,{kind:'end'}).s;
  assert.ok(moves(s).some(m=>m.kind==='attack'&&m.id===s.me[0].id));
  assert.equal(s.me[0].atk,15);
});

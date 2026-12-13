// A legal-move combo probe, not a ranked driver or a win-rate benchmark.
// node src/boarlock-probe.mjs 50 3300001 warrior-control
import {pathToFileURL} from 'node:url';
import {newGame,loadList,playout,rushPolicy} from './selfplay.mjs';
import {boarDeaths} from './boarlock.mjs';
import {hero,hpOf} from './sim.mjs';

const nz='BE_017',dino='UNG_830',sheep='GVG_076',pig='SW_075';
const sacrifice=['Story_09_RitualofDoom','LOOT_017','BAR_910'];
const draw=['BT_300','WW_441'];
const idOf=c=>c?.cardId??c?.raw?.cardId;
export function boarProbe(s,legal){
  const dead=id=>s.grave.some(b=>b.cardId===id);
  const body=id=>s.me.find(b=>b.cardId===id);
  const lost=s.lostMinions?.some(c=>c.cardId===nz);
  const ready=dead(pig)&&dead(sheep);
  const hand=id=>s.hand.find(c=>c.id===id);
  const play=(id,target=null)=>legal.find(m=>m.kind==='play'&&idOf(hand(m.id))===id&&
    (!target||idOf(hand(m.targetId)??s.me.find(x=>x.id===m.targetId))===target));
  const end=legal.find(m=>m.kind==='end');
  if(s.choice){
    // Inspect only the offered cards. Neither hand order nor deck order of the opponent is used.
    const priority=s.choice.kind==='nzothMastery'?[sheep,dino]:
      s.choice.kind==='site'?[nz,...draw]:[!lost&&nz,!dead(pig)&&pig,!dead(sheep)&&sheep,dino,...sacrifice,...draw];
    for(const id of priority.filter(Boolean)){
      const m=legal.find(m=>idOf(hand(m.id)??s.me.find(x=>x.id===m.id)??s.deck.find(x=>x.entityId===m.id))===id);
      if(m)return m;
    }
    return legal[0];
  }
  const attack=legal.find(m=>m.kind==='attack'&&m.targetId===hero(s,'opp').id);
  const strike=legal.find(m=>m.kind==='attack');
  const use=ability=>legal.find(m=>m.kind==='use'&&m.targetId===ability);
  if(boarDeaths(s)>=10)return attack??strike??end;
  if(ready&&dead(dino)){
    const combo=use('BE_017t5')??(body(sheep)&&use('BE_017t4'));
    if(combo)return combo;
  }
  for(const id of [pig,sheep,'EDR_485',dino]){
    if(id===dino?(!lost||!ready):dead(id))continue;
    if(body(id)){
      for(const spell of sacrifice){
        const m=play(spell,id);
        if(m)return m;
      }
      if(play('ICC_041')&&id!==dino)return play('ICC_041');
    }
    if(!body(id)&&play(id))return play(id);
  }
  if(!lost){
    const discard=play('CATA_490',nz)??play('TTN_463');
    if(s.hand.some(c=>idOf(c)===nz)&&discard)return discard;
  }
  const site=s.hand.length&&legal.find(m=>m.kind==='use'&&m.targetId==null);
  if(site)return site;
  if(s.hand.length<9){
    for(const id of ['WW_092','WON_103','WW_441','BT_300','TLC_451']){
      if(play(id))return play(id);
    }
    const tap=legal.find(m=>m.kind==='power');
    if(tap&&s.deck.length&&hpOf(hero(s,'me'))>5)return tap;
  }
  return attack??strike??play('GAME_005')??end;
}

export function probeGames(n,seed,opponent){
  const boar=loadList('warlock-boar'),other=loadList(opponent);
  let equipped=0,connected=0,unfinished=0;
  for(let i=0;i<n;i++){
    const seat=i%2,pick=rushPolicy(seed+i);
    let sword=false,swing=false;
    const start=newGame({lists:seat?[other,boar]:[boar,other],seed:seed+i});
    const {winner}=playout(start,(s,legal)=>{
      if(s.seat!==seat)return pick(s,legal);
      const m=boarProbe(s,legal);
      if(s.weapon?.cardId==='SW_075t'){
        sword=true;
        if(m.kind==='attack'&&m.id===hero(s,'me').id)swing=true;
      }
      return m;
    },{maxSteps:1500});
    if(winner==null)unfinished++;
    if(sword)equipped++;
    if(swing)connected++;
  }
  return {n,seed,opponent,equipped,connected,unfinished};
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  const [n=50,seed=3300001,opponent='warrior-control']=process.argv.slice(2);
  console.log(JSON.stringify(probeGames(Number(n),Number(seed),opponent)));
}

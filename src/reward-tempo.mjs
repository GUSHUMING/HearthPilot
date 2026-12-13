// Conservative witnesses on the acting seat. Never simulate the pass (the next draw
// is hidden), and never infer that an unplayed buff should have been spent.
import {hero,hpOf} from './sim.mjs';
import {active,pirate} from './pirate-warrior.mjs';

// Printed effects of these bodies cannot consume health or cards on a face attack.
// Other bodies need plain stats/keywords. Skip even harmless-looking custom triggers.
const quiet=new Set(['CFM_637','DRG_024','DRG_056','OG_312','NX2_050','TOY_518','CAP_107',
  'CAP_104','CAP_106','GVG_075','YOD_022','NEW1_027','JAIL_421','JAIL_384']);
const basic=/^(?:\s*(?:taunt|divine shield|rush|charge|lifesteal|poisonous|reborn)[.,]?)*\s*$/i;
const safe=b=>b.hp>0&&!b.dormant&&!b.module&&(b.silenced||quiet.has(b.cardId)||basic.test(b.text??''));
const same=(a,b)=>a.kind===b.kind&&a.id===b.id&&a.targetId===b.targetId;

function swing(s,m,face){
  if(m.kind!=='attack'||m.targetId!==face.id)return null;
  const a=s.me.find(x=>x.id===m.id);
  return a?.type==='MINION'&&a.canAttack&&a.atk>0&&!a.frozen&&!a.exhausted&&!a.stealth&&
    !a.rushOnly&&!a.windfury&&a.attacks===0&&a.maxAttacks===1?a:null;
}

export function tempoEvent(before,legal,chosen,result){
  if(!before?.game||before.choice||!result?.exact||!result.s||legal.length<2||
    (chosen.kind!=='end'&&chosen.kind!=='attack')||!legal.some(m=>same(m,chosen)))return null;
  const face=hero(before,'opp');
  if(!face||face.immune||face.ds||face.stealth||face.heroBonus||before.them.weapon||
    before.them.secretCount||before.them.secrets?.length||before.them.timers?.length||
    before.hand.some(c=>c.temp)||!before.me.every(safe)||!before.opp.every(safe)||
    before.opp.some(b=>b.type==='MINION'&&b.taunt&&!b.stealth))return null;

  if(chosen.kind==='end'){
    // A lethal strike belongs to the separate lethal detector. Ignore even the
    // ordinary nonlethal miss if the game actually ended on this transition.
    if(result.s.seat===before.seat||hero(result.s,'me')?.hp<=0||hero(result.s,'opp')?.hp<=0)return null;
    return legal.some(m=>{
      const a=swing(before,m,face);
      if(!a)return false;
      const bonus=pirate(a)?before.me.filter(x=>active(x,'CAP_104')).length:0;
      return hpOf(face)>a.atk+bonus;
    })?'freeHitMiss':null;
  }

  // Reward only a *realized* extra hit on an open board. A newly developed
  // Blastpowder Engineer is summoning-sick, whereas an old one is refreshed or
  // has attacks recorded. Its mere presence on an earlier turn earns nothing.
  const a=swing(before,chosen,face);
  if(!a||!pirate(a)||before.opp.length!==1||!before.playedKinds?.includes('PIRATE')||
    result.s.seat!==before.seat||!legal.some(m=>m.kind==='end'))return null;
  const engineers=before.me.filter(b=>active(b,'CAP_104'));
  if(!engineers.some(b=>b.canAttack===false&&!b.attacks&&!b.frozen&&!b.exhausted))return null;
  const target=hero(result.s,'opp'),attacker=result.s.me.find(b=>b.id===a.id);
  if(!target||target.hp<=0||target.id!==face.id||attacker?.attacks!==1||attacker.atk!==a.atk)return null;
  return hpOf(face)-hpOf(target)===a.atk+engineers.length?'setupGain':null;
}

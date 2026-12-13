// Positive, realized sequencing witnesses. Memo holds only the preceding legal
// alternatives, never a simulated reply, unobserved draw or prospective target.
import {hero,hpOf} from './sim.mjs';
import {active,pirate} from './pirate-warrior.mjs';

const same=(a,b)=>a.kind===b.kind&&a.id===b.id&&a.targetId===b.targetId;
const ready=b=>b?.type==='MINION'&&b.hp>0&&b.canAttack&&!b.frozen&&!b.dormant&&
  !b.stealth&&!b.rushOnly&&!b.exhausted&&b.atk>0&&!b.attacks&&b.maxAttacks===1;
const faceAttack=(m,face)=>m.kind==='attack'&&m.targetId===face.id;
const live=(s,id)=>s.me.some(b=>active(b,id));

// Capture only options that could have gone face *before* the setup.
function setup(s,next,legal,m,profile,face){
  const priest=profile==='priest-shadow',id=priest?'SW_446':'VAC_938';
  if(!s.hand.some(c=>c.id===m.id&&c.raw?.cardId===id)||
     !next.me.some(b=>b.id===m.id&&active(b,id)))return null;
  if(priest){
    if(hero(next,'opp').heroBonus!==(face.heroBonus??0)+1)return null;
  }else if(live(s,'GVG_075')||live(s,'YOD_022')||live(s,'CAP_104')||live(s,id))return null;
  const options=legal.filter(a=>{
    if(faceAttack(a,face)){
      const b=s.me.find(b=>b.id===a.id);
      return ready(b)&&(priest||pirate(b));
    }
    if(!priest)return false;
    if(a.kind==='power')return a.id==='EX1_625t'&&a.targetId===face.id;
    return a.kind==='play'&&s.hand.some(c=>c.id===a.id&&c.raw?.cardId==='DS1_233');
  });
  return options.length?{turn:s.turn,options,source:m.id,id}:null;
}

// Keep the bigger attacker ready when the smaller one safely kills the sole
// blocker. Give credit only when that bigger attacker actually reaches face.
function opened(s,next,legal,m,face){
  const t=s.opp.find(b=>b.id===m.targetId),a=s.me.find(b=>b.id===m.id);
  if(t?.type!=='MINION'||!t.taunt||t.ds||t.poison||t.lifesteal||t.reborn||t.module||
     (!['TID_714','JAIL_384'].includes(t.cardId)&&!/^(?:taunt[. ]*)?$/i.test(t.text??''))||
     !ready(a)||a.hp<=t.atk||a.atk<t.hp||
     !next.me.some(b=>b.id===a.id&&b.hp>0)||next.opp.some(b=>b.id===t.id)||
     legal.some(x=>faceAttack(x,face)))return null;
  const options=[];
  for(const x of legal){
    if(x.kind!=='attack'||x.id===m.id||x.targetId!==t.id)continue;
    const big=s.me.find(b=>b.id===x.id);
    if(ready(big)&&big.atk>a.atk&&next.me.some(b=>b.id===big.id&&ready(b))){
      options.push({kind:'attack',id:x.id,targetId:face.id});
    }
  }
  return options.length?{turn:s.turn,options,spent:a.atk}:null;
}

// A low-attack body survives while removing a known recurring enemy threat.
// Skip near-lethal races and any removal with additional deaths or summons.
const engines=new Set(['GVG_075','TOY_518','CAP_107t','CAP_104','TOY_381']);
function engineTrade(s,next,legal,m,face){
  const t=s.opp.find(b=>b.id===m.targetId),a=s.me.find(b=>b.id===m.id);
  if(!engines.has(t?.cardId)||t.silenced||t.module||t.reborn||t.ds||t.poison||t.lifesteal||
     !ready(a)||a.atk>3||a.atk<t.hp||a.hp<=t.atk||a.ds||
     !legal.some(x=>x.id===a.id&&faceAttack(x,face)))return false;
  const pressure=s.me.reduce((n,b)=>n+Math.max(0,b.atk),0);
  return hpOf(face)>Math.max(10,pressure)&&next.me.length===s.me.length&&
    next.me.some(b=>b.id===a.id&&b.hp>0&&b.attacks===1)&&
    next.opp.length===s.opp.length-1&&!next.opp.some(b=>b.id===t.id);
}

export function deckEvent(before,legal,chosen,result,memo,profile){
  const prev=memo.aggro;
  memo.aggro=null;
  const next=result?.s;
  if(!['priest-shadow','warrior-pirate','warrior-pirate-rage'].includes(profile)||!before.game||before.choice||
     !result?.exact||!next||next.choice||before.turn!==next.turn||before.seat!==next.seat||
     legal.length<2||!legal.some(m=>same(m,chosen))||before.them.weapon||
     before.them.secretCount||before.them.secrets?.length||live(before,'CAP_104'))return null;
  const face=hero(before,'opp'),target=hero(next,'opp');
  if(!face||face.immune||face.stealth||face.ds||face.id!==target?.id||
     !(target.hp>0&&hero(next,'me')?.hp>0)||hpOf(hero(before,'me'))!==hpOf(hero(next,'me')))return null;
  const damage=hpOf(face)-hpOf(target);
  if(damage===0){
    if(chosen.kind==='play')memo.aggro=setup(before,next,legal,chosen,profile,face);
    if(chosen.kind==='attack'){
      if(engineTrade(before,next,legal,chosen,face))return 'cleanTrade';
      memo.aggro=opened(before,next,legal,chosen,face);
    }
    return null;
  }
  if(damage<0||prev?.turn!==before.turn||!prev.options.some(m=>same(m,chosen)))return null;
  const a=before.me.find(b=>b.id===chosen.id);
  if(chosen.kind==='attack'&&!ready(a))return null;
  if(prev.spent!=null)return damage>prev.spent&&a.atk>prev.spent?'cleanTrade':null;
  if(!before.me.some(b=>b.id===prev.source&&active(b,prev.id)))return null;
  if(prev.id==='VAC_938'){
    const after=next.me.find(b=>b.id===a.id);
    return pirate(a)&&after?.atk===a.atk+1&&damage===a.atk+1?'burnGain':null;
  }
  if(!(face.heroBonus>0))return null;
  let base;
  if(chosen.kind==='attack')base=a.atk;
  else if(chosen.kind==='power'&&!before.power.bullet)base=2;
  else if(chosen.kind==='play'&&!before.weapon&&!before.elderWord&&
    !before.me.some(b=>/spell damage|spellburst/i.test(b.text)))base=5;
  return damage===base+face.heroBonus?'burnGain':null;
}

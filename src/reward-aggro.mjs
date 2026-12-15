// Positive, realized sequencing witnesses. Memo holds only the preceding legal
// alternatives, never a simulated reply, unobserved draw or prospective target.
import {hero,hpOf} from './sim.mjs';
import {active,count,pirate} from './pirate-warrior.mjs';
import {shipHit,volley,weaponTrade} from './pirate-damage.mjs';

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
function pirateEvent(s,next,legal,m){
  const face=hero(s,'opp'),me=hero(s,'me'),after=hero(next,'me');
  if(!face||!me||!after||face.immune||face.ds||after.hp<=0||hero(next,'opp')?.hp<=0||
     s.them.weapon?.cardId==='BT_781'||s.them.timers?.length||live(s,'YOD_022'))return null;
  const dealt=hpOf(face)-hpOf(hero(next,'opp'));
  const handCannon=s.weapon?.cardId==='CAP_103';
  const {shots,hit,damage}=volley(count(s,'CAP_107t'),count(s,'CAP_106'),count(s,'CAP_104'));
  if(m.kind==='play'){
    const played=next.me.find(b=>b.id===m.id);
    if(!played||!pirate(played)||hpOf(me)!==hpOf(after))return null;
    const added=next.me.filter(b=>pirate(b)&&!s.me.some(a=>a.id===b.id));
    // Reward actual stats and completed hits, never a prospective random shot.
    if(added.length>1&&s.me.some(b=>active(b,'TOY_518')&&!b.canAttack&&!b.attacks)&&
       added.every(b=>b.atk>(s.game.allById?.[b.cardId]??s.game.tokens?.[b.cardId])?.ATK))return 'burnGain';
    if(s.opp.length===1&&count(s,'GVG_075')&&dealt===shipHit*count(s,'GVG_075')*added.length)
      return 'burnGain';
    return null;
  }
  if(m.kind!=='attack'||m.id!==me.id||!s.weapon)return null;
  if(m.targetId===face.id){
    if(handCannon&&shots&&s.opp.length===1&&dealt===me.atk+damage&&hpOf(after)===hpOf(me)&&
       s.me.some(b=>['CAP_107t','CAP_106','CAP_104'].includes(b.cardId)&&!b.silenced&&!b.canAttack&&!b.attacks))
      return 'burnGain';
    return null;
  }
  const t=s.opp.find(b=>b.id===m.targetId);
  if(s.opp.length!==2||!t||t.ds||t.reborn||t.lifesteal||t.immune||t.dormant||t.module||
     /deathrattle/i.test(t.text)||next.opp.length!==1||next.me.length!==s.me.length||
     hpOf(me)-hpOf(after)!==t.atk||dealt!==(handCannon?damage:0)||
     hpOf(face)<=me.atk+damage*(handCannon?2:1))return null;
  const saved=legal.filter(a=>a.kind==='attack'&&a.targetId===t.id&&a.id!==me.id)
    .map(a=>s.me.find(b=>b.id===a.id)).filter(b=>ready(b)&&!b.ds&&b.hp<=t.atk&&b.atk>=t.hp);
  const trade=weaponTrade({swing:me.atk,life:me.hp,armor:me.armor??0,retaliation:t.atk,enemyHp:t.hp,
    pressure:s.them.weapon?.atk??0,engine:engines.has(t.cardId)&&!t.silenced,taunt:t.taunt,
    savedAttack:t.taunt&&saved.length?Math.min(...saved.map(b=>b.atk)):0,
    shots:handCannon?2*shots:0,hit});
  return trade&&trade.after>(s.them.weapon?.atk??0)+6&&trade.value>0?'cleanTrade':null;
}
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
     legal.length<2||!legal.some(m=>same(m,chosen))||
     before.them.secretCount||before.them.secrets?.length)return null;
  if(profile!=='priest-shadow'){
    const event=pirateEvent(before,next,legal,chosen);
    if(event)return event;
  }
  if(before.them.weapon||live(before,'CAP_104'))return null;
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

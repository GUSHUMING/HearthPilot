import {tagOn, textOf} from './mechanics.mjs';
import {heroHp} from './lethal.mjs';
import {deckName} from './deck.mjs';

const cost=card=>Number(card?.COST??card?.baseCost??Infinity);
const attack=card=>Number(card.ATK??card.baseAttack??0);
const health=card=>Number(card.HEALTH??card.baseHealth??0)-Number(card.DAMAGE??0);
const minions=board=>board.filter(c=>c.CARDTYPE==='MINION'&&!tagOn(c,'DORMANT'));
const canAttack=card=>!tagOn(card,'FROZEN');
const boardAttack=board=>board.filter(canAttack).reduce((n,c)=>n+attack(c)*(tagOn(c,'WINDFURY')?2:1),0);
const hero=board=>board.find(c=>c.CARDTYPE==='HERO');
const unshielded=card=>!['DIVINE_SHIELD','IMMUNE'].some(tag=>tagOn(card,tag));
const staysDown=card=>!tagOn(card,'REBORN')&&(tagOn(card,'SILENCED')||
  (!tagOn(card,'DEATHRATTLE')&&!/\bdeathrattle:/i.test(textOf(card))));
const face=(action,enemy)=>enemy&&action.targetId===enemy.entityId;
const knownDamage=opp=>opp?.secretCount===0&&(opp.uncertainDamageEffects===false||opp.shadowEffectsKnown===true);

export function shadowDeaconGuard(state,actions,pick){
  if(!pick||state?.me?.heroClass!=='PRIEST'||deckName(state)!=='priest-shadow'||!knownDamage(state.opponent))return null;
  const {me,opponent,choice}=state;
  const mine=hero(me.board),foe=hero(opponent.board);
  if(!mine||!foe||!unshielded(foe))return null;
  const enemy=minions(opponent.board),friends=minions(me.board);
  const pressure=boardAttack([...enemy,foe]),life=heroHp(mine);
  const aura=[...friends,...enemy].filter(c=>c.cardId==='SW_446'&&!tagOn(c,'SILENCED')).length;
  if(choice){
    if(choice.type!=='GENERAL'||choice.source?.cardId!=='BE_012'||pick.type!=='CHOICE'||
       life>pressure||Number(mine.DAMAGE??0)<5||heroHp(foe)<=6*(1+aura)||
       friends.some(c=>tagOn(c,'TAUNT')||/healing.*damage/i.test(textOf(c))))return null;
    const offered=a=>choice.entities.find(c=>c.entityId===a.entityId)?.cardId;
    if(offered(pick)!=='BE_013t1'||!enemy.some(c=>attack(c)>=3&&canAttack(c)&&unshielded(c)&&
       health(c)>0&&health(c)<=5&&staysDown(c)&&!tagOn(c,'STEALTH')&&!tagOn(c,'ELUSIVE')))return null;
    const action=actions.find(a=>a.type==='CHOICE'&&offered(a)==='BE_013t3');
    return action?{action,guard:'shadow_deacon_glare',reason:'Visible board threatens lethal. Glare heals and removes an attacker.'}:null;
  }
  const deacon=me.hand?.find(c=>c.entityId===pick.entityId&&c.cardId==='BE_012');
  if(pick.type!=='POWER'||deacon?.POWERED_UP!==0||me.pendingShadowEchoes?.length||
     friends.some(c=>Number(c.SPELLPOWER)>0||/spell damage/i.test(textOf(c))))return null;
  for(const id of ['BE_223','DS1_233','VAC_419']){
    if(id==='VAC_419'&&life-4-aura<pressure+8)continue;
    const action=actions.find(a=>a.type==='POWER'&&a.targetId==null&&me.hand.some(c=>
      c.entityId===a.entityId&&c.cardId===id&&cost(c)+cost(deacon)<=me.mana));
    if(action)return {action,guard:'shadow_activate_deacon',reason:'Cast a Shadow spell while Dark Deacon is still in hand.'};
  }
  return null;
}

export function shadowTacticalVetoes(state,actions){
  const {me,opponent}=state;
  const own=me.board??[],their=opponent?.board??[],hand=me.hand??[];
  const attackers=minions(their),friends=minions(own),life=heroHp(hero(own)),foe=hero(their);
  const pressure=boardAttack([...attackers,...their.filter(c=>c.CARDTYPE==='HERO')]);
  const spellDamage=friends.filter(c=>!tagOn(c,'SILENCED')).reduce((sum,c)=>
    sum+Number(c.SPELLPOWER??(/\bSpell Damage \+(\d+)/i.exec(textOf(c))?.[1]??0)),0);
  const victims=new Map(attackers.map(c=>[c.entityId,c]));
  const searKills=action=>{
    const target=victims.get(action.targetId);
    return target&&unshielded(target)&&health(target)>0&&health(target)<=2+spellDamage;
  };
  const cards=new Map([...hand,...own].map(c=>[c.entityId,c]));
  const source=id=>cards.get(id);
  const spikes=actions.filter(a=>source(a.entityId)?.cardId==='EX1_625t'&&face(a,foe));
  const openFace=foe&&unshielded(foe)&&knownDamage(opponent)&&!attackers.length;
  const unusedDamage=openFace&&
    (spikes.some(a=>!tagOn(source(a.entityId),'EXHAUSTED')&&cost(source(a.entityId))<=me.mana)||
     actions.some(a=>face(a,foe)&&friends.some(c=>c.entityId===a.entityId&&attack(c)>0&&canAttack(c))));
  const attendant=hand.find(c=>c.cardId==='SW_446'&&actions.some(a=>a.entityId===c.entityId&&a.targetId==null));
  const pressureClear=actions.some(a=>{
    const attacker=source(a.entityId),target=victims.get(a.targetId);
    if(!attacker||!target||!canAttack(target)||attack(target)<3||!unshielded(target)||!staysDown(target))return false;
    if(attacker.cardId==='NX2_019'){
      const worthRemoving=(me.maxMana<=2&&!friends.length)||(life>0&&life<=pressure+6);
      return worthRemoving&&searKills(a);
    }
    return life>0&&life<=pressure+6&&attack(target)>=4&&heroHp(foe)>8&&
      friends.includes(attacker)&&attack(attacker)>=health(target);
  });
  const canDevelopDraw=foe&&heroHp(foe)<=4&&!friends.length&&actions.some(a=>
    a.targetId==null&&hand.some(c=>c.entityId===a.entityId&&c.cardId==='SW_444')&&me.deckCount>0);
  const delayed=new Set();
  if(attendant&&foe&&unshielded(foe)&&opponent?.secretCount===0&&life>=pressure+10){
    const activeAttendants=[...friends,...attackers].filter(c=>c.cardId==='SW_446'&&!tagOn(c,'SILENCED')).length;
    const faceSwing=actions.some(a=>face(a,foe)&&friends.some(c=>c.entityId===a.entityId&&attack(c)>0));
    for(const spike of spikes){
      const spare=me.mana-cost(attendant)-cost(source(spike.entityId));
      const second=actions.some(a=>{
        const card=source(a.entityId);
        return (card?.cardId==='DS1_233'||(card?.cardId==='NX2_019'&&searKills(a)))&&
          cost(card)<=spare;
      });
      if((second||(faceSwing&&spare>=0))&&heroHp(foe)>2+activeAttendants)delayed.add(spike.id);
    }
  }
  // The Salesman's Deathrattle passes the general friendly-damage filter.
  // With no spell damage, don't spend Spike killing it for a zero-damage Oil.
  return a=>delayed.has(a.id)?'shadowAttendantFirst':
    openFace&&spikes.length&&spellDamage===0&&source(a.entityId)?.cardId==='EX1_625t'&&
      source(a.targetId)?.cardId==='WW_331'?'shadowKeepSalesman':
    a.type==='END_TURN'&&(pressureClear||canDevelopDraw||unusedDamage)?'shadowUseTacticalAction':null;
}

export function lifestealTradeNotes(state,actions){
  const own=minions(state.me.board??[]),enemy=minions(state.opponent?.board??[]);
  return Object.fromEntries(actions.flatMap(action=>{
    const from=own.find(c=>c.entityId===action.entityId),to=enemy.find(c=>c.entityId===action.targetId);
    if(!from||!to||tagOn(to,'SILENCED')||!(tagOn(to,'LIFESTEAL')||/\blifesteal\b/i.test(textOf(to))))return [];
    return [[action.id,` 对方有吸血。这个交换会触发反击和敌方回复，请比较可用的法术或英雄技能能否先解掉它。`]];
  }));
}

// Describe only visible kills. Deathrattles and Reborn can recover pressure, so
// their attack is deliberately excluded from the estimated reduction.
export function warriorClearOptions(state,actions){
  if(state.choice)return [];
  const own=minions(state.me.board??[]),enemy=minions(state.opponent?.board??[]);
  const armor=Number(hero(state.me.board??[])?.ARMOR??0);
  const incoming=boardAttack(enemy);
  if(enemy.length<2||!armor||!incoming)return [];
  return actions.flatMap(action=>{
    const card=state.me.hand?.find(c=>c.entityId===action.entityId);
    if(!['YOG_502','YOG_502t'].includes(card?.cardId)||cost(card)>state.me.mana||action.targetId!=null)return [];
    const damage=armor+(card.cardId==='YOG_502t'?3:0);
    const killed=c=>unshielded(c)&&health(c)>0&&health(c)<=damage;
    const dead=enemy.filter(killed);
    const removed=boardAttack(dead.filter(staysDown));
    if(dead.length<2||removed<4)return [];
    return [{id:action.id,damage,enemyKilled:dead.length,ownKilled:own.filter(killed).length,incoming,removed,
      leavesBodies:dead.some(c=>!staysDown(c))}];
  }).sort((a,b)=>b.removed-a.removed||a.ownKilled-b.ownKilled);
}

export function warriorTacticalVetoes(state,actions){
  const clear=warriorClearOptions(state,actions)[0],foe=hero(state.opponent?.board??[]);
  if(!clear||clear.enemyKilled<3||clear.removed<6||clear.ownKilled>1||heroHp(foe)<=12)return ()=>null;
  const bashes=new Set((state.me.hand??[]).filter(c=>c.cardId?.replace(/^CORE_/,'')==='AT_064').map(c=>c.entityId));
  return action=>face(action,foe)&&bashes.has(action.entityId)?'controlClearBeforeFaceBash':null;
}

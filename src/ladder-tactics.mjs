import {tagOn, textOf} from './mechanics.mjs';
import {heroHp} from './lethal.mjs';
import {deckName} from './deck.mjs';
import {shipHit,volley,splitVolley,weaponTrade} from './pirate-damage.mjs';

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

// Bodies put in play by a single card, including Crowley himself. Only
// reorder known summons. A weapon swing or an attack cannot gain this buff.
const pirateBodies=new Map([
  ['CAP_106',3],['CAP_102',2],['CAP_105',2],
  ...['CAP_107t','CAP_107','DRG_024','OG_312','NX2_050','CFM_637','VAC_938','CAP_104'].map(id=>[id,1])
]);
const freePlaces=board=>7-board.filter(c=>['MINION','LOCATION'].includes(c.CARDTYPE)).length;
const activeSkipper=friends=>friends.some(c=>c.cardId==='YOD_022'&&!tagOn(c,'SILENCED'));
const pirateDeck=state=>state?.me?.heroClass==='WARRIOR'&&
  ['warrior-pirate','warrior-pirate-rage'].includes(deckName(state));
const publicDamage=opp=>opp?.secretCount===0&&
  (opp.uncertainDamageEffects===false||opp.pirateEffectsKnown===true)&&
  !opp.board?.some(c=>c.cardId==='BT_781'||/loses\s+1\s+durability instead/i.test(textOf(c))||
    c.CARDTYPE==='HERO_POWER'&&/passive/i.test(textOf(c)));

// In live states the whole-game simulator's summon triggers are absent.
// Count only guaranteed Pirate bodies from offered minions (Mistake has
// every tribe). Extra Brigands and Patches are not assumed to be available.
export function pirateCannonLethal(state,actions){
  if(state?.choice||!pirateDeck(state))return null;
  const {me,opponent}=state;
  if(!publicDamage(opponent)||
     !Number.isFinite(me.mana)||!me.board||!opponent.board)return null;
  const foe=hero(opponent.board),hp=heroHp(foe),space=freePlaces(me.board);
  if(space<1||hp<=0||!unshielded(foe)||opponent.board.some(c=>c.CARDTYPE==='MINION'||
     c.CARDTYPE==='HERO_POWER'&&/passive/i.test(textOf(c))))return null;
  const friends=minions(me.board);
  if(activeSkipper(friends))return null;
  const guns=friends.filter(c=>c.cardId==='GVG_075'&&health(c)>0&&!tagOn(c,'SILENCED')).length;
  const available=[];
  for(const card of me.hand??[]){
    if(card.CARDTYPE!=='MINION'||!(cost(card)>=0&&cost(card)<=me.mana))continue;
    const action=actions.find(a=>a.type==='POWER'&&a.entityId===card.entityId&&a.targetId==null);
    if(!action)continue;
    const id=card.cardId;
    const bodies=pirateBodies.get(id)??(['TOY_518','DRG_056','YOD_022'].includes(id)?1:0);
    if(bodies||id==='GVG_075')available.push({action,card,bodies,mana:cost(card)});
  }
  available.sort((a,b)=>a.mana-b.mana);
  // Never queue a projected second move. Read the actual menu after every
  // summon, including when a reserve has already fired the winning shot.
  const win=(line,damage)=>({action:line[0].action,source:'pirate_cannon_lethal',
    proof:{actions:line.map(p=>p.action.id),damage,enemyHealth:hp}});
  for(const p of available){
    const damage=shipHit*guns*Math.min(space,p.bodies);
    if(damage>=hp)return win([p],damage);
  }
  if(space<2)return null;
  for(const first of available){
    // A new Skipper would fire on the second play. Only lead with a
    // cannon or a simple Pirate without a disruptive Battlecry.
    if(!['GVG_075','NX2_050','TOY_518','VAC_938','CAP_104','CFM_637','CAP_107t'].includes(first.card.cardId))continue;
    for(const second of available){
      if(!second.bodies||first.card.entityId===second.card.entityId||first.mana+second.mana>me.mana)continue;
      const cannons=guns+Number(first.card.cardId==='GVG_075');
      const damage=shipHit*cannons*Math.min(space-Number(!first.bodies),first.bodies+second.bodies);
      if(damage>=hp)return win([first,second],damage);
    }
  }
  return null;
}

const basicBlocker=t=>unshielded(t)&&staysDown(t)&&health(t)>0&&
  !['LIFESTEAL','POISONOUS','STEALTH'].some(k=>tagOn(t,k))&&
  (tagOn(t,'SILENCED')||/^(?:taunt[.,]?\s*)?(?:battlecry:.*)?$/i.test(textOf(t))||
    ['VAC_336','CAP_107t','TOY_518','GVG_075','CAP_104','VAC_938','NX2_050'].includes(t.cardId));

// Compare a single swing with clearing the last blocker. The weapon and
// end-of-turn volleys are separate events, even on the last durability.
export function pirateWeaponLines(state,actions){
  if(state?.choice||!pirateDeck(state)||!publicDamage(state.opponent))return null;
  const {me,opponent}=state,own=me.board??[],their=opponent.board??[];
  const mine=hero(own),foe=hero(their),friends=minions(own),enemy=minions(their);
  if(!mine||!foe||heroHp(mine)<=0||heroHp(foe)<=0||!unshielded(foe)||activeSkipper(friends))return null;
  const weapon=own.find(c=>c.CARDTYPE==='WEAPON');
  const n=id=>friends.filter(c=>c.cardId===id&&!tagOn(c,'SILENCED')&&health(c)>0).length;
  const cannons=n('GVG_075'),gunners=n('CAP_107t'),captains=n('CAP_106'),engineers=n('CAP_104');
  const v=volley(gunners,captains,engineers);
  const swing=attack(mine),handCannon=weapon?.cardId==='CAP_103';
  const swings=weapon&&swing>0&&canAttack(mine)&&!tagOn(mine,'EXHAUSTED')?
    actions.filter(a=>a.type==='POWER'&&a.entityId===mine.entityId&&a.targetId!=null):[];
  const hitFace=swings.find(a=>face(a,foe)),target=enemy[0];
  const clear=enemy.length===1&&basicBlocker(target)&&swing>=health(target)&&heroHp(mine)>attack(target)?
    swings.find(a=>a.targetId===target.entityId):null;
  const perTurn=handCannon?2:1;
  const shots=v.shots*perTurn;
  const split=enemy.length===1&&basicBlocker(target)?splitVolley(shots,v.hit,health(target)):null;
  const setup=[];
  if(freePlaces(own)>0&&handCannon&&swings.length){
    for(const c of me.hand??[]){
      if(!['CAP_106','CAP_107t','CAP_104'].includes(c.cardId)||!(cost(c)<=me.mana))continue;
      const action=actions.find(a=>a.type==='POWER'&&a.entityId===c.entityId&&a.targetId==null);
      if(!action)continue;
      const added=c.cardId==='CAP_106'?Math.min(2,freePlaces(own)-1):Number(c.cardId==='CAP_107t');
      const after=volley(gunners+added,captains+Number(c.cardId==='CAP_106'),engineers+Number(c.cardId==='CAP_104'));
      if(after.damage>v.damage)setup.push({action,after,added:after.damage-v.damage});
    }
    setup.sort((a,b)=>b.added-a.added);
  }
  const pressure=their.filter(c=>c.CARDTYPE==='WEAPON').reduce((sum,c)=>sum+attack(c),0);
  const trade=clear?weaponTrade({swing,life:health(mine),armor:Number(mine.ARMOR??0),
    retaliation:attack(target),enemyHp:health(target),pressure,shots,hit:v.hit,
    taunt:tagOn(target,'TAUNT'),engine:['CAP_107t','GVG_075','CAP_104','VAC_938','TOY_518'].includes(target.cardId)}):null;
  return {mine,foe,weapon,hitFace,clear,swing,handCannon,swings,target,enemy,cannons,setup,trade,split,
    volley:v,attackVolley:handCannon?v.damage:0,endVolley:v.damage};
}

export function pirateVolleyLethal(state,actions){
  const line=pirateWeaponLines(state,actions);
  if(!line)return null;
  const {foe,hitFace,swing,clear,handCannon,endVolley,attackVolley,enemy,setup}=line;
  const hp=heroHp(foe);
  // Never count a lucky hit. With a lone blocker only a guaranteed
  // weapon kill can concentrate all subsequent shots on the enemy hero.
  if(enemy.length&&!clear)return null;
  const win=(action,damage)=>({action,source:'pirate_cannon_lethal',
    proof:{actions:[action.id],damage,enemyHealth:hp,includesEndTurn:true}});
  const end=actions.find(a=>a.type==='END_TURN');
  if(!end||state.me.board.some(c=>c.CARDTYPE==='MINION'&&
    !tagOn(c,'SILENCED')&&c.cardId!=='CAP_107t'&&/end of your turn/i.test(textOf(c))))return null;
  if(!enemy.length&&hitFace&&handCannon&&endVolley&&swing+attackVolley+endVolley>=hp)
    return win(hitFace,swing+attackVolley+endVolley);
  if(!enemy.length&&endVolley>=hp)return win(end,endVolley);
  if(clear&&handCannon&&attackVolley+endVolley>=hp)return win(clear,attackVolley+endVolley);
  if(!enemy.length&&hitFace&&handCannon){
    const play=setup.find(p=>swing+2*p.after.damage>=hp);
    if(play)return win(play.action,swing+2*play.after.damage);
  }
  return null;
}

export function pirateWeaponGuard(state,actions,pick){
  if(pick?.type!=='POWER'||pick.targetId==null)return null;
  const line=pirateWeaponLines(state,actions);
  if(!line)return null;
  const {mine,foe,weapon,swings,setup,swing,clear,hitFace,target,trade,enemy}=line;
  if(!swings.length||!['CAP_103','OG_058','REV_933','REV_933t'].includes(weapon.cardId))return null;
  const guard=deckName(state)==='warrior-pirate'?'pirate_weapon_order':'rage_weapon_order';
  const use=(action,reason)=>({action,guard,reason});
  const heroSwing=pick.entityId===mine.entityId;
  if(heroSwing&&setup.length&&!enemy.length&&hitFace){
    const first=distributorFirst(state,actions,setup[0].action);
    return use(first?.action??setup[0].action,
      'Develop before swinging Hand Cannon for an additional '+setup[0].added+' damage on the attack.');
  }
  if(!enemy.length||heroHp(foe)<=swing+line.attackVolley+line.endVolley)return null;
  const incoming=state.opponent.board.filter(c=>c.CARDTYPE==='WEAPON').reduce((n,c)=>n+attack(c),0);
  if(trade&&clear&&trade.after>incoming+6){
    const ally=minions(state.me.board).find(c=>c.entityId===pick.entityId);
    const saved=ally&&pick.targetId===target.entityId&&attack(ally)>=health(target)&&
      unshielded(ally)&&staysDown(ally)&&health(ally)<=attack(target)&&
      !tagOn(ally,'LIFESTEAL')&&actions.some(a=>a.entityId===ally.entityId&&face(a,foe));
    if(saved&&trade.value+attack(ally)>0)
      return use(clear,'Spend '+trade.paid+' health after armor and keep a '+attack(ally)+'-attack minion.');
    if(heroSwing&&face(pick,foe)&&trade.value>=1&&heroHp(foe)>10)
      return use(clear,'Safe weapon kill removes pressure and concentrates the remaining shots.');
  }
  if(!heroSwing)return null;
  const chosen=enemy.find(c=>c.entityId===pick.targetId);
  if(!chosen||!hitFace||health(chosen)<=swing)return null;
  // A small Hook can put a Cannoneer in range of one ping. Don't pay
  // more health to leave another enemy outside even that range.
  const ping=state.me.hand?.some(c=>['CAP_107','CAP_107t'].includes(c.cardId)&&
    cost(c)+Number(c.cardId==='CAP_107')<=state.me.mana&&
    freePlaces(state.me.board)>Number(c.cardId==='CAP_107')&&
    actions.some(a=>a.type==='POWER'&&a.entityId===c.entityId&&a.targetId==null));
  if(weapon.cardId==='OG_058'&&ping&&health(chosen)>swing+line.volley.hit){
    const t=enemy.find(c=>c.cardId==='CAP_107t'&&basicBlocker(c)&&health(c)>swing&&
      health(c)<=swing+line.volley.hit&&attack(c)<attack(chosen));
    const hit=t&&swings.find(a=>a.targetId===t.entityId);
    if(hit&&heroHp(mine)-attack(t)>incoming+boardAttack(enemy)+4)
      return use(hit,'Take less retaliation and put the enemy Cannoneer in range of a possible end-turn shot.');
  }
  return null;
}

export function distributorFirst(state,actions,pick){
  if(state?.choice||state?.me?.heroClass!=='WARRIOR'||pick?.type!=='POWER'||pick.targetId!=null||
     state.opponent?.secretCount!==0)return null;
  const deck=deckName(state);
  if(deck!=='warrior-pirate'&&deck!=='warrior-pirate-rage')return null;
  const {hand=[],board=[],mana}=state.me;
  const next=hand.find(c=>c.entityId===pick.entityId);
  const bodies=pirateBodies.get(next?.cardId);
  if(!bodies||!Number.isFinite(mana))return null;
  const friends=minions(board);
  if(activeSkipper(friends))return null;
  // Brigands can take slots before the follow-up. On the opening wave
  // leave room for both copies of Patches from Hogger as well.
  const brigands=hand.filter(c=>c.cardId==='DRG_056').length;
  const opened=friends.some(c=>['TOY_518','CFM_637','DRG_056'].includes(c.cardId));
  const patches=opened?0:Math.min(state.me.deckCount??2,2);
  if(1+brigands+patches+bodies>freePlaces(board))return null;
  for(const c of hand){
    if(c.cardId!=='TOY_518'||cost(c)+cost(next)>mana)continue;
    const action=actions.find(a=>a.type==='POWER'&&a.entityId===c.entityId&&a.targetId==null);
    if(action)return {action,guard:deck==='warrior-pirate'?'pirate_distributor_first':'rage_distributor_first',
      reason:'Treasure Distributor before '+next.name+' to buff '+bodies+' incoming Pirate(s).'};
  }
  return null;
}

// After lethal and survival checks. Swap the two targets only when the same
// kill leaves a live attacker worth at least as much face damage as Spike.
export function shadowPreserveGuard(state,actions,pick){
  if(pick?.type!=='POWER'||state?.choice||state?.me?.heroClass!=='PRIEST'||
     deckName(state)!=='priest-shadow'||state.opponent?.secretCount!==0)return null;
  const {me,opponent}=state,foe=hero(opponent.board);
  const enemies=minions(opponent.board),target=enemies[0];
  if(!foe||!unshielded(foe)||heroHp(foe)<=2||enemies.length!==1||
     !unshielded(target)||!staysDown(target)||health(target)<=0||health(target)>2||
     ['STEALTH','ELUSIVE'].some(t=>tagOn(target,t))||
     (!tagOn(target,'SILENCED')&&!/^(?:taunt[.,]?\s*)?(?:battlecry:.*)?$/i.test(textOf(target))))return null;
  const spike=me.board.find(c=>c.CARDTYPE==='HERO_POWER'&&c.cardId==='EX1_625t');
  if(!spike||tagOn(spike,'EXHAUSTED')||!(cost(spike)<=me.mana))return null;
  const aimed=(c,id)=>actions.find(a=>a.type==='POWER'&&a.entityId===c.entityId&&a.targetId===id);
  const kill=aimed(spike,target.entityId);
  if(!kill)return null;
  const taunt=tagOn(target,'TAUNT'),friends=minions(me.board);
  const faceFirst=pick.entityId===spike.entityId&&face(pick,foe);
  if(faceFirst){
    // The only Taunt locks the attack menu until the next observation.
    if(!taunt||!knownDamage(opponent)||
       friends.some(c=>c.cardId==='SW_446'&&!tagOn(c,'SILENCED')))return null;
  }else if(pick.targetId!==target.entityId)return null;
  const saved=friends.find(c=>(faceFirst||pick.entityId===c.entityId)&&
    aimed(c,target.entityId)&&(taunt||aimed(c,foe.entityId))&&attack(c)>=2&&
    canAttack(c)&&!tagOn(c,'EXHAUSTED')&&unshielded(c)&&health(c)>0&&health(c)<=attack(target)&&
    staysDown(c)&&!tagOn(c,'LIFESTEAL')&&['GVG_009','TOY_381','SW_444','BE_012','YOD_032','GDB_310'].includes(c.cardId));
  if(!saved)return null;
  const reason='Clear the only defender and keep '+saved.name+' ready to attack.';
  // Pending Shadow echoes only affect spells, never Mind Spike.
  if(!faceFirst&&!me.pendingShadowEchoes?.length&&me.board.some(c=>c.cardId==='SW_012'&&c.CARDTYPE==='WEAPON'&&health(c)>0)){
    const sear=me.hand?.find(c=>c.cardId==='NX2_019'&&cost(c)<=cost(spike)&&aimed(c,target.entityId));
    if(sear)return {action:aimed(sear,target.entityId),guard:'shadow_preserve_attacker',reason:reason+' Mind Sear triggers Needle.'};
  }
  // Leave the mana decision to the network if another play competes for it.
  if(!faceFirst&&cost(spike)>0&&actions.some(a=>me.hand?.some(c=>c.entityId===a.entityId&&
     cost(c)+cost(spike)>me.mana)))return null;
  return {action:kill,guard:'shadow_preserve_attacker',reason};
}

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
  // A plain Oil is not Shadow. It cannot trigger Needle or activate Deacon.
  // Keep the cast when damage, a spell trigger or testing a secret may matter.
  const trades=new Set(actions.filter(a=>a.type==='TRADE'&&source(a.entityId)?.cardId==='WW_331t').map(a=>a.entityId));
  const plainOil=trades.size>0&&spellDamage===0&&
    own.every(c=>tagOn(c,'SILENCED')||tagOn(c,'DORMANT')||['HERO','HERO_POWER'].includes(c.CARDTYPE)||
      ['WW_331','SW_012','SW_444','SW_446','YOD_032','TOY_381','BE_012','GVG_009','SW_448'].includes(c.cardId));
  // Only spare mana. Leave room to hold Oil for an Oracle, avoid draw
  // hazards, and don't displace a power, attack or real development play.
  const spareOil=plainOil&&me.mana>=1&&me.deckCount>=2&&!me.drawHazards?.length&&
    !hand.some(c=>c.cardId==='GDB_310')&&
    !attackers.some(c=>!tagOn(c,'SILENCED')&&/\b(?:when(?:ever)?|after)\b[^.]*\b(?:draw\w*|trad(?:e|ing)\w*)/i.test(textOf(c)))&&
    actions.every(a=>a.type==='END_TURN'||trades.has(a.entityId));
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
    plainOil&&opponent?.secretCount===0&&a.type==='POWER'&&trades.has(a.entityId)?'shadowBlankOil':
    spareOil&&a.type==='END_TURN'?'shadowSpareOil':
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

// Alternate portraits use card ids such as CS2_102_H3. Match the canonical
// English definition from the card database, including upgraded Tank Up.
export function armorPowerAmount(card){
  if(card?.CARDTYPE!=='HERO_POWER')return 0;
  if(card.name==='Armor Up!'||/(?:^|_)HERO_01bp$/i.test(card.cardId))return 2;
  if(card.name==='Tank Up!'||/(?:^|_)HERO_01bp2$/i.test(card.cardId))return 4;
  return 0;
}

// Describe only visible kills. Deathrattles and Reborn can recover pressure, so
// their attack is deliberately excluded from the estimated reduction.
export function warriorClearOptions(state,actions){
  if(state.choice)return [];
  const own=minions(state.me.board??[]),enemy=minions(state.opponent?.board??[]);
  const armor=Number(hero(state.me.board??[])?.ARMOR??0);
  const incoming=boardAttack(enemy);
  if(enemy.length<2||!incoming)return [];
  return actions.flatMap(action=>{
    const card=state.me.hand?.find(c=>c.entityId===action.entityId);
    if(action.type!=='POWER'||!['YOG_502','YOG_502t'].includes(card?.cardId)||cost(card)>state.me.mana||action.targetId!=null)return [];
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
  const wide=clear&&clear.enemyKilled>=3&&clear.removed>=6&&clear.ownKilled<=1&&heroHp(foe)>12;
  const {me,opponent}=state,board=me.board??[],hand=me.hand??[];
  const cards=new Map(hand.map(c=>[c.entityId,c]));
  const enemies=minions(opponent?.board??[]),armor=Number(hero(board)?.ARMOR??0);
  const targets=new Map(enemies.map(c=>[c.entityId,c]));
  const power=board.find(c=>armorPowerAmount(c)>0);
  const ready=power&&!tagOn(power,'EXHAUSTED')&&actions.some(a=>a.type==='POWER'&&a.entityId===power.entityId);
  const drawFirst=ready&&opponent?.secretCount===0&&me.deckCount>=2&&hand.length<=8&&
    !me.drawHazards?.length&&!hand.some(c=>!armor&&c.cardId==='TOY_907')&&
    actions.every(a=>a.type==='END_TURN'||a.entityId===power.entityId||cards.get(a.entityId)?.cardId==='TTN_469');
  const safeKill=c=>c&&unshielded(c)&&staysDown(c)&&canAttack(c)&&health(c)>0;
  const alternative=(a,check)=>actions.some(b=>b.type==='POWER'&&a.entityId===b.entityId&&
    a.targetId!==b.targetId&&safeKill(targets.get(b.targetId))&&check(targets.get(b.targetId)));
  return a=>{
    if(a.type!=='POWER')return null;
    const card=cards.get(a.entityId),id=card?.cardId?.replace(/^CORE_/,'');
    if(wide&&id==='AT_064'&&face(a,foe))return 'controlClearBeforeFaceBash';
    if(drawFirst&&id==='TTN_469'&&card.POWERED_UP===0&&me.mana>=cost(card)+cost(power))return 'controlArmorBeforeArmorer';
    const t=targets.get(a.targetId);
    if(opponent?.secretCount!==0||!safeKill(t))return null;
    // Cannons deals one to every secondary target. A plain 1-health
    // recruit dies either way, so put the three damage on a second kill.
    if(id==='DED_518'&&health(t)===1&&!textOf(t)&&
       alternative(a,c=>health(c)>1&&health(c)<=3&&attack(c)>0))return 'controlCannonSplash';
    if(id==='EX1_410'&&attack(t)<=1&&health(t)===1&&!textOf(t)&&
       alternative(a,c=>health(c)<=armor&&attack(c)>=4))return 'controlSlamThreat';
    return null;
  };
}

// Project only the damage before reserve Pirates enter. Do not turn a
// projection into a lethal proof: random shots and Warptooth are not assumed.
const wavePlays=new Set([...pirateBodies.keys(),'TOY_518','DRG_056','YOD_022','GVG_075','JAIL_421','JAIL_384']);
export function pirateWave(state,play){
  if(!pirateDeck(state)||state.choice||play?.type!=='POWER')return null;
  const card=state.me.hand?.find(c=>c.entityId===play.entityId);
  if(!card||!(cost(card)<=state.me.mana))return null;
  const friends=minions(state.me.board??[]),enemies=minions(state.opponent?.board??[]);
  const jam=card.cardId==='JAM_013'&&friends.some(c=>c.entityId===play.targetId);
  const nightmare=card.cardId==='EDR_570'&&play.targetId==null&&[0,1].includes(play.chooseSide);
  const spell=jam||nightmare;
  const skippers=friends.filter(c=>c.cardId==='YOD_022'&&!tagOn(c,'SILENCED')&&health(c)>0);
  const places=freePlaces(state.me.board??[]);
  if(!spell&&(!skippers.length||card.CARDTYPE!=='MINION'||!wavePlays.has(card.cardId)||places<1))return null;
  const units=[...friends,...enemies];
  if(units.some(c=>!tagOn(c,'SILENCED')&&(c.cardId==='NEW1_027'||spell&&
     (Number(c.SPELLPOWER)>0||/spell damage/i.test(textOf(c))))))return null;
  const unit=(c,side)=>({c,side,hp:health(c),shield:tagOn(c,'DIVINE_SHIELD')});
  const row=[...friends.map(c=>unit(c,'own')),...enemies.map(c=>unit(c,'enemy'))];
  if(!spell){
    row.push(unit(card,'played'));
    // Crowley's Battlecry resolves before After Play. Summoned tokens
    // take the waves, but do not start another one.
    if(card.cardId==='CAP_106')for(let i=0;i<Math.min(2,places-1);i++)
      row.push(unit({cardId:'CAP_107t',ATK:1,HEALTH:1},'token'));
  }
  if(row.some(b=>!(b.hp>0)))return null;
  const hits=new Set(),waves=[];
  for(const source of spell?[card]:skippers){
    if(!spell&&!row.some(b=>b.c===source&&b.hp>0))continue;
    const damage=spell?1:1+row.filter(b=>b.side!=='enemy'&&b.hp>0&&
      b.c.cardId==='CAP_104'&&!tagOn(b.c,'SILENCED')).length;
    waves.push(damage);
    for(const b of row){
      if(b.hp<=0||tagOn(b.c,'IMMUNE')||jam&&b.c.entityId===play.targetId)continue;
      if(b.shield){b.shield=false;continue}
      b.hp-=damage;
      if(b.side!=='enemy')hits.add(b);
    }
  }
  const lost=side=>row.filter(b=>b.hp<=0&&b.side===side).map(b=>b.c);
  return {waves,own:lost('own'),enemy:lost('enemy'),played:lost('played').length>0,
    tokens:lost('token').length,friendlyHits:hits.size};
}

// A Crowley played into Skipper loses both 1/1s before they can fire.
// First look for a legal trade that removes the trigger itself. Re-read
// the next menu even if combat looks entirely predictable.
function skipperTrade(state,actions,friends){
  const live=friends.filter(c=>c.cardId==='YOD_022'&&!tagOn(c,'SILENCED'));
  if(live.length!==1)return null;
  const s=live[0];
  if(!canAttack(s)||!unshielded(s)||!staysDown(s))return null;
  const bonus=friends.filter(c=>c.cardId==='VAC_938'&&!tagOn(c,'SILENCED')).length;
  const hp=health(s)+bonus;
  const damage=attack(s)+bonus+friends.filter(c=>c.cardId==='CAP_104'&&!tagOn(c,'SILENCED')).length;
  const enemies=minions(state.opponent.board);
  const trades=enemies.filter(c=>unshielded(c)&&staysDown(c)&&health(c)>0&&health(c)<=damage&&
    !tagOn(c,'LIFESTEAL')&&!tagOn(c,'POISONOUS')&&!/poisonous|lifesteal/i.test(textOf(c)))
    .map(c=>({action:actions.find(a=>a.type==='POWER'&&a.entityId===s.entityId&&a.targetId===c.entityId),
      remaining:hp-attack(c),removed:attack(c)})).filter(x=>x.action);
  return trades.sort((a,b)=>b.removed-a.removed)[0];
}

export function pirateWaveGuard(state,actions,pick){
  if(!pick||state?.choice||!pirateDeck(state)||!publicDamage(state.opponent))return null;
  const me=state.me,foe=hero(state.opponent.board??[]),friends=minions(me.board??[]);
  if(!foe||!unshielded(foe)||!me.board||!state.opponent.board)return null;
  const guard=deckName(state)==='warrior-pirate'?'pirate_wave_order':'rage_wave_order';
  const use=(action,reason)=>({action,guard,reason});
  const faceSwing=c=>actions.find(a=>a.type==='POWER'&&a.entityId===c.entityId&&face(a,foe));
  const canHold=me.warptoothsSpent&&!friends.some(c=>c.cardId==='GVG_075')&&
    !me.hand?.some(c=>c.cardId==='DRG_056')&&heroHp(hero(me.board))>10&&
    !state.opponent.board.some(c=>c.CARDTYPE==='WEAPON');
  const setsUpLastWave=trade=>canHold&&trade?.remaining===1&&trade.removed>=2;
  const played=me.hand?.find(c=>c.entityId===pick.entityId);
  // Jam Session spares its target. At one health a Skipper can clear a
  // whole board this way, instead of dying in combat or to its own wave.
  if(played?.cardId!=='JAM_013'&&minions(state.opponent.board).length>=2){
    for(const a of actions){
      if(!me.hand?.some(c=>c.entityId===a.entityId&&c.cardId==='JAM_013'))continue;
      const saved=friends.find(c=>c.entityId===a.targetId&&c.cardId==='YOD_022'&&health(c)===1);
      if(!saved||!faceSwing(saved))continue;
      const w=pirateWave(state,a);
      if(w&&!w.own.length&&w.enemy.length===minions(state.opponent.board).length&&w.enemy.every(staysDown))
        return use(a,'Buff the ready Skipper and clear all '+w.enemy.length+' enemies before attacking.');
    }
  }
  if(played?.cardId==='YOD_022'&&!activeSkipper(friends)&&freePlaces(me.board)>=4&&
     me.warptoothsSpent&&!minions(state.opponent.board).length){
    const captain=me.hand.find(c=>c.cardId==='CAP_106'&&cost(c)+cost(played)<=me.mana);
    const first=captain&&actions.find(a=>a.entityId===captain.entityId&&a.type==='POWER'&&a.targetId==null);
    if(first)return use(first,'Summon the Cannoneers before deploying Skipper.');
  }
  // The network can also spend Skipper's only attack on face first,
  // leaving no way to remove it when it selects Crowley next.
  if(me.warptoothsSpent&&face(pick,foe)&&friends.some(c=>c.cardId==='YOD_022'&&c.entityId===pick.entityId)&&
     heroHp(foe)>boardAttack(friends)+attack(hero(me.board)??{})&&minions(state.opponent.board).length===1){
    const captain=me.hand?.find(c=>c.cardId==='CAP_106');
    const play=captain&&actions.find(a=>a.entityId===captain.entityId&&a.type==='POWER');
    const trade=play&&pirateWave(state,play)?.tokens===2&&skipperTrade(state,actions,friends);
    if(trade&&trade.remaining<=0)return use(trade.action,'Remove Skipper in combat while its attack is available.');
    if(setsUpLastWave(trade))return use(trade.action,'Clear the enemy while Skipper can attack, then reassess Crowley.');
  }
  const beforeLoss=w=>{
    for(const c of w.own.filter(staysDown).sort((a,b)=>attack(b)-attack(a))){
      const hit=faceSwing(c);
      if(hit&&canAttack(c)&&attack(c)>0)return hit;
    }
  };
  const chosen=pirateWave(state,pick);
  if(chosen){
    const trade=chosen.tokens===2&&skipperTrade(state,actions,friends);
    if(trade&&trade.remaining<=0&&chosen.enemy.length<=1&&
       (me.warptoothsSpent||heroHp(foe)>6))
      return use(trade.action,'Trade off Skipper before Crowley so both Cannoneers survive.');
    const swing=beforeLoss(chosen);
    if(swing)return use(swing,'Attack before the friendly sweep removes this attacker.');
    // When a spare body can exhaust a one-health Skipper first, its
    // wave leaves room for both of Crowley's Cannoneers to survive.
    if(chosen.tokens&&chosen.own.some(c=>c.cardId==='YOD_022')&&
       (chosen.friendlyHits<4||me.warptoothsSpent)&&!me.hand.some(c=>c.cardId==='DRG_056')){
      const captain=me.hand.find(c=>c.entityId===pick.entityId);
      for(const a of actions){
        const c=me.hand.find(x=>x.entityId===a.entityId);
        if(!c||!['TOY_518','VAC_938','NX2_050','GVG_075'].includes(c.cardId)||
           cost(c)+cost(captain)>me.mana||freePlaces(me.board)<4)continue;
        const w=pirateWave(state,a);
        if(w&&!w.played&&!w.tokens&&w.own.length===1&&w.own[0].cardId==='YOD_022'&&
           !friends.some(x=>x!==w.own[0]&&x.cardId==='YOD_022'&&!tagOn(x,'SILENCED')))
          return use(a,'Resolve the last Skipper wave before summoning the two Cannoneers.');
      }
    }
    // A four-hit turn can summon Warptooth. Do not bank Crowley over a
    // possible charge, cannon shots, a meaningful clear or a survival play.
    if(chosen.tokens===2&&canHold){
      const enemies=minions(state.opponent.board);
      if(enemies.length===1&&setsUpLastWave(trade))
        return use(trade.action,'Clear the lone enemy and put Skipper in range of a cheaper final wave.');
      if(!enemies.length){
        const hit=friends.map(faceSwing).find(Boolean);
        if(hit)return use(hit,'Use available attacks before deciding whether to hold Crowley.');
        const power=me.board.find(c=>armorPowerAmount(c)>0);
        const armor=power&&actions.find(a=>a.type==='POWER'&&a.entityId===power.entityId);
        const end=actions.find(a=>a.type==='END_TURN');
        if((armor||end)&&actions.every(a=>a.id===pick.id||a===armor||a===end))
          return use(armor??end,'Hold Crowley on a clear board instead of losing both Cannoneers.');
      }
    }
    // Don't spend a card just to wipe our board. Never suppress a
    // possible Warptooth turn or force a pass over a remaining attack.
    if(me.warptoothsSpent&&!chosen.enemy.length&&chosen.own.length>=2&&
       !friends.some(c=>c.cardId==='GVG_075')&&
       !minions(state.opponent.board).length&&!me.hand.some(c=>c.cardId==='DRG_056')){
      const end=actions.find(a=>a.type==='END_TURN');
      if(end&&actions.every(a=>a===pick||a===end))return use(end,'Keep the board instead of killing friendly minions on an empty enemy board.');
    }
    return null;
  }
  const target=minions(state.opponent.board).find(c=>c.entityId===pick.targetId);
  const attackPick=target&&me.board.some(c=>['MINION','HERO'].includes(c.CARDTYPE)&&c.entityId===pick.entityId);
  if(!attackPick&&pick.type!=='END_TURN')return null;
  for(const a of actions){
    const w=pirateWave(state,a);
    if(!w||w.own.length||w.played||w.tokens||!w.enemy.length||!w.enemy.every(staysDown))continue;
    if(attackPick&&!w.enemy.includes(target))continue;
    if(w.enemy.length<2&&!w.enemy.some(c=>attack(c)>=2||c.cardId==='CAP_107t'))continue;
    // A single wave must remove the target on its own. Don't give up
    // a key engine or spend an attack to set up an uncertain hit.
    if(friends.some(c=>c.entityId!==a.targetId&&(tagOn(c,'DIVINE_SHIELD')||health(c)<=1&&!tagOn(c,'IMMUNE'))))continue;
    return use(a,'Clear '+w.enemy.length+' enemy minions with the sweep and keep the attack available.');
  }
  return null;
}

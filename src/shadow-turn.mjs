import {deckName} from './deck.mjs';
import {actionFor} from './plan.mjs';
import {apply,body,fromState,hero,hpOf,moves} from './sim.mjs';

const spike='EX1_625t',angel='TOY_381',attendant='SW_446';
const blast='DS1_233',sear='NX2_019',bomber='GVG_009',acupuncture='VAC_419';
const flay='BE_223',needle='SW_012';
const supported=new Set([angel,attendant,blast,sear,bomber,acupuncture,spike]);
const active=(b,id)=>b.cardId===id&&!b.dormant&&!!b.text;
const attackers=side=>side.filter(b=>!b.dormant&&!b.frozen).reduce((n,b)=>n+b.atk*(b.windfury?2:1),0);
const boardPressure=side=>side.filter(b=>b.type==='MINION'&&!b.dormant).reduce((n,b)=>n+b.atk+0.35*b.hp+(active(b,angel)?2:0),0);

function deal(b,n){
  if(b.immune)return;
  if(b.ds){b.ds=false;return}
  const absorbed=Math.min(b.armor,n);
  b.armor-=absorbed;
  b.hp-=n-absorbed;
}

// Only the original menu supplies actions and targets. Later steps may reuse a
// still payable option; a projected action is never placed in the live queue.
function advance(s,a,entities){
  const c=entities.get(a.entityId);
  if(!c)return null;
  const target=s.opp.find(b=>b.id===a.targetId);
  const extra=[...s.me,...s.opp].filter(b=>active(b,attendant)).length;
  if(s.me.some(b=>b.id===c.entityId)){
    const swing=moves(s).find(m=>m.kind==='attack'&&m.id===a.entityId&&m.targetId===a.targetId);
    if(!swing||!target)return null;
    // Combat applies heroBonus itself. Reject stale or unrecognised auras instead
    // of missing the bonus or adding it twice. Hero swings are outside this proof.
    if(extra&&c.CARDTYPE==='HERO')return null;
    if(target.type==='HERO'&&(target.heroBonus??0)!==extra)return null;
    const r=apply(s,swing);
    return r.exact?r.s:null;
  }
  if(!supported.has(c.cardId)&&!(s.emptyBurn&&c.cardId===flay))return null;
  const isPower=c.cardId===spike;
  if(isPower?s.spikeUsed:!s.hand.some(h=>h.id===c.entityId))return null;
  if(isPower&&s.startedWithAngel&&!s.me.some(b=>active(b,angel)))return null;
  const cost=isPower&&s.me.some(b=>active(b,angel))?0:Number(c.COST??c.baseCost);
  if(!Number.isFinite(cost)||cost<0||cost>s.mana)return null;
  if(c.CARDTYPE==='MINION'&&s.me.filter(b=>b.type==='MINION').length+s.locations>=7)return null;
  if(isPower||c.cardId===sear){
    if(!target||target.immune||target.dormant||target.stealth||target.elusive||
       (c.cardId===sear&&target.type!=='MINION'))return null;
  }else if(a.targetId!=null)return null;
  const next={...s,mana:s.mana-cost,me:s.me.map(b=>({...b})),opp:s.opp.map(b=>({...b})),
    hand:isPower?s.hand:s.hand.filter(h=>h.id!==c.entityId),spikeUsed:s.spikeUsed||isPower};
  const mine=hero(next,'me'),foe=hero(next,'opp');
  if(c.CARDTYPE==='MINION')next.me.push(body(c,'me'));
  // The projected summon bypasses sim.apply(), so refresh both hero auras
  // before a follow-up attack. Never change the original position.
  if(c.cardId===attendant&&active(next.me.at(-1),attendant)){
    mine.heroBonus=foe.heroBonus=extra+1;
  }
  if(c.cardId===blast)deal(foe,5+extra);
  if(s.emptyBurn&&c.cardId===flay)deal(foe,3+extra);
  if(c.cardId===bomber||c.cardId===acupuncture){
    const hit=(c.cardId===bomber?3:4)+extra;
    deal(mine,hit);deal(foe,hit);
  }
  // Only for an empty enemy board. Each echo is a separate hit, never
  // another spell played from hand or an additional Needle activation.
  if(s.emptyBurn&&[flay,blast,acupuncture].includes(c.cardId)){
    if(s.flayPending)deal(foe,3+extra);
    next.flayPending=c.cardId===flay;
    if(s.needleLeft>0){
      deal(foe,1+extra);
      next.needleLeft=s.needleLeft-1;
    }
  }
  if(target){
    const victim=next.opp.find(b=>b.id===target.id);
    deal(victim,2+(victim.type==='HERO'?extra:0));
    if(victim.type==='MINION'&&victim.hp<=0){
      if(victim.reborn||Number(entities.get(victim.id)?.DEATHRATTLE)===1||/deathrattle/i.test(victim.text))return null;
      next.opp=next.opp.filter(b=>b!==victim);
      if(c.cardId===sear)deal(foe,3+extra);
    }
  }
  return next;
}

function outcome(s){
  const own=hpOf(hero(s,'me')),enemy=hpOf(hero(s,'opp'));
  const incoming=attackers(s.opp);
  // Visible board damage is a pressure estimate. Taunts can absorb some of it.
  const wall=s.me.filter(b=>b.taunt&&!b.dormant&&!b.stealth).reduce((n,b)=>n+b.hp,0);
  const exposed=own<=Math.max(0,incoming-wall);
  const score=own<=0?-10000:enemy<=0?10000:
    -enemy*1.8+boardPressure(s.me)-boardPressure(s.opp)+Math.min(own,12)*0.5-(exposed?80:0);
  return {own,enemy,incoming,exposed,score};
}

// Nothing hidden and nothing unmodelled may change the arithmetic of a visible swing.
// Both direct shadow rules share this domain, so a new rule cannot widen it by accident.
function shadowDomain(state,{burn=false,oil=false}={}){
  if(state.choice||deckName(state)!=='priest-shadow'||state.opponent?.secretCount!==0||
    (state.opponent.uncertainDamageEffects!==false&&!(burn&&state.opponent.shadowEffectsKnown===true)))return null;
  const all=[...state.me.board,...(state.me.hand??[]),...state.opponent.board];
  const entities=new Map(all.map(c=>[c.entityId,c]));
  const foe=state.opponent.board.find(c=>c.CARDTYPE==='HERO');
  const own=state.me.board.find(c=>c.CARDTYPE==='HERO');
  if(!foe||!own||Number(foe.IMMUNE)||hpOf(body(foe,'opp'))<=0||hpOf(body(own,'me'))<=0)return null;
  const emptyBurn=burn&&!state.opponent.board.some(c=>c.CARDTYPE==='MINION');
  const echoes=state.me.pendingShadowEchoes??[];
  if(echoes.length&&(!emptyBurn||echoes.length!==1||echoes[0]!=='flay'))return null;
  for(const c of [...state.me.board,...state.opponent.board]){
    if(c.CARDTYPE==='HERO_POWER'&&/passive/i.test(c.text??''))return null;
    if(emptyBurn&&c.cardId===needle&&c.CARDTYPE==='WEAPON'&&state.me.board.includes(c)&&!Number(c.SILENCED))continue;
    if(c.CARDTYPE==='WEAPON'&&c.cardId==='CS2_082'&&!c.text)continue; // Rogue's plain Wicked Knife
    if(['WEAPON','LOCATION'].includes(c.CARDTYPE)&&(burn||c.text))return null;
    if(c.CARDTYPE!=='MINION'||Number(c.SILENCED)||Number(c.DORMANT))continue;
    if(oil&&c.cardId==='GDB_310'&&state.me.board.includes(c))continue;
    if([angel,attendant,bomber,'YOD_032','WW_331','SW_444','BE_012'].includes(c.cardId))continue;
    if(c.text&&!/^(?:(?:taunt|rush|charge|windfury|stealth|divine shield)[\s,.]*)+$/i.test(body(c,'me').text))return null;
  }
  return {entities,foe,own,emptyBurn};
}

// Do not let a draw replace the last point of damage. Only prove the
// immediate cast, without extending the multi-step search through Spellburst.
export function oilFinisher(state,actions){
  const hand=state.me?.hand??[];
  if(!hand.some(c=>c.cardId==='WW_331t')||!state.opponent?.board||!state.me.board)return null;
  const oracles=state.me.board.filter(c=>c.cardId==='GDB_310'&&c.CARDTYPE==='MINION'&&!Number(c.SILENCED)&&!Number(c.DORMANT));
  if(!oracles.length||state.me.drawHazards?.length)return null;
  const domain=shadowDomain(state,{burn:true,oil:true});
  if(!domain||Number(domain.foe.DIVINE_SHIELD))return null;
  // Only positive damage gets the bonus. Both sides' active Attendants count.
  const bonus=[...state.me.board,...state.opponent.board].filter(c=>c.cardId===attendant&&
    c.CARDTYPE==='MINION'&&!Number(c.SILENCED)&&!Number(c.DORMANT)&&hpOf(body(c,'me'))>0).length;
  if(hpOf(body(domain.foe,'opp'))>oracles.length+bonus)return null;
  return actions.find(a=>a.type==='POWER'&&a.targetId===domain.foe.entityId&&hand.some(c=>
    c.cardId==='WW_331t'&&c.entityId===a.entityId&&(c.COST??c.baseCost)<=state.me.mana))??null;
}

// A hard rule has a narrower domain than the ranking heuristic. Enumerate only
// visible actions whose damage is accounted for, stopping when either hero dies.
// Execute one legal step, then obtain a fresh position to prove the rest again.
export function shadowBurnLethal(state,full){
  const oil=oilFinisher(state,full);
  if(oil)return {action:oil,source:'shadow_burn_lethal',proof:{actions:[oil.id]}};
  const domain=shadowDomain(state,{burn:true});
  if(!domain)return null;
  const {entities,foe}=domain;
  const cards=new Set((state.me.hand??[]).map(c=>c.entityId));
  const steps=full.filter(a=>{
    const c=entities.get(a.entityId);
    if(a.type!=='POWER'||!c)return false;
    if(cards.has(a.entityId))return (supported.has(c.cardId)&&c.cardId!==spike)||(domain.emptyBurn&&c.cardId===flay);
    if(a.targetId!==foe.entityId)return false;
    return c.cardId===spike||c.CARDTYPE==='MINION'&&state.me.board.includes(c);
  });
  if(!steps.some(a=>supported.has(entities.get(a.entityId).cardId)||entities.get(a.entityId).cardId===flay))return null;
  const start=fromState(state,full);
  start.startedWithAngel=start.me.some(b=>active(b,angel));
  start.emptyBurn=domain.emptyBurn;
  start.flayPending=state.me.pendingShadowEchoes?.[0]==='flay';
  start.needleLeft=start.weapon?.cardId===needle?start.weapon.durability:0;
  // On an empty board, known minions can hit face in any order. Try those
  // free swings as a prefix so three attacks do not consume the burn budget.
  const prefix=[];
  let after=start;
  if(domain.emptyBurn)for(const a of steps){
    if(!start.me.some(b=>b.id===a.entityId&&b.type==='MINION'))continue;
    const next=advance(after,a,entities);
    if(!next||hpOf(hero(next,'me'))<=0)continue;
    prefix.push(a);after=next;
    if(hpOf(hero(after,'opp'))<=0)return {action:prefix[0],source:'shadow_burn_lethal',
      proof:{actions:prefix.map(x=>x.id),manaLeft:after.mana,ownEffectiveHealth:hpOf(hero(after,'me'))}};
  }
  // Keep unprefixed lines when an Attendant or temporary discount can make
  // playing a card first better. Otherwise the swings cost no resources.
  let frontier=[{s:after,line:prefix}],budget=600;
  if(prefix.length&&steps.some(a=>{
    const c=entities.get(a.entityId);
    return cards.has(a.entityId)&&(c.cardId===attendant||Number(c.COST)<Number(c.baseCost));
  }))frontier.push({s:start,line:[]});
  for(let depth=0;depth<4&&frontier.length;depth++){
    const next=[];
    for(const node of frontier)for(const a of steps){
      if(--budget<0)return null;
      const card=entities.get(a.entityId);
      if(node.line.length&&cards.has(card.entityId)&&Number(card.COST)<Number(card.baseCost))continue;
      const s=advance(node.s,a,entities);
      if(!s||hpOf(hero(s,'me'))<=0)continue;
      const line=[...node.line,a];
      if(hpOf(hero(s,'opp'))<=0)return {action:line[0],source:'shadow_burn_lethal',
        proof:{actions:line.map(x=>x.id),manaLeft:s.mana,ownEffectiveHealth:hpOf(hero(s,'me'))}};
      next.push({s,line});
    }
    frontier=next;
  }
  return null;
}

// The chosen action is losing to the visible board, but exactly one legal first action
// removes enough of it to survive. Only the same conservative domain as the lethal rule:
// no hidden damage and no unmodelled text. One survivor is proof; two is a real choice.
export function shadowSurvivalOverride(state,full,chosen){
  const domain=shadowDomain(state);
  if(!domain)return null;
  const {entities}=domain;
  const start=fromState(state,full);
  const base=outcome(start);
  if(!chosen||!base.exposed)return null;
  const survivors=new Map();
  for(const a of full){
    if(a.type==='END_TURN')continue;
    const next=advance(start,a,entities);
    // An unmodelled choice might also save the turn. Don't claim uniqueness.
    if(!next)return null;
    const v=outcome(next);
    if(v.own<=0||(v.exposed&&v.enemy>0))continue;
    const key=`${a.entityId}:${a.targetId??''}`;
    if(!survivors.has(key))survivors.set(key,{action:a,value:v});
  }
  if(survivors.size!==1)return null;
  const [{action,value}]=survivors.values();
  const same=chosen&&(action===chosen||(action.id===chosen.id&&
    action.entityId===chosen.entityId&&action.targetId===chosen.targetId));
  if(same)return null;
  const label=entities.get(action.entityId)?.name??action.id;
  return {action,reason:`${label} leaves ${value.incoming} incoming damage (was ${base.incoming}) and no other first action survives`,
    proof:{incomingBefore:base.incoming,incomingAfter:value.incoming,own:value.own}};
}

export function shadowTurnAdvice(state,p,full){
  if(!p.crit||state.choice||deckName(state)!=='priest-shadow'||state.opponent?.secretCount>0)return null;
  const all=[...state.me.board,...(state.me.hand??[]),...state.opponent.board];
  const entities=new Map(all.map(c=>[c.entityId,c]));
  if(!p.acts.some(a=>supported.has(entities.get(a.entityId)?.cardId)))return null;
  const start=fromState(state,full);
  if(!hero(start,'me')||!hero(start,'opp'))return null;
  start.startedWithAngel=start.me.some(b=>active(b,angel));
  // Stop before predicting spell triggers, replacement damage or unknown auras.
  // Battlecries which already resolved and keyword-only bodies are safe here.
  if(start.weapon?.text||[...start.me,...start.opp].some(b=>b.type==='MINION'&&!b.dormant&&b.text&&
    ![angel,attendant].includes(b.cardId)&&!/^battlecry: [^.]*\.?$/i.test(b.text)&&
    !/^(?:(?:taunt|rush|charge|divine shield|windfury|stealth|deathrattle: get a tradeable snake oil)[., ]*)+$/i.test(b.text)))return null;
  const roots=new Map();
  for(const id of Object.keys(p.crit)){
    const a=p.plans[id]?actionFor(p.acts,p.plans[id][0]):p.acts.find(a=>a.id===id);
    if(a)roots.set(a.id,a);
  }
  if(roots.size<2||roots.size*full.length>1000)return null;
  const available=[...roots.values()];
  const ranked=[];
  for(const first of available){
    const firstState=advance(start,first,entities);
    if(!firstState)continue;
    let best={...outcome(firstState),line:[first]};
    let frontier=[{s:firstState,line:[first],score:best.score}];
    // Three actions cover Angel -> free Spike -> burn. Keep four continuations
    // per first action so a crowded board cannot monopolize the decision clock.
    for(let depth=1;depth<3;depth++){
      const children=[];
      for(const node of frontier){
        if(hpOf(hero(node.s,'me'))<=0||hpOf(hero(node.s,'opp'))<=0)continue;
        for(const a of full){
          const s=advance(node.s,a,entities);
          if(!s)continue;
          const v=outcome(s),line=[...node.line,a];
          if(v.score>best.score)best={...v,line};
          children.push({s,line,score:v.score});
        }
      }
      frontier=children.sort((a,b)=>b.score-a.score).slice(0,4);
    }
    ranked.push({action:first,...best});
  }
  const label=id=>entities.get(id)?.name??(entities.get(id)?.CARDTYPE==='HERO'?'英雄':String(id));
  const describe=a=>label(a.entityId)+(a.targetId==null?'':' → '+label(a.targetId));
  const lines=ranked.filter(r=>r.own>0).sort((a,b)=>b.score-a.score||a.line.length-b.line.length);
  if(!lines.length)return null;
  return lines.slice(0,3).map(r=>({first:r.action.id,sequence:r.line.map(describe),own:r.own,enemy:Math.max(0,r.enemy),incoming:r.incoming}));
}

// Witnesses for PPO process rewards. A search cut short says nothing about other lines.
import {apply,fullModel,gameModel,hero,hpOf,moves} from './sim.mjs';
import {winner} from './selfplay.mjs';

const clears=new Set(['shieldSlam','bladestorm','cannons','aftershocks','sanitize','shieldShatter']);
const targeted=new Set(['bolt','bash','boltMinion','shieldSlam','cannons']);
const attackReady=b=>b.canAttack&&!b.frozen&&!b.dormant&&b.hp>0&&b.atk>0&&b.attacks<b.maxAttacks;

function lethalSteps(s,legal){
  const face=hero(s,'opp'),wall=s.opp.some(b=>b.taunt&&b.hp>0&&!b.stealth&&!b.dormant);
  const hasAttack=s.me.some(attackReady);
  // The hand shortlist keeps the budget for immediate damage and opening a lane past Taunt.
  const cards=new Map();
  for(const c of s.hand){
    const model=fullModel(c)??gameModel(c);
    if(!model)continue;
    const {kind,damage=0,killFace=0,shadowbomber=0}=model;
    const burn=clears.has(kind)?0:kind==='boltMinion'?killFace:shadowbomber||damage*(model.again?2:1);
    if(burn||wall&&hasAttack&&clears.has(kind))cards.set(c.id,{kind,burn});
  }
  const power=s.power?.damage??0,plays=new Set(legal.filter(m=>m.kind==='play').map(m=>m.id));
  // Cheap reach filter for this shortlist. The search below still simulates every hit, including
  // Armor, shields, weapons breaking, Taunts and the order in which effects resolve.
  const swings=s.me.reduce((n,b)=>n+(attackReady(b)&&!b.rushOnly?b.atk*(b.maxAttacks-b.attacks):0),0);
  const burn=[...cards].reduce((n,[id,c])=>n+(plays.has(id)&&c.burn?c.burn+2:0),0);
  if(swings+burn+(legal.some(m=>m.kind==='power')?power:0)<hpOf(face))return [];
  const foes=new Set(s.opp.map(b=>b.id));
  return legal.filter(m=>{
    if(m.kind==='attack')return m.targetId===face.id||wall&&s.opp.some(b=>b.id===m.targetId&&b.taunt);
    if(m.kind==='power')return power&&(m.targetId===face.id||wall&&foes.has(m.targetId));
    const c=m.kind==='play'&&cards.get(m.id);
    return c&&(!targeted.has(c.kind)||foes.has(m.targetId)&&(m.targetId===face.id||wall||c.kind==='boltMinion'));
  });
}

function visibleResult(before,{s,exact}){
  // A fixed RNG seed and a known deck order in the simulator are hidden information.
  return exact&&s.seed===before.seed&&s.deck===before.deck&&s.them.deck===before.them.deck;
}

export function provenLethal(s,legal,{budget=48,limit=12}={}){
  if(!s.game||s.choice||legal.length<2)return false;
  const seat=s.seat;
  function wins(pos,options,depth){
    if(!depth)return false;
    for(const m of lethalSteps(pos,options)){
      if(budget--<=0)return false;
      const r=apply(pos,m);
      if(!visibleResult(pos,r))continue;
      const w=winner(r.s);
      if(w===seat)return true;
      if(w==null&&!r.s.choice&&budget>0&&wins(r.s,moves(r.s),depth-1))return true;
    }
    return false;
  }
  return wins(s,legal,limit);
}

function safeAlternative(s,legal,chosen){
  for(const m of legal){
    if(m===chosen)continue;
    const alt=apply(s,m),next=alt.s,w=winner(next);
    if(w!==null&&w!==s.seat)continue;
    if(m.kind==='end'){
      // Passing with no temporary discard and no start-of-turn timers has no action that
      // needs a hidden card to protect our hero. The opponent's ordinary draw is harmless to us.
      if(!s.hand.some(c=>c.temp)&&!s.them.timers?.length&&alt.exact&&next.seed===s.seed)return true;
    }else if(visibleResult(s,alt))return true;
  }
  return false;
}

export function tacticalOutcome(before,legal,chosen,result,memo){
  const seat=before.seat,w=winner(result.s);
  const exactWin=w===seat&&chosen.kind!=='end'&&visibleResult(before,result);
  if(exactWin||provenLethal(before,legal))memo.sinceLethal=0;
  else if(memo.sinceLethal!=null)memo.sinceLethal++;
  if(w===null&&result.s.seat===seat)return;
  const ago=memo.sinceLethal,lethal=ago!=null;
  memo.sinceLethal=null;
  const missed=lethal&&w!==seat;
  const selfLoss=chosen.kind!=='end'&&w===before.them.seat&&visibleResult(before,result)&&safeAlternative(before,legal,chosen);
  if(lethal||selfLoss)return {lethal,missed,selfLoss,...(missed&&ago>0?{missedAgo:ago}:{})};
}

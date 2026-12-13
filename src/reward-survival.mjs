// A one-action witness against the next visible board swing, not a prediction
// of the next turn. In particular, never advance the opponent's draw or inspect
// an end-step result: a random draw must not change the label on a pass.
const same=(a,b)=>a.kind===b.kind&&a.id===b.id&&a.targetId===b.targetId;
const minion=b=>b.type==='MINION';
const hero=board=>board.find(b=>b.type==='HERO');
const health=h=>h.hp+(h.armor??0);
// The listed bodies' Battlecry, deck/hand text or Start of Game has no
// remaining effect on a plain attack, armor gain or removal.
const inert=new Set([
  'YOP_032','LOOT_367','TTN_469','TID_714','REV_018','GDB_142',
  'SW_448','GVG_009','YOD_032','SW_444','BE_012','TOY_381',
  'CFM_637','DRG_024','JAIL_421','JAIL_384','OG_312','DRG_056','NX2_050','CAP_107',
  'LOE_011','TSC_908','CFM_790','WC_030','ICC_407','EDR_000','REV_238',
  // None of the admitted replies play/summon minions or generate tokens.
  'YOD_022','GVG_075','TOY_518'
]);
const fixed=b=>Number.isFinite(b.hp)&&b.hp>0&&Number.isFinite(b.atk)&&b.atk>=0
  &&!b.frozen&&!b.dormant&&!b.immune&&!b.windfury&&!b.chill&&!b.reborn&&!b.domain
  &&!b.heroBonus&&!b.ignoreTaunt&&!b.poison&&!b.lifesteal&&!(b.maxAttacks>1);

function plain(b){
  if(!fixed(b))return false;
  if(!minion(b))return b.type==='HERO'&&!b.ds&&!b.atk;
  // Reject continuous abilities, death effects, temporary buffs, Titans and
  // attack restrictions, even when a simulator approximation gives them stats.
  if(typeof b.text!=='string'||b.silenced&&b.text)return false;
  if(inert.has(b.cardId)&&!b.module)return true;
  return !b.text.replace(/\b(?:divine shield|taunt|rush|charge|stealth|elusive)\b|[.,\s]/gi,'');
}

function visible(s,requireThreat=false){
  const h=hero(s.me),foe=hero(s.opp);
  if(!h||!foe||!Number.isFinite(health(h))||!Number.isFinite(health(foe)))return null;
  const incoming=s.opp.reduce((n,b)=>n+(minion(b)?b.atk:0),0);
  if(requireThreat&&incoming<health(h))return null;
  if(s.choice||!s.them||s.weapon||s.them.weapon||s.warpPending||s.warpHits?.length>=3
    ||s.me.some(b=>!plain(b)||(minion(b)&&b.taunt&&!b.stealth))
    ||s.opp.some(b=>!plain(b)))return null;
  for(const seat of [s,s.them]){
    if(seat.timers?.length||seat.locations||seat.sites?.length||seat.secrets?.length||seat.secretCount)return null;
  }
  // No fatigue-win inference from the opponent's unrevealed deck. Decline the
  // event if even one possible fatigue hit could end the game.
  if(health(foe)<=(s.them.fatigue??0)+1)return null;
  // Public direct damage can invalidate an escape, but it never creates
  // a board-only threat by itself. Ignore the uncertain random bullet.
  const p=s.them.power;
  if(p?.bullet)return null;
  const reach=Math.max(0,p?.damage??0,p?.gain??0);
  return {h,reach,incoming};
}

function escape(s,m,h,needed){
  const target=s.opp.find(b=>minion(b)&&b.id===m.targetId);
  const removes=damage=>target&&!target.ds&&damage>=target.hp?target.atk:0;
  if(m.kind==='power'){
    const p=s.power;
    if(!p||p.used||p.id!==m.id||p.selfHit||p.bullet||p.draw||p.summon||p.bless)return false;
    if(p.armor>0&&!p.damage&&m.targetId==null)return p.armor>=needed;
    return p.damage>0&&removes(p.damage)>=needed;
  }
  if(m.kind==='attack'){
    const a=s.me.find(b=>minion(b)&&b.id===m.id);
    // Never prescribe a sacrifice here. A simple surviving trade suffices.
    return !!(a&&target&&(a.ds||a.hp>target.atk)&&removes(a.atk)>=needed);
  }
  if(m.kind!=='play')return false;
  const c=s.hand.find(x=>x.id===m.id);
  if(!c||c.type!=='SPELL')return false;
  switch(c.raw?.cardId){
    case 'TOY_907':return needed<=6; // Safety Goggles
    case 'AT_064':return !!target&&3+removes(3)>=needed; // Bash
    case 'EX1_410':return removes(h.armor??0)>=needed;
    case 'AV_108':case 'DEEP_010':case 'YOG_502':case 'YOG_502t':{
      // Do not reward sacrificing our own board or triggering a shield.
      if(s.me.some(minion)||s.opp.some(b=>b.ds))return false;
      const armor=c.raw.cardId==='YOG_502t'?3:0;
      const n=c.raw.cardId==='AV_108'?5:c.raw.cardId==='DEEP_010'?3:(h.armor??0)+armor;
      return armor+s.opp.reduce((sum,b)=>sum+(minion(b)&&n>=b.hp?b.atk:0),0)>=needed;
    }
    default:return false;
  }
}

export function survivalEvent(before,legal,chosen,result){
  if(!chosen||!result?.exact||legal.length<2)return null;
  const now=visible(before,true);
  if(!now||before.hand.some(c=>c.temp)||!legal.some(m=>same(m,chosen))||!legal.some(m=>m.kind==='end'))return null;
  const needed=now.incoming+now.reach-health(now.h)+1;
  if(chosen.kind==='end')return legal.some(m=>escape(before,m,now.h,needed))?'exposed':null;
  if(!escape(before,chosen,now.h,needed)||result.s?.seat!==before.seat)return null;
  const after=visible(result.s);
  return after&&health(after.h)>after.incoming+after.reach?'stabilized':null;
}

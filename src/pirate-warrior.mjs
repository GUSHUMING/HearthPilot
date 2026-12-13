// Whole-game rules for the frozen Pirate Warrior list. The generated pool is intentionally
// restricted to supported Warrior/Neutral Pirates; never give the learner an unplayable card.
export const piratePool=['CFM_637','DRG_024','CAP_106','OG_312','DRG_056','YOD_022','NX2_050',
  'TOY_518','VAC_938','CAP_104','CAP_107','NEW1_027','SW_029',
  'DMF_532','GIL_681','GVG_070','BAR_061','CFM_651','NEW1_018','NEW1_024',
  'OG_315','ICC_018','SW_093','SW_030','NX2_028','DED_519','VAC_430'];
export const pirateDiscoverKind=id=>id==='CAP_105'?'hookPirate':id==='VAC_430'?'recruitPirate':null;
const pirates=new Set([...piratePool,'CAP_107t','JAIL_421','JAIL_384','GVG_075']);
export function pirateModel(c){
  const id=c?.cardId??c?.raw?.cardId;
  if(id==='JAM_013'||id==='EDR_570')return {kind:'rageSpell',id};
  if(id==='REV_933'||id==='REV_933t')return {kind:'weapon'};
  if(id==='CAP_102'||id==='CAP_105'||id==='ETC_372'||id==='BT_124')return {kind:'pirateSpell',id};
  if(id!=='YOD_022'&&pirates.has(id))return {kind:'minion'};
}

const tribes=b=>b.races??(b.race?[b.race]:[]);
export const pirate=b=>b.race==='PIRATE'||b.race==='ALL'||b.races?.includes('PIRATE');
export const active=(b,id)=>b.cardId===id&&b.hp>0&&!b.dormant&&!b.silenced;
export const count=(s,id,skip)=>s.me.filter(b=>b!==skip&&active(b,id)).length;

// Southsea Captain. Losing a Health aura clamps current HP rather than dealing damage.
export function captains(board){
  if(!board.some(b=>b.cardId==='NEW1_027'||b.captainBuff))return;
  const source=b=>active(b,'NEW1_027');
  const n=board.filter(source).length;
  for(const b of board){
    if(!pirate(b)||b.dormant||b.hp<=0)continue;
    const next=n-Number(source(b)),change=next-(b.captainBuff??0);
    if(!change)continue;
    b.atk+=change;b.maxHp+=change;
    b.hp=Math.min(b.maxHp,b.hp+Math.max(0,change));
    b.captainBuff=next;
  }
}

// One tribe per body and one body per tribe. Reassign dual-typed Pirates if a later
// single-tribe minion needs their slot. Amalgams can always claim an unused tribe.
export function applauseDraws(board){
  const chosen=new Map();
  function assign(b,seen){
    for(const race of tribes(b)){
      if(seen.has(race))continue;
      seen.add(race);
      if(!chosen.has(race)||assign(chosen.get(race),seen)){chosen.set(race,b);return true}
    }
    return false;
  }
  let n=1;
  for(const b of board)if(b.type==='MINION'&&b.hp>0&&!b.dormant&&(b.race==='ALL'||assign(b,new Set())))n++;
  return n;
}

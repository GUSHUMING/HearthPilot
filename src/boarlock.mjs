// Static, public information used by the simulator and training encoder.
export const NZOTH_POWERS=['BE_017t3','BE_017t4','BE_017t5','BE_017t6'];
export const boarDeaths=seat=>(seat.grave??[]).filter(b=>b.cardId==='SW_075').length;
export const hasRattle=b=>!b.silenced&&(/\bdeathrattle:/i.test(b.text)||b.domain);

export function boarSpell(card){
  switch(card.cardId??card.raw?.cardId){
    case 'BAR_910': return {kind:'sacrifice',target:'friend',aoe:true};
    case 'LOOT_017': return {kind:'sacrifice',target:'friend',pact:true};
    case 'CS3_002': case 'CORE_CS3_002': case 'Story_09_RitualofDoom':
      return {kind:'sacrifice',target:'friend',ritual:true};
    case 'WW_092': return {kind:'fracking'};
    case 'WW_441': return {kind:'draw',n:2};
    case 'TTN_463': return {kind:'welding'};
    default:return null;
  }
}

const others=(s,b)=>s.me.filter(x=>x!==b&&x.type==='MINION'&&x.hp>0&&!x.dormant);
export const nzothTargets=(s,b,power)=>others(s,b)
  .filter(x=>power!=='BE_017t4'||hasRattle(x)).map(x=>x.id);

// Ability uses belong to a particular body. Summoning a fresh copy from
// Dinomancer has to produce two fresh activations even on this same turn.
export function addNzothMoves(s,b,out,skipArmy=false){
  const used=b.nzothUsed??[];
  if(used.length>=4)return false;
  if(!b.dormant&&!b.frozen&&b.hp>0&&(b.nzothPlays??0)<2){
    for(const id of NZOTH_POWERS){
      if(used.includes(id)||(skipArmy&&id==='BE_017t5'))continue;
      if((id==='BE_017t4'||id==='BE_017t6')&&!nzothTargets(s,b,id).length)continue;
      out.push({kind:'use',id:b.id,targetId:id});
    }
  }
  return true;
}

export function boarFeatures(s){
  const grave=s.grave??[],discarded=s.lostMinions??[];
  return [Math.min(10,boarDeaths(s))/10,Math.min(10,boarDeaths(s.them))/10,
    +grave.some(b=>b.cardId==='GVG_076'),+grave.some(b=>b.cardId==='UNG_830'),
    discarded.filter(c=>c.cardId==='BE_017').length/Math.max(1,discarded.length),
    Math.min(15,s.rattles??0)/15];
}

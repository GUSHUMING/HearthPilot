// A Cannoneer's printed attack never enters its volley. A Ship's Cannon
// isn't a Pirate, so Blastpowder Engineer doesn't boost its two damage.
export const shipHit=2;
export function volley(gunners,captains,engineers){
  const shots=gunners*(1+captains),hit=1+engineers;
  return {shots,hit,damage:shots*hit};
}

// One plain blocker plus the hero. Each shot chooses again after a kill.
// Track how many shots the blocker can still absorb (including overkill).
export function splitVolley(shots,hit,health){
  const capacity=Math.ceil(health/hit);
  let mass=[1];
  for(let i=0;i<shots;i++){
    const next=Array(Math.min(i+1,capacity)+1).fill(0);
    for(let k=0;k<mass.length;k++){
      if(k===capacity)next[k]+=mass[k];
      else{next[k]+=mass[k]/2;next[k+1]+=mass[k]/2}
    }
    mass=next;
  }
  return {face:mass.reduce((sum,p,k)=>sum+p*(shots-k)*hit,0),
    guaranteed:Math.max(0,shots-capacity)*hit,clear:mass[capacity]??0};
}

// Compare swinging at a lone minion with swinging at the hero. A surviving
// enemy still threatens damage only in branches where the volley missed it.
// The survival margin and pressure weights are policy estimates, never used
// as damage in a lethal proof.
export function weaponTrade({swing,life,armor,retaliation,enemyHp,pressure=0,savedAttack=0,
                             shots=0,hit=1,engine=false,taunt=false}){
  if(swing<enemyHp||enemyHp<=0||retaliation<0)return null;
  const after=life+armor-retaliation,paid=Math.max(0,retaliation-armor);
  if(after<=pressure)return null;
  const split=splitVolley(shots,hit,enemyHp);
  const faceCost=(taunt?0:swing)+split.face-shots*hit;
  const risk=paid*(after-pressure<=8?1.5:0.5)+Math.min(armor,retaliation)*0.25;
  const relief=(1-split.clear)*(retaliation+(engine?2:0));
  const value=relief+savedAttack-faceCost-risk;
  return {value,after,paid,faceCost,relief,clear:split.clear};
}

// Additional public features for E428. Never reveal the next draw or opponent hand.
import {costOf,hero,hpOf} from './sim.mjs';
import {encode,obsSize,actSize} from './selfplay-encode.mjs';
import {boarDeaths} from './boarlock.mjs';

const needs=[[],[2,3,4],[5,6],[7,8]];
const alive=x=>x.type==='MINION'&&x.hp>0&&!x.dormant;
const ready=x=>!!x?.canAttack&&!x.frozen&&!x.dormant&&x.attacks<x.maxAttacks;
const upgrades=['attack','health','stats','ds','taunt','windfury','stealth','poison','elusive','plants'];
const kinds=['wildSphere','wildPriest','wildRes','wildMap','wildLegend','wildErase','wildPendant','wildTake','wildCopy','wildIlluminate','wildDredge','wildAya','wildAdapt','nzothMastery','site','discover'];
export const focusDims=v=>({obs:obsSize(v)+23+kinds.length,act:actSize(v)+22+upgrades.length});
export function focusEncode(s,legal,v){
 const {obs,acts}=encode(s,legal,v),foe=hero(s,'opp'),our=hero(s,'me');
 const enemy=s.opp.filter(alive),mine=s.me.filter(alive);
 const missing=needs[s.questStep??0].filter(n=>!s.questPaid?.includes(n));
 const cards=s.hand.filter(c=>costOf(s,c)<=s.mana);
 const sum=bs=>bs.reduce((n,b)=>n+b.atk,0);
 obs.push(+!!s.turnPlays,(s.turnPlays??0)/10,(s.comboCount??0)/4,(s.drawnNow??0)/6,
  (s.rogueSpells??0)/12,(s.librams??0)/4,(s.paladinPlays??0)/9,+!!s.nextPrep,
  (s.questStep??0)/3,...[2,3,4,5,6,7,8].map(n=>+missing.includes(n)),sum(enemy)/15,
  sum(mine.filter(ready))/15,+enemy.some(x=>x.taunt),cards.length/10,
  +s.grave.some(b=>b.cardId==='BE_013'||b.cardId==='TTN_429'),+!!s.everlasting,boarDeaths(s)/10,
  ...kinds.map(x=>+(x===s.choice?.kind)));
 for(let i=0;i<legal.length;i++){
  const m=legal[i],src=s.hand.find(c=>c.id===m.id),b=s.me.find(x=>x.id===m.id);
  const t=[...s.me,...s.opp].find(x=>x.id===m.targetId);
  const card=src??(s.choice?s.deck.find(x=>x.entityId===m.id):null);
  const n=src?costOf(s,src):card?.COST;
  const att=m.kind==='attack',friendly=t?.side==='me';
  acts[i].push(+!!src?.temp,+!!src?.vanish,+!!src?.demise,+!!src?.infused,+!!src?.follow,
   +(m.kind==='trade'),+(m.kind==='play'&&missing.includes(n)),+(n===0),
   +(m.ability===1),+(m.ability===2),+(m.ability===3),+(m.id==='bottom'),
   +ready(t),+!!t?.rushOnly,+!!t?.ds,+!!b?.ds,+!!b?.rushOnly,
   +(att&&t===foe&&b.atk>=hpOf(foe)),+(att&&t!==foe&&!t.ds&&b.atk>=t.hp),
   +(att&&!b.ds&&b.hp<=t.atk),+(att&&b===our),+(friendly&&t?.type==='MINION'),
   ...upgrades.map(x=>+(x===m.id)));
 }
 return {obs,acts};
}

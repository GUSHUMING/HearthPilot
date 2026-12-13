// Defensive Warrior witnesses. No simulated pass, future outcomes, random
// rolls or hidden card identities. The only deck input is our public count.
import {hero,hpOf} from './sim.mjs';

const idOf=c=>c.cardId??c.raw?.cardId;
const same=(a,b)=>a.kind===b.kind&&a.id===b.id&&a.targetId===b.targetId;
const pending=s=>s.secretCount||s.secrets?.length||s.locations||s.sites?.length||s.timers?.length;
const alive=s=>hero(s,'me')?.hp>0&&hero(s,'opp')?.hp>0;
const sweepers=new Set(['BT_117','DED_518','DEEP_010','YOG_502','YOG_502t','AV_108','GDB_142']);
// Battlecries, pre-game text, or attacks/summon triggers which cannot fire
// when the opponent's bare board is swept. Unknown text is not trusted.
const quiet=new Set([
  'REV_018','YOP_032','LOOT_367','TTN_469','TID_714','GDB_142','YOD_022','BOT_548',
  'GVG_009','SW_444','SW_448','YOD_032','BE_012','TOY_381','SW_446','GDB_310',
  'CFM_637','DRG_024','DRG_056','OG_312','NX2_050','TOY_518','JAIL_384','JAIL_421',
  'GVG_075','CAP_104','CAP_107','CAP_106','CAP_107t','VAC_938',
  'CFM_790','LOE_011','TSC_908','WC_030','ICC_407','REV_238'
]);
const keywords=/^(?:\s*(?:rush|charge|taunt|divine shield|stealth|lifesteal|elusive)[.,]?)*\s*$/i;
function plain(b){
  if(b.type!=='MINION'||!(b.hp>0)||!Number.isFinite(b.atk)||b.atk<0||b.dormant||
      b.frozen||b.immune||b.reborn||b.domain||b.module||b.chill)return false;
  return !!(b.silenced||quiet.has(b.cardId)||typeof b.text==='string'&&keywords.test(b.text));
}

function boardClear(s,next,id,move){
  if(!sweepers.has(id)||s.me.length!==1||s.opp.length<3||next.opp.length!==1||
     next.me.length!==(id==='GDB_142'?2:1))return false;
  if(id==='GDB_142'&&!next.me.some(x=>x.id===move.id&&x.cardId===id&&x.hp>0))return false;
  if(hpOf(hero(next,'me'))<hpOf(hero(s,'me'))||hpOf(hero(next,'opp'))!==hpOf(hero(s,'opp')))return false;
  const enemies=s.opp.filter(b=>b.type!=='HERO');
  if(!enemies.every(plain)||enemies.filter(b=>b.atk>0).length<2)return false;
  // Either four points from multiple attackers or a three-body swarm
  // with at least three attack. Never pay for sweeping our own bodies.
  const attack=enemies.reduce((n,b)=>n+b.atk,0);
  return attack>=(enemies.length>=3?3:4);
}

function fatigueLoss(s,next,legal){
  // Shield Block has a benefit even at zero cards. Penalize only realized
  // fatigue that negates all five armor, or when basic Armor Up would have
  // strictly outperformed it for the same mana. Don't label minion draws.
  if(s.deck?.length!==0||s.weapon||s.me.length!==1||s.opp.length!==1||
      s.hand.length!==1||next.hand.length!==0||next.fatigue!==s.fatigue+1||
      next.me.length!==1||next.opp.length!==1)return false;
  const h=hero(s,'me'),p=s.power;
  if(h.immune||h.ds||h.heroBonus||hero(s,'opp').heroBonus)return false;
  const net=hpOf(hero(next,'me'))-hpOf(h);
  if(net!==5-next.fatigue)return false;
  if(net<=0)return true;
  return net<2&&p?.name==='Armor Up!'&&p.armor===2&&p.cost===2&&!p.used&&next.mana<2&&
    s.mana-next.mana>=2&&legal.some(m=>m.kind==='power'&&m.id===p.id);
}

export function deckEvent(before,legal,chosen,result,memo,profile){
  if(profile!=='warrior-control'||chosen?.kind!=='play'||!result?.exact||
     legal.length<2||!before.game||!before.them)return null;
  const card=before.hand.find(c=>c.id===chosen.id);
  if(!card||card.temp||card.raw?.copied)return null;
  const id=idOf(card);
  if(!sweepers.has(id)&&id!=='EX1_606')return null;
  const next=result.s;
  if(!next||next.seat!==before.seat||next.turn!==before.turn||before.choice||next.choice||
      !alive(before)||!alive(next)||pending(before)||pending(before.them)||before.warpPending||
      hero(before,'me').cardId!=='HERO_01'||next.hand.some(c=>c.id===card.id)||
      !legal.some(m=>same(m,chosen))||!legal.some(m=>m.kind==='end'))return null;
  if(id==='EX1_606')return fatigueLoss(before,next,legal)?'fatigueWaste':null;
  return boardClear(before,next,id,chosen)?'clearGain':null;
}
